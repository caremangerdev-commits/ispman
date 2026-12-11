'use server'

import { revalidatePath } from 'next/cache'

import { logEvent } from '@/lib/audit'
import { secretStorageReady } from '@/lib/crypto'
import {
  addExtraLogin, apView, cancelWaiting, checkOneRadio, enableOneRadio, listExtraLogins, queueRadios, radioLoginSummary,
  picturesFor, recentJobs, rememberLogin, removeExtraLogin, saveRadioLogin, savePicture,
  type ApView, type ExtraLoginSummary, type RadioJob, type RadioLoginSummary, type RadioStep,
} from '@/lib/network/radio-jobs'
import { can } from '@/lib/permissions'
import { getSession } from '@/lib/session'
import { tenantClient } from '@/lib/supabase/tenant'

/**
 * Radios and SNMP: the radios' login (entered once by the company), checking
 * one radio, and turning SNMP on for many.
 */

const PATH = '/dashboard/network/devices'

async function manager() {
  const session = await getSession()
  return can(session.profile.role, 'manage_router_tunnels') ? session : null
}

export type RadioPanelData =
  | { ok: true; login: RadioLoginSummary | null; extras: ExtraLoginSummary[]; jobs: RadioJob[]; storage: boolean }
  | { ok: false; error: string }

export async function loadRadioPanel(): Promise<RadioPanelData> {
  const session = await manager()
  if (!session) return { ok: false, error: 'You do not have permission to manage radios.' }
  const login = await radioLoginSummary(session.company.id)
  if (login === 'missing') return { ok: false, error: 'Radios and SNMP need migration 0075.' }
  return {
    ok: true,
    login,
    extras: await listExtraLogins(session.company.id),
    jobs: await recentJobs(session.company.id, 100),
    storage: secretStorageReady(),
  }
}

export type SimpleResult = { ok: true; message: string } | { ok: false; error: string }

export async function saveRadioLoginAction(input: {
  user: string
  password: string
  port: number
  contact: string
  community: string
}): Promise<SimpleResult> {
  const session = await manager()
  if (!session) return { ok: false, error: 'You do not have permission to manage radios.' }
  const res = await saveRadioLogin(session.company.id, session.profile.id, {
    user: input.user,
    password: input.password ? input.password : null,
    port: Number(input.port),
    contact: input.contact,
    community: input.community || null,
  })
  if (!res.ok) return res
  await logEvent({
    type: 'radio_login_saved',
    tag: '[network]',
    details: 'Radio login saved (user ' + input.user.trim() + ')' + (input.password ? ', password changed' : '') +
      ' | by=' + session.profile.email,
  })
  return { ok: true, message: 'Saved.' }
}

export async function checkRadioAction(deviceId: number): Promise<RadioStep> {
  const session = await manager()
  if (!session) return { outcome: 'failed', message: 'You do not have permission to manage radios.' }
  return checkOneRadio(session.company.id, deviceId)
}

/** The next time the clock reads `hour`:00 in the company's time zone. */
async function nextLocalHour(companyId: number, hour: number): Promise<Date> {
  const { data } = await tenantClient().from('settings').select('timezone').eq('company_id', companyId).maybeSingle()
  const tz = (data as { timezone: string | null } | null)?.timezone || 'America/Jamaica'
  const now = new Date()
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(now).map((p) => [p.type, p.value])
  ) as Record<string, string>
  const localNowAsUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute)
  const offset = localNowAsUtc - Math.floor(now.getTime() / 60_000) * 60_000
  let at = Date.UTC(+parts.year, +parts.month - 1, +parts.day, hour, 0) - offset
  if (at <= now.getTime()) at += 24 * 3600_000
  return new Date(at)
}

export type TurnOnResult =
  | { ok: true; message: string; step?: RadioStep }
  | { ok: false; error: string }

/**
 * One radio and "now": done while you wait (about half a minute), so the first
 * test shows its answer straight away. More than one, or "tonight": queued,
 * and the ticker works through them one at a time.
 */
export async function turnOnSnmp(input: { deviceIds: number[]; when: 'now' | 'tonight' }): Promise<TurnOnResult> {
  const session = await manager()
  if (!session) return { ok: false, error: 'You do not have permission to manage radios.' }
  const ids = [...new Set(input.deviceIds.filter((n) => Number.isInteger(n) && n > 0))]
  if (ids.length === 0) return { ok: false, error: 'Pick at least one radio.' }
  if (ids.length > 500) return { ok: false, error: 'Up to 500 radios at a time.' }

  if (ids.length === 1 && input.when === 'now') {
    const step = await enableOneRadio(session.company.id, ids[0])
    await tenantClient().from('radio_snmp_jobs').insert({
      company_id: session.company.id,
      device_id: ids[0],
      status: step.outcome === 'checked' ? 'done' : step.outcome,
      result: step.message,
      created_by: session.profile.id,
      done_at: new Date().toISOString(),
    })
    await logEvent({
      type: 'radio_snmp',
      tag: '[network]',
      details: 'SNMP on device #' + ids[0] + ': ' + step.message + ' | by=' + session.profile.email,
    })
    revalidatePath(PATH)
    return { ok: true, message: step.message, step }
  }

  const at = input.when === 'tonight' ? await nextLocalHour(session.company.id, 23) : new Date()
  const res = await queueRadios(session.company.id, session.profile.id, ids, at)
  if (!res.ok) return res
  await logEvent({
    type: 'radio_snmp',
    tag: '[network]',
    details: 'SNMP queued for ' + res.queued + ' radio(s), ' + (input.when === 'tonight' ? 'tonight' : 'now') +
      ' | by=' + session.profile.email,
  })
  return {
    ok: true,
    message:
      res.queued + ' radio' + (res.queued === 1 ? '' : 's') + ' queued' +
      (input.when === 'tonight'
        ? ' for ' + at.toLocaleString('en-GB', { timeZone: 'America/Jamaica', hour: 'numeric', minute: '2-digit', day: 'numeric', month: 'short' }) + '.'
        : '. They start within five minutes and run one at a time.'),
  }
}

export async function cancelRadioJobs(): Promise<SimpleResult> {
  const session = await manager()
  if (!session) return { ok: false, error: 'You do not have permission to manage radios.' }
  const n = await cancelWaiting(session.company.id)
  return { ok: true, message: n + ' waiting radio' + (n === 1 ? '' : 's') + ' cancelled.' }
}

export async function addExtraLoginAction(input: {
  label: string
  user: string
  password: string
  port: number
}): Promise<SimpleResult> {
  const session = await manager()
  if (!session) return { ok: false, error: 'You do not have permission to manage radios.' }
  const res = await addExtraLogin(session.company.id, session.profile.id, { ...input, port: Number(input.port) })
  if (!res.ok) return res
  await logEvent({
    type: 'radio_login_saved',
    tag: '[network]',
    details: 'Other radio login added (' + (input.label || input.user) + ') | by=' + session.profile.email,
  })
  return { ok: true, message: 'Added.' }
}

export async function removeExtraLoginAction(id: number): Promise<SimpleResult> {
  const session = await manager()
  if (!session) return { ok: false, error: 'You do not have permission to manage radios.' }
  const ok = await removeExtraLogin(session.company.id, id)
  return ok ? { ok: true, message: 'Removed.' } : { ok: false, error: 'Could not remove that login.' }
}

/** An access point and the radios connected to it, read live. Anyone who can see the network. */
export async function openAccessPoint(deviceId: number): Promise<ApView & { canEdit?: boolean }> {
  const session = await getSession()
  if (!can(session.profile.role, 'view_network_infrastructure')) {
    return { ok: false, error: 'You do not have permission to see the network.' }
  }
  const view = await apView(session.company.id, deviceId)
  return { ...view, canEdit: can(session.profile.role, 'manage_router_tunnels') }
}

/** The company's own photo of a model (radio or router), and whether this person may change it. */
export async function modelPicture(model: string): Promise<{ image: string | null; canEdit: boolean }> {
  const session = await getSession()
  if (!can(session.profile.role, 'view_network_infrastructure')) return { image: null, canEdit: false }
  const found = await picturesFor(session.company.id, [model])
  return {
    image: Object.values(found)[0] ?? null,
    canEdit: can(session.profile.role, 'manage_router_tunnels'),
  }
}

export async function saveRadioPicture(model: string, image: string | null): Promise<SimpleResult> {
  const session = await manager()
  if (!session) return { ok: false, error: 'You do not have permission to change pictures.' }
  const res = await savePicture(session.company.id, session.profile.id, model, image)
  return res.ok ? { ok: true, message: 'Saved.' } : res
}

/**
 * "Manage" on a radio that did not connect: the login and SSH port that work
 * on THIS radio, typed by staff. Saved as one of the other logins (or matched
 * to one already saved), remembered for this radio, and SNMP turned on now.
 */
export async function fixRadio(input: {
  deviceId: number
  user: string
  password: string
  port: number
}): Promise<TurnOnResult> {
  const session = await manager()
  if (!session) return { ok: false, error: 'You do not have permission to manage radios.' }
  const { data } = await tenantClient()
    .from('network_devices')
    .select('name')
    .eq('company_id', session.company.id)
    .eq('id', input.deviceId)
    .maybeSingle()
  const name = (data as { name: string } | null)?.name
  if (!name) return { ok: false, error: 'That device is not on your list.' }
  const saved = await addExtraLogin(session.company.id, session.profile.id, {
    label: 'For ' + name,
    user: input.user,
    password: input.password,
    port: Number(input.port),
  })
  if (!saved.ok) return saved
  await rememberLogin(session.company.id, input.deviceId, saved.id)
  const step = await enableOneRadio(session.company.id, input.deviceId)
  await tenantClient().from('radio_snmp_jobs').insert({
    company_id: session.company.id,
    device_id: input.deviceId,
    status: step.outcome === 'checked' ? 'done' : step.outcome,
    result: step.message,
    created_by: session.profile.id,
    done_at: new Date().toISOString(),
  })
  await logEvent({
    type: 'radio_snmp',
    tag: '[network]',
    details: 'SNMP on ' + name + ' with a login entered for it: ' + step.message + ' | by=' + session.profile.email,
  })
  revalidatePath(PATH)
  return { ok: true, message: step.message, step }
}
