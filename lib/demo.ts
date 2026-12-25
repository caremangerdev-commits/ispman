import 'server-only'

import { randomBytes } from 'node:crypto'

import { cache } from 'react'

import { createAdminClient } from '@/lib/supabase/admin'

/**
 * DEMO ACCESS (owner, 16 Dec 2026). See supabase/migrations/0080_demo_access.sql.
 *
 * A prospect's sign-in account uses a made-up address on this domain, so the
 * session check below only ever looks anything up for these accounts and every
 * real login costs nothing extra.
 */
export const DEMO_LOGIN_DOMAIN = 'demo.ispman.online'

export function isDemoLogin(email: string | null | undefined): boolean {
  return Boolean(email && email.toLowerCase().endsWith('@' + DEMO_LOGIN_DOMAIN))
}

export type DemoAccess = {
  id: number
  company_id: number
  user_id: number | null
  login_email: string
  token: string
  name: string
  business: string | null
  contact_email: string | null
  contact_phone: string | null
  expires_at: string
  revoked_at: string | null
  created_at: string
  last_opened_at: string | null
  opened_count: number
}

export const DEMO_COLUMNS =
  'id, company_id, user_id, login_email, token, name, business, contact_email, contact_phone, expires_at, revoked_at, created_at, last_opened_at, opened_count'

export function demoIsLive(row: Pick<DemoAccess, 'expires_at' | 'revoked_at'>, now = new Date()): boolean {
  return !row.revoked_at && new Date(row.expires_at).getTime() > now.getTime()
}

/** The link row behind a demo sign-in, or null. Once per request. */
export const demoAccessForLogin = cache(async (email: string): Promise<DemoAccess | null> => {
  const { data } = await createAdminClient()
    .from('demo_access')
    .select(DEMO_COLUMNS)
    .eq('login_email', email.toLowerCase())
    .maybeSingle()
  return (data as unknown as DemoAccess | null) ?? null
})

/**
 * Whether a company is a demo company, whose messages are never sent.
 * False before migration 0080, and false if the lookup fails: a failed check
 * must not stop a real company's messages.
 */
export const isDemoCompany = cache(async (companyId: number): Promise<boolean> => {
  try {
    const { data, error } = await createAdminClient()
      .from('companies')
      .select('is_demo')
      .eq('id', companyId)
      .maybeSingle()
    if (error) return false
    return Boolean((data as { is_demo?: boolean } | null)?.is_demo)
  } catch {
    return false
  }
})

/** The demo company (Northwind), or null before migration 0080. */
export async function demoCompany(): Promise<{ id: number; name: string } | null> {
  const { data, error } = await createAdminClient()
    .from('companies')
    .select('id, name')
    .eq('is_demo', true)
    .order('id', { ascending: true })
    .limit(1)
    .maybeSingle()
  if (error) return null
  return (data as { id: number; name: string } | null) ?? null
}

export function appOrigin(): string {
  return (process.env.PUBLIC_APP_URL || 'https://app.ispman.online').replace(/\/+$/, '')
}

export function demoLink(token: string): string {
  return appOrigin() + '/demo/' + token
}

/* ----------------------------------------------------------------------------
 * The nightly reset (migration 0082)
 * ------------------------------------------------------------------------- */

/** Saves the demo company as it is now as the starting point it is put back to. */
export async function saveDemoStartingPoint(companyId: number): Promise<number> {
  const { data, error } = await createAdminClient().rpc('demo_snapshot_take', { p_company: companyId })
  if (error) throw new Error(error.message)
  await saveRadiusOffsets(companyId)
  return Number(data) || 0
}

/*
 * THE NETWORK SIDE OF THE RESET (owner, 22 Dec 2026). A customer's active or
 * expired status comes from the RADIUS database, which the snapshot above does
 * not hold, so the demo's customers all ran out a week after it was saved and
 * a visitor saw 15 of 20 expired. Each customer's expiry is kept as an offset
 * from the moment the starting point was saved, and put back that far from
 * "now" on every reset. Demo customers use made-up 02:DE:... addresses, which
 * no real device has.
 */
async function demoMacs(companyId: number): Promise<string[]> {
  const { data } = await createAdminClient().from('customers').select('mac_address').eq('company_id', companyId)
  return ((data ?? []) as { mac_address: string | null }[])
    .map((r) => (r.mac_address ?? '').trim().toUpperCase())
    .filter((m) => /^02:DE(:[0-9A-F]{2}){4}$/.test(m))
}

async function saveRadiusOffsets(companyId: number): Promise<void> {
  const { batchGetRadiusStatus, radiusConfigured } = await import('@/lib/radius-db')
  if (!radiusConfigured()) return
  const macs = await demoMacs(companyId)
  const reg = await batchGetRadiusStatus(macs)
  const now = Date.now()
  const rows = macs
    .map((mac) => ({ mac, expiry: reg.get(mac)?.expiry ?? null }))
    .filter((r): r is { mac: string; expiry: Date } => r.expiry instanceof Date)
    .map((r) => ({ company_id: companyId, mac: r.mac, offset_minutes: Math.round((r.expiry.getTime() - now) / 60_000) }))
  const db = createAdminClient()
  await db.from('demo_radius_offsets').delete().eq('company_id', companyId)
  if (rows.length) {
    const { error } = await db.from('demo_radius_offsets').insert(rows)
    if (error) throw new Error('Could not save the demo network state: ' + error.message)
  }
}

async function restoreRadiusOffsets(companyId: number): Promise<number> {
  const { activateInRadius, radiusConfigured } = await import('@/lib/radius-db')
  const { formatRadiusExpiration } = await import('@/lib/radius/format')
  if (!radiusConfigured()) return 0
  const { data, error } = await createAdminClient().from('demo_radius_offsets').select('mac, offset_minutes').eq('company_id', companyId)
  if (error || !data) return 0
  const now = Date.now()
  let done = 0
  for (const r of data as { mac: string; offset_minutes: number }[]) {
    if (!/^02:DE(:[0-9A-F]{2}){4}$/.test(r.mac)) continue
    await activateInRadius(r.mac, formatRadiusExpiration(new Date(now + r.offset_minutes * 60_000)))
    done += 1
  }
  return done
}

/** Puts the demo company back to its starting point, dates moved up to today. */
export async function resetDemoCompany(companyId: number): Promise<number> {
  const { data, error } = await createAdminClient().rpc('demo_reset', { p_company: companyId })
  if (error) throw new Error(error.message)
  try {
    // The demo OLT keeps a visitor's changes in memory; put it back too.
    const { resetDemoOlt } = await import('@/lib/olt/demo')
    resetDemoOlt()
    await restoreRadiusOffsets(companyId)
  } catch (err) {
    console.error('[demo] could not put back the network state:', err instanceof Error ? err.message : String(err))
  }
  return Number(data) || 0
}

/** When the demo company was last put back, and whether a starting point exists. */
export async function demoResetState(companyId: number): Promise<{ resetAt: string | null; savedAt: string | null }> {
  const db = createAdminClient()
  const [{ data: c }, { data: s }] = await Promise.all([
    db.from('companies').select('demo_reset_at').eq('id', companyId).maybeSingle(),
    db.from('demo_snapshot').select('taken_at').eq('company_id', companyId).limit(1).maybeSingle(),
  ])
  return {
    resetAt: (c as { demo_reset_at?: string | null } | null)?.demo_reset_at ?? null,
    savedAt: (s as { taken_at?: string } | null)?.taken_at ?? null,
  }
}

const jamaicaDay = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'America/Jamaica' })
const jamaicaHour = (d: Date) => Number(d.toLocaleString('en-US', { hour: 'numeric', hour12: false, timeZone: 'America/Jamaica' }))

/**
 * Called every minute by the radios ticker: between 3 and 4 in the morning
 * (Jamaica), each demo company not yet put back today is put back.
 */
export async function nightlyDemoReset(): Promise<number> {
  const now = new Date()
  if (jamaicaHour(now) !== 3) return 0
  const { data, error } = await createAdminClient()
    .from('companies')
    .select('id, name, demo_reset_at')
    .eq('is_demo', true)
  if (error || !data?.length) return 0
  let done = 0
  for (const c of data as { id: number; name: string; demo_reset_at: string | null }[]) {
    if (c.demo_reset_at && jamaicaDay(new Date(c.demo_reset_at)) === jamaicaDay(now)) continue
    try {
      const rows = await resetDemoCompany(c.id)
      console.log('[demo] put', c.name, 'back to its starting point:', rows, 'rows')
      done += 1
    } catch (err) {
      console.error('[demo] could not reset', c.name + ':', err instanceof Error ? err.message : String(err))
    }
  }
  return done
}

/* ----------------------------------------------------------------------------
 * Making a guest (the operator's demo page, and the website's live demo)
 * ------------------------------------------------------------------------- */

export type NewGuest = {
  companyId: number
  name: string
  business?: string | null
  email?: string | null
  phone?: string | null
  expiresAt: string
  createdBy?: number | null
  /** 'operator' (made by hand), 'website' (the live demo button) or 'whatsapp' (the lead questions). */
  source?: 'operator' | 'website' | 'whatsapp'
  clientIp?: string | null
}

/**
 * Creates the sign-in account, its "Demo Guest" users row and the link row.
 * The password is random and never shown: the link is the only way in.
 * Returns the link's token, or an error to show.
 */
export async function createDemoGuest(g: NewGuest): Promise<{ ok: true; token: string; id: number } | { ok: false; error: string }> {
  const admin = createAdminClient()
  const loginEmail = 'guest-' + randomBytes(6).toString('hex') + '@' + DEMO_LOGIN_DOMAIN
  const token = randomBytes(24).toString('base64url')

  const { error: authError } = await admin.auth.admin.createUser({
    email: loginEmail,
    password: randomBytes(24).toString('base64url'),
    email_confirm: true,
  })
  if (authError) return { ok: false, error: 'Could not create the sign-in: ' + authError.message }

  // Named "Demo Guest", not after the prospect: other guests share this
  // company and must not see who else was let in.
  const { data: userRow, error: userError } = await admin
    .from('users')
    .insert({ company_id: g.companyId, first_name: 'Demo', last_name: 'Guest', email: loginEmail, role: 'manager', is_super_admin: false })
    .select('id')
    .single()
  if (userError) return { ok: false, error: 'Could not create the demo account: ' + userError.message }

  const row: Record<string, unknown> = {
    company_id: g.companyId,
    user_id: (userRow as { id: number }).id,
    login_email: loginEmail,
    token,
    name: g.name,
    business: g.business || null,
    contact_email: g.email || null,
    contact_phone: g.phone || null,
    expires_at: g.expiresAt,
    created_by: g.createdBy ?? null,
  }
  if (g.source) row.source = g.source
  if (g.clientIp) row.client_ip = g.clientIp
  const { data: made, error: rowError } = await admin.from('demo_access').insert(row).select('id').single()
  if (rowError) return { ok: false, error: 'Could not save the link: ' + rowError.message }
  return { ok: true, token, id: (made as { id: number }).id }
}
