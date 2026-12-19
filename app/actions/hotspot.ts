'use server'

import { randomInt } from 'node:crypto'

import { revalidatePath } from 'next/cache'

import { logEvent } from '@/lib/audit'
import { getRouterTunnel } from '@/lib/data/tunnels'
import { batchVouchers, findVoucher, getBatch, getPlan } from '@/lib/hotspot/data'
import { codesTaken, voidVouchers, writeVouchers } from '@/lib/hotspot/radius'
import { portProblem } from '@/lib/hotspot/setup'
import { HotspotSetupError, readHotspotRouter, turnOffHotspot, turnOnHotspot } from '@/lib/hotspot/router'
import { routerLoginFor } from '@/lib/data/router-logins'
import { can, type Permission } from '@/lib/permissions'
import { radiusConfigured } from '@/lib/radius-db'
import { displayName, getSession } from '@/lib/session'
import { tenantClient } from '@/lib/supabase/tenant'
import { parseServices } from '@/lib/tunnels/wireguard'

export type HotspotResult = { ok: true; message: string; id?: number } | { ok: false; error: string }

const BASE = '/dashboard/hotspot'

async function allowed(permission: Permission) {
  const session = await getSession()
  return can(session.profile.role, permission) ? session : null
}

const text = (f: FormData, k: string) => String(f.get(k) ?? '').trim()
const positive = (f: FormData, k: string) => {
  const raw = text(f, k)
  if (!raw) return null
  const n = Number(raw)
  return Number.isFinite(n) && n > 0 ? n : NaN
}

// ---------------------------------------------------------------- plans ----

export async function saveHotspotPlan(_: HotspotResult | null, f: FormData): Promise<HotspotResult> {
  const session = await allowed('manage_company_settings')
  if (!session) return { ok: false, error: 'You do not have permission to change voucher plans.' }

  const name = text(f, 'name').slice(0, 60)
  if (name.length < 2) return { ok: false, error: 'Give the plan a name, like 1 Day.' }

  const amount = positive(f, 'duration')
  const unit = text(f, 'unit')
  const per = unit === 'days' ? 1440 : unit === 'hours' ? 60 : unit === 'minutes' ? 1 : 0
  if (!amount || Number.isNaN(amount) || !per) return { ok: false, error: 'Say how long a code lasts.' }
  const minutes = Math.round(amount * per)
  if (minutes < 5 || minutes > 366 * 1440) return { ok: false, error: 'A code can last from 5 minutes to a year.' }

  const data = positive(f, 'data')
  if (Number.isNaN(data)) return { ok: false, error: 'Data allowance must be a number, or left empty for no limit.' }
  const dataMb = data ? Math.round(data * (text(f, 'data_unit') === 'MB' ? 1 : 1024)) : null

  const down = positive(f, 'down')
  const up = positive(f, 'up')
  if (Number.isNaN(down) || Number.isNaN(up)) return { ok: false, error: 'Speeds must be numbers.' }
  if ((down && !up) || (up && !down)) return { ok: false, error: 'Give both the download and upload speed, or neither.' }

  const priceRaw = text(f, 'price') || '0'
  const price = Number(priceRaw)
  if (!Number.isFinite(price) || price < 0) return { ok: false, error: 'Price must be a number.' }

  const row = {
    company_id: session.company.id,
    name,
    price,
    minutes,
    data_mb: dataMb,
    speed_down_mbps: down || null,
    speed_up_mbps: up || null,
  }

  const id = Number(text(f, 'id')) || null
  const db = tenantClient()
  const { error } = id
    ? await db.from('hotspot_plans').update(row).eq('company_id', session.company.id).eq('id', id)
    : await db.from('hotspot_plans').insert(row)
  if (error) return { ok: false, error: 'Could not save the plan: ' + error.message }

  revalidatePath(BASE + '/plans')
  revalidatePath(BASE)
  return { ok: true, message: name + ' saved. Codes already made keep the plan they were made with.' }
}

export async function archiveHotspotPlan(id: number): Promise<HotspotResult> {
  const session = await allowed('manage_company_settings')
  if (!session) return { ok: false, error: 'You do not have permission to change voucher plans.' }
  const { error } = await tenantClient()
    .from('hotspot_plans')
    .update({ archived_at: new Date().toISOString() })
    .eq('company_id', session.company.id)
    .eq('id', Number(id))
  if (error) return { ok: false, error: 'Could not remove the plan: ' + error.message }
  revalidatePath(BASE + '/plans')
  revalidatePath(BASE)
  return { ok: true, message: 'Plan removed. Codes already made from it still work.' }
}

// -------------------------------------------------------------- batches ----

/** No 0/o, 1/l/i: a code is read off paper and typed on a phone. */
const ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz'
const CODE_LENGTH = 8

function newCode(): string {
  let s = ''
  for (let i = 0; i < CODE_LENGTH; i++) s += ALPHABET[randomInt(ALPHABET.length)]
  return s
}

async function freshCodes(n: number): Promise<string[]> {
  const out = new Set<string>()
  for (let round = 0; round < 5 && out.size < n; round++) {
    const want = new Set<string>()
    while (want.size < n - out.size) want.add(newCode())
    const list = [...want].filter((c) => !out.has(c))
    const [taken, { data }] = await Promise.all([
      codesTaken(list),
      tenantClient().from('hotspot_vouchers').select('code').in('code', list),
    ])
    const used = new Set(((data ?? []) as { code: string }[]).map((r) => r.code))
    for (const c of list) if (!taken.has(c) && !used.has(c)) out.add(c)
  }
  if (out.size < n) throw new Error('Could not make enough unique codes. Try again.')
  return [...out]
}

export async function makeVoucherBatch(_: HotspotResult | null, f: FormData): Promise<HotspotResult> {
  const session = await allowed('record_payment')
  if (!session) return { ok: false, error: 'You do not have permission to make codes.' }
  if (!radiusConfigured()) return { ok: false, error: 'The sign-in server is not connected, so codes cannot be made.' }

  const plan = await getPlan(session.company.id, Number(text(f, 'plan_id')))
  if (!plan || plan.archived) return { ok: false, error: 'Choose a voucher plan.' }

  const quantity = Math.floor(Number(text(f, 'quantity')))
  if (!(quantity >= 1 && quantity <= 500)) return { ok: false, error: 'Make between 1 and 500 codes at a time.' }
  const note = text(f, 'note').slice(0, 120) || null

  let codes: string[]
  try {
    codes = await freshCodes(quantity)
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  }

  const db = tenantClient()
  const { data: batch, error } = await db
    .from('hotspot_batches')
    .insert({
      company_id: session.company.id,
      plan_id: plan.id,
      plan_name: plan.name,
      price: plan.price,
      minutes: plan.minutes,
      data_mb: plan.dataMb,
      speed_down_mbps: plan.speedDownMbps,
      speed_up_mbps: plan.speedUpMbps,
      quantity,
      note,
      created_by: session.profile.id,
      created_by_name: displayName(session.profile),
    })
    .select('id')
    .single()
  if (error || !batch) return { ok: false, error: 'Could not make the batch: ' + (error?.message ?? 'unknown error') }
  const batchId = Number((batch as { id: number }).id)

  const { error: vErr } = await db.from('hotspot_vouchers').insert(
    codes.map((code) => ({ company_id: session.company.id, batch_id: batchId, code }))
  )
  if (vErr) {
    await db.from('hotspot_batches').delete().eq('id', batchId)
    return { ok: false, error: 'Could not save the codes: ' + vErr.message }
  }

  // The codes work the moment this lands. If it fails, the batch is taken back
  // out so nothing is printed that would not let anyone on.
  try {
    await writeVouchers(session.company.id, codes, plan)
  } catch (err) {
    await db.from('hotspot_batches').delete().eq('id', batchId)
    return { ok: false, error: 'Could not put the codes on the sign-in server: ' + (err as Error).message }
  }

  await logEvent({
    type: 'hotspot_batch_made',
    tag: '[hotspot]',
    details: quantity + ' codes of ' + plan.name + ' (batch ' + batchId + ') | by=' + session.profile.email,
  })
  revalidatePath(BASE)
  return { ok: true, message: quantity + ' codes made.', id: batchId }
}

export async function voidVoucherBatch(batchId: number): Promise<HotspotResult> {
  const session = await allowed('manage_company_settings')
  if (!session) return { ok: false, error: 'You do not have permission to cancel codes.' }
  const batch = await getBatch(session.company.id, Number(batchId))
  if (!batch) return { ok: false, error: 'That batch was not found.' }

  const codes = (await batchVouchers(session.company.id, batch.id)).map((v) => v.code)
  try {
    await voidVouchers(codes)
  } catch (err) {
    return { ok: false, error: 'Could not cancel the codes: ' + (err as Error).message }
  }
  const now = new Date().toISOString()
  const db = tenantClient()
  await db.from('hotspot_batches').update({ voided_at: now }).eq('id', batch.id).eq('company_id', session.company.id)
  await db.from('hotspot_vouchers').update({ voided_at: now }).eq('batch_id', batch.id).is('voided_at', null)

  await logEvent({
    type: 'hotspot_batch_voided',
    tag: '[hotspot]',
    details: 'Batch ' + batch.id + ' (' + batch.quantity + ' codes of ' + batch.planName + ') cancelled | by=' + session.profile.email,
  })
  revalidatePath(BASE)
  revalidatePath(BASE + '/batches/' + batch.id)
  return { ok: true, message: 'All ' + batch.quantity + ' codes cancelled. Anyone signed in with one is cut off at their next sign-in.' }
}

export async function voidVoucher(code: string): Promise<HotspotResult> {
  const session = await allowed('manage_company_settings')
  if (!session) return { ok: false, error: 'You do not have permission to cancel codes.' }
  const found = await findVoucher(session.company.id, code)
  if (!found) return { ok: false, error: 'That code was not found.' }
  try {
    await voidVouchers([code.trim().toLowerCase()])
  } catch (err) {
    return { ok: false, error: 'Could not cancel the code: ' + (err as Error).message }
  }
  await tenantClient().from('hotspot_vouchers').update({ voided_at: new Date().toISOString() }).eq('id', found.id)
  await logEvent({ type: 'hotspot_code_voided', tag: '[hotspot]', details: 'Code ' + code + ' cancelled | by=' + session.profile.email })
  revalidatePath(BASE + '/batches/' + found.batchId)
  return { ok: true, message: 'Code cancelled.' }
}

// ---------------------------------------------------------------- setup ----

export type HotspotRouterView =
  | { ok: true; on: boolean; port: string | null; address: string | null; ports: { name: string; busy: string | null }[] }
  | { ok: false; error: string }

async function routerFor(tunnelId: number) {
  const session = await allowed('manage_router_tunnels')
  if (!session) return { error: 'You do not have permission to set up routers.' } as const
  const router = await routerLoginFor(session.company.id, Number(tunnelId)).catch(() => null)
  if (!router) return { error: 'ISPMan has no login on this router yet. Run its setup command from Router Tunnels first.' } as const
  return { session, router } as const
}

export async function loadHotspotRouter(tunnelId: number): Promise<HotspotRouterView> {
  const r = await routerFor(tunnelId)
  if ('error' in r) return { ok: false, error: r.error as string }
  try {
    const st = await readHotspotRouter(r.router)
    return { ok: true, on: st.on, port: st.port, address: st.address, ports: st.ports.map((p) => ({ name: p.name, busy: p.busy })) }
  } catch (err) {
    return { ok: false, error: 'Could not reach ' + r.router.name + ': ' + (err as Error).message }
  }
}

export async function setHotspotRouter(input: {
  tunnelId: number
  on: boolean
  port?: string
  gateway?: string
}): Promise<HotspotResult> {
  const r = await routerFor(input.tunnelId)
  if ('error' in r) return { ok: false, error: r.error as string }
  const { session, router } = r
  const tunnel = await getRouterTunnel(session.company.id, router.tunnelId)
  if (!tunnel) return { ok: false, error: 'That router was not found.' }

  if (!input.on) {
    try {
      await turnOffHotspot(router)
    } catch (err) {
      return { ok: false, error: 'Could not turn the hotspot off: ' + (err as Error).message }
    }
    await logEvent({ type: 'hotspot_router_off', tag: '[hotspot]', details: 'Hotspot off on ' + router.name + ' | by=' + session.profile.email })
    return { ok: true, message: 'Hotspot turned off on ' + router.name + '.' }
  }

  const port = String(input.port ?? '').trim()
  const problem = portProblem(port, 'port')
  if (problem) return { ok: false, error: 'Pick the port customers plug into.' }
  const gateway = String(input.gateway ?? '').trim() || '10.5.0.1/24'

  const services = parseServices([...tunnel.services, 'hotspot'])
  const { data: co } = await tenantClient().from('companies').select('slug').eq('id', session.company.id).maybeSingle()
  const slug = (co as { slug?: string } | null)?.slug || String(session.company.id)
  const base = (process.env.NEXT_PUBLIC_APP_URL || 'https://app.ispman.online').replace(/\/$/, '')

  let message: string
  try {
    message = await turnOnHotspot(session.company.id, router, {
      port,
      gateway,
      services,
      loginPageUrl: base + '/hotspot-login/' + encodeURIComponent(slug),
      appHost: new URL(base).hostname,
    })
  } catch (err) {
    return { ok: false, error: err instanceof HotspotSetupError ? err.message : 'Could not set up the router: ' + (err as Error).message }
  }

  // The router's ISPMan entry now carries hotspot sign-ins, so a later copy of
  // its connection script keeps them.
  await tenantClient()
    .from('router_tunnels')
    .update({ services: services.join(',') })
    .eq('company_id', session.company.id)
    .eq('id', tunnel.id)
  await logEvent({ type: 'hotspot_router_on', tag: '[hotspot]', details: 'Hotspot on ' + router.name + ' port ' + port + ' ' + gateway + ' | by=' + session.profile.email })
  return { ok: true, message }
}
