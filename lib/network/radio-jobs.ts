import 'server-only'

import { randomBytes } from 'node:crypto'

import { decryptSecret, encryptSecret } from '@/lib/crypto'
import { routerLoginFor, type PollTarget } from '@/lib/data/router-logins'
import {
  checkRadio, cleanCfgValue, cleanCommunity, enableSnmp, RadioError, surveyRadio,
  type RadioLook, type RadioOutcome, type Survey, type SurveyStation,
} from '@/lib/network/airos'
import { checkRadioWeb, enableSnmpWeb, surveyRadioWeb } from '@/lib/network/airos-web'
import { ensureRadioForwards, radioWebPort } from '@/lib/network/radio-forward'
import { readRadio, readStations, snmpAnswers, type RadioReading, type Station } from '@/lib/network/radio-snmp'
import { deviceCustomers } from '@/lib/data/customer-devices'
import { isDemoCompany } from '@/lib/demo'
import { tenantClient } from '@/lib/supabase/tenant'

/**
 * Radios and SNMP (migration 0075): the company's radio login, turning SNMP on
 * radio by radio, and reading the radios that have it.
 */

/* ----------------------------------------------------------------------------
 * The company's radio login
 * ------------------------------------------------------------------------- */

export type RadioLoginSummary = {
  user: string
  port: number
  contact: string | null
  community: string
  updatedAt: string
}

type LoginRow = {
  company_id: number
  ssh_user: string
  ssh_secret: string
  ssh_port: number
  snmp_community: string
  snmp_contact: string | null
  updated_at: string
}

async function loginRow(companyId: number): Promise<LoginRow | null | 'missing'> {
  const { data, error } = await tenantClient()
    .from('radio_logins')
    .select('company_id, ssh_user, ssh_secret, ssh_port, snmp_community, snmp_contact, updated_at')
    .eq('company_id', companyId)
    .maybeSingle()
  if (error) return error.code === 'PGRST205' || error.code === '42P01' ? 'missing' : null
  return (data as LoginRow | null) ?? null
}

/** What the settings pop-up shows. Never the password. Null when none is saved. */
export async function radioLoginSummary(companyId: number): Promise<RadioLoginSummary | null | 'missing'> {
  const r = await loginRow(companyId)
  if (r === 'missing' || r === null) return r
  return {
    user: r.ssh_user,
    port: r.ssh_port,
    contact: r.snmp_contact,
    community: decryptSecret(r.snmp_community) ?? '',
    updatedAt: r.updated_at,
  }
}

type FullLogin = {
  /** null for the main login, else radio_extra_logins.id */
  ref: number | null
  label: string
  user: string
  password: string
  port: number
  community: string
  contact: string | null
}

async function fullLogin(companyId: number): Promise<FullLogin | null> {
  const r = await loginRow(companyId)
  if (!r || r === 'missing') return null
  const password = decryptSecret(r.ssh_secret)
  const community = decryptSecret(r.snmp_community)
  if (!password || !community) return null
  return { ref: null, label: 'main login', user: r.ssh_user, password, port: r.ssh_port, community, contact: r.snmp_contact }
}

/* ----------------------------------------------------------------------------
 * Other logins (optional, migration 0076)
 *
 * Radios that do not share the main password. When the main login is refused,
 * each of these is tried in turn, and the one that works is remembered on the
 * radio so it is tried first next time. The SNMP community stays the company's
 * one.
 * ------------------------------------------------------------------------- */

export type ExtraLoginSummary = { id: number; label: string; user: string; port: number }

type ExtraRow = { id: number; label: string; ssh_user: string; ssh_secret: string; ssh_port: number }

async function extraRows(companyId: number): Promise<ExtraRow[]> {
  const { data, error } = await tenantClient()
    .from('radio_extra_logins')
    .select('id, label, ssh_user, ssh_secret, ssh_port')
    .eq('company_id', companyId)
    .order('id')
  if (error) return []
  return (data ?? []) as ExtraRow[]
}

export async function listExtraLogins(companyId: number): Promise<ExtraLoginSummary[]> {
  return (await extraRows(companyId)).map((r) => ({ id: r.id, label: r.label, user: r.ssh_user, port: r.ssh_port }))
}

export async function addExtraLogin(
  companyId: number,
  by: number | null,
  input: { label: string; user: string; password: string; port: number }
): Promise<{ ok: true; id: number | null } | { ok: false; error: string }> {
  const user = input.user.trim()
  if (!/^[A-Za-z0-9_.@-]{1,32}$/.test(user)) return { ok: false, error: 'Enter the login name.' }
  if (!input.password) return { ok: false, error: 'Enter the password.' }
  if (!Number.isInteger(input.port) || input.port < 1 || input.port > 65535) {
    return { ok: false, error: 'The SSH port is a number from 1 to 65535 (usually 22).' }
  }
  // The same login typed again (say, from two radios' Manage boxes) is the one
  // already saved, not a second copy. The main login counts too: id null.
  const main = await fullLogin(companyId)
  if (main && main.user === user && main.password === input.password && main.port === input.port) {
    return { ok: true, id: null }
  }
  for (const r of await extraRows(companyId)) {
    if (r.ssh_user === user && r.ssh_port === input.port && decryptSecret(r.ssh_secret) === input.password) {
      return { ok: true, id: r.id }
    }
  }
  try {
    const { data, error } = await tenantClient()
      .from('radio_extra_logins')
      .insert({
        company_id: companyId,
        label: cleanCfgValue(input.label, 40) || user,
        ssh_user: user,
        ssh_secret: encryptSecret(input.password),
        ssh_port: input.port,
        created_by: by,
      })
      .select('id')
      .single()
    if (error) return { ok: false, error: 'Could not save: ' + error.message }
    return { ok: true, id: (data as { id: number }).id }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Could not encrypt the login.' }
  }
}

/** Which login a radio should be tried with first (null: the main one). */
export async function rememberLogin(companyId: number, deviceId: number, loginId: number | null): Promise<void> {
  await tenantClient()
    .from('network_devices')
    .update({ radio_login_id: loginId })
    .eq('company_id', companyId)
    .eq('id', deviceId)
}

export async function removeExtraLogin(companyId: number, id: number): Promise<boolean> {
  const { data, error } = await tenantClient()
    .from('radio_extra_logins')
    .delete()
    .eq('company_id', companyId)
    .eq('id', id)
    .select('id')
  return !error && Boolean(data?.length)
}

/** Every login to try on a radio: the one that worked last time first, then the main, then the others. */
async function loginsFor(companyId: number, remembered: number | null): Promise<FullLogin[]> {
  const main = await fullLogin(companyId)
  if (!main) return []
  const extras: FullLogin[] = []
  for (const r of await extraRows(companyId)) {
    const password = decryptSecret(r.ssh_secret)
    if (password) {
      extras.push({ ...main, ref: r.id, label: r.label, user: r.ssh_user, password, port: r.ssh_port })
    }
  }
  const all = [main, ...extras]
  const first = all.findIndex((l) => l.ref === remembered)
  if (first > 0) all.unshift(...all.splice(first, 1))
  return all
}

/** A community nobody will guess, unlike "public". */
export function newCommunity(): string {
  return 'isp' + randomBytes(9).toString('base64url').replace(/[^A-Za-z0-9]/g, 'x')
}

export async function saveRadioLogin(
  companyId: number,
  by: number | null,
  input: { user: string; password: string | null; port: number; contact: string; community: string | null }
): Promise<{ ok: true } | { ok: false; error: string }> {
  const user = input.user.trim()
  if (!/^[A-Za-z0-9_.@-]{1,32}$/.test(user)) return { ok: false, error: 'Enter the radios’ login name.' }
  if (!Number.isInteger(input.port) || input.port < 1 || input.port > 65535) {
    return { ok: false, error: 'The SSH port is a number from 1 to 65535 (usually 22).' }
  }
  const existing = await loginRow(companyId)
  if (existing === 'missing') return { ok: false, error: 'Radio logins need migration 0075.' }
  if (!input.password && !existing) return { ok: false, error: 'Enter the radios’ password.' }

  let community = existing ? decryptSecret(existing.snmp_community) : null
  if (input.community !== null && input.community.trim() !== '') {
    community = cleanCommunity(input.community)
    if (!community) return { ok: false, error: 'The community is 4 to 32 letters, digits, dots, dashes or underscores.' }
  }
  community ??= newCommunity()

  try {
    const row = {
      company_id: companyId,
      ssh_user: user,
      ssh_secret: input.password ? encryptSecret(input.password) : (existing as LoginRow).ssh_secret,
      ssh_port: input.port,
      snmp_community: encryptSecret(community),
      snmp_contact: cleanCfgValue(input.contact) || null,
      updated_at: new Date().toISOString(),
      updated_by: by,
    }
    const { error } = await tenantClient().from('radio_logins').upsert(row, { onConflict: 'company_id' })
    if (error) return { ok: false, error: 'Could not save: ' + error.message }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Could not encrypt the login.' }
  }
  return { ok: true }
}

/* ----------------------------------------------------------------------------
 * One radio
 * ------------------------------------------------------------------------- */

type DeviceRow = {
  id: number
  company_id: number
  name: string
  ip: string | null
  found_via: number | null
  site_id: number | null
  snmp: RadioReading | null
  radio_login_id: number | null
}

async function deviceRow(companyId: number, id: number): Promise<DeviceRow | null> {
  const { data } = await tenantClient()
    .from('network_devices')
    .select('id, company_id, name, ip, found_via, site_id, snmp, radio_login_id')
    .eq('company_id', companyId)
    .eq('id', id)
    .maybeSingle()
  return (data as DeviceRow | null) ?? null
}

export async function locationFor(companyId: number, d: { site_id: number | null; name: string }): Promise<string> {
  if (d.site_id) {
    const { data } = await tenantClient()
      .from('network_sites')
      .select('name')
      .eq('company_id', companyId)
      .eq('id', d.site_id)
      .maybeSingle()
    const name = (data as { name: string } | null)?.name
    if (name) return name
  }
  return d.name
}

async function companyName(companyId: number): Promise<string> {
  const { data } = await tenantClient().from('companies').select('name').eq('id', companyId).maybeSingle()
  return (data as { name: string } | null)?.name ?? ''
}

export type RadioStep = { outcome: RadioOutcome | 'checked'; message: string; look?: RadioLook }

/** The way in: which router, which port. Throws a RadioError saying what is missing. */
async function reach(d: DeviceRow, sshPort: number): Promise<{ router: PollTarget; port: number }> {
  if (!d.ip) throw new RadioError('unreachable', 'This radio has no IP address recorded.')
  if (!d.found_via) {
    throw new RadioError('unreachable', 'No router is on record as hearing this radio, so ISPMan has no way to it.')
  }
  const router = await routerLoginFor(d.company_id, d.found_via)
  if (!router) throw new RadioError('unreachable', 'ISPMan cannot log in to the router this radio sits behind.')
  let ports: Map<number, number>
  try {
    ports = await ensureRadioForwards(router, [{ id: d.id, ip: d.ip }], sshPort)
  } catch (err) {
    throw new RadioError(
      'unreachable',
      'Could not set up the way in on ' + router.name + ': ' + (err instanceof Error ? err.message : String(err))
    )
  }
  const port = ports.get(d.id) as number
  await tenantClient().from('network_devices').update({ forward_port: port }).eq('id', d.id)
  return { router, port }
}

function describe(err: unknown): { outcome: RadioOutcome; message: string } {
  if (err instanceof RadioError) return { outcome: err.outcome, message: err.message }
  return { outcome: 'failed', message: err instanceof Error ? err.message : String(err) }
}

/**
 * Runs `fn` with each saved login in turn until one is let in. A refused
 * password moves on to the next login; so does a refused connection when a
 * later login uses another SSH port. The login that worked is remembered on
 * the radio.
 */
async function withLogins<T>(
  d: DeviceRow,
  logins: FullLogin[],
  fn: (login: FullLogin, router: PollTarget, port: number) => Promise<T>
): Promise<{ value: T; login: FullLogin; router: PollTarget; port: number }> {
  let last: unknown = null
  let refusedLogins = 0
  for (let i = 0; i < logins.length; i++) {
    const login = logins[i]
    try {
      const { router, port } = await reach(d, login.port)
      const value = await fn(login, router, port)
      if (d.radio_login_id !== login.ref) {
        await tenantClient().from('network_devices').update({ radio_login_id: login.ref }).eq('id', d.id)
      }
      return { value, login, router, port }
    } catch (err) {
      last = err
      if (!(err instanceof RadioError)) throw err
      if (err.outcome === 'wrong_login') {
        refusedLogins += 1
        continue
      }
      const otherPortLater = logins.slice(i + 1).some((l) => l.port !== login.port)
      if (err.outcome === 'unreachable' && otherPortLater && /ECONNREFUSED/.test(err.message)) continue
      throw err
    }
  }
  if (refusedLogins > 0 && last instanceof RadioError && last.outcome === 'wrong_login') {
    throw new RadioError(
      'wrong_login',
      logins.length === 1
        ? 'The radio refused the login.'
        : 'The radio refused all ' + logins.length + ' saved logins.'
    )
  }
  throw last
}

/** SSH refused outright: the radio is there but has SSH switched off. */
const sshOff = (err: unknown) =>
  err instanceof RadioError && err.outcome === 'unreachable' && /ECONNREFUSED/.test(err.message)

const via = (l: FullLogin) => (l.ref === null ? '' : ' with "' + l.label + '"')

/** Log in and look: firmware, and how SNMP is set now. Changes nothing on the radio. */
export async function checkOneRadio(companyId: number, deviceId: number): Promise<RadioStep> {
  const d = await deviceRow(companyId, deviceId)
  if (!d) return { outcome: 'failed', message: 'That device is not on your list.' }
  const logins = await loginsFor(companyId, d.radio_login_id)
  if (!logins.length) return { outcome: 'failed', message: 'Save the radios’ login first.' }
  try {
    const { value: look, login } = await withLogins(d, logins, (l, router, port) =>
      checkRadio({ host: router.tunnelIp, port, user: l.user, password: l.password })
    )
    if (!look.airos) {
      return { outcome: 'not_airos', message: 'Logged in, but this is not an airOS radio. ISPMan will leave it alone.', look }
    }
    await saveModel(companyId, deviceId, look.model)
    const on = look.snmp.status === 'enabled'
    return {
      outcome: 'checked',
      message:
        'Logged in' + via(login) + (look.firmware ? ' (' + look.firmware + ')' : '') + '. SNMP is ' + (on ? 'on' : 'off') + '.',
      look,
    }
  } catch (err) {
    if (!sshOff(err)) return describe(err)
    // SSH is off on this radio: look through its web page instead.
    try {
      const { value: look, login } = await withLogins(d, logins, (l, router) =>
        checkRadioWeb({ host: router.tunnelIp, port: radioWebPort(d.id), user: l.user, password: l.password })
      )
      if (!look.airos) {
        return { outcome: 'not_airos', message: 'Signed in, but this is not an airOS radio. ISPMan will leave it alone.', look }
      }
      return {
        outcome: 'checked',
        message: 'Signed in to its web page' + via(login) + ' (SSH is off). SNMP is ' + (look.snmp.status === 'enabled' ? 'on' : 'off') + '.',
        look,
      }
    } catch (webErr) {
      return describe(webErr)
    }
  }
}

/** Turn SNMP on, then check it answers. Records the result on the device. */
export async function enableOneRadio(companyId: number, deviceId: number): Promise<RadioStep> {
  const d = await deviceRow(companyId, deviceId)
  if (!d) return { outcome: 'failed', message: 'That device is not on your list.' }
  const logins = await loginsFor(companyId, d.radio_login_id)
  if (!logins.length) return { outcome: 'failed', message: 'Save the radios’ login first.' }
  const main = logins.find((l) => l.ref === null) as FullLogin

  let step: RadioStep
  try {
    const contact = main.contact || (await companyName(companyId))
    const location = await locationFor(companyId, d)
    const values = { community: main.community, contact, location }
    let web = false
    let done
    try {
      done = await withLogins(d, logins, (l, r, p) =>
        enableSnmp({ host: r.tunnelIp, port: p, user: l.user, password: l.password }, values)
      )
    } catch (err) {
      if (!sshOff(err)) throw err
      // SSH is off on this radio: make the same change through its web page.
      web = true
      done = await withLogins(d, logins, (l, r) =>
        enableSnmpWeb({ host: r.tunnelIp, port: radioWebPort(d.id), user: l.user, password: l.password }, values)
      )
    }
    const { value: res, login, router, port } = done
    await saveModel(companyId, d.id, res.model)
    const how = web ? ' through its web page (SSH is off)' : ''
    if (!res.applied) {
      step = { outcome: 'done', message: 'Saved' + how + via(login) + '. This radio applies it when it next restarts.' }
    } else {
      // The radio reloads its settings in the background; give it time.
      let name: string | null = null
      for (let i = 0; i < 4 && name === null; i++) {
        await new Promise((r) => setTimeout(r, 8000))
        name = await snmpAnswers(router.tunnelIp, port, main.community)
      }
      step = name !== null
        ? { outcome: 'done', message: 'SNMP is on and answering' + how + via(login) + '.' }
        : { outcome: 'done', message: 'Saved and applied' + how + via(login) + '. SNMP is not answering yet; ISPMan will keep trying.' }
    }
  } catch (err) {
    step = describe(err)
  }

  await tenantClient()
    .from('network_devices')
    .update({ snmp_state: step.outcome === 'done' ? 'on' : 'failed', snmp_note: step.message })
    .eq('id', deviceId)
  return step
}

/* ----------------------------------------------------------------------------
 * The queue
 * ------------------------------------------------------------------------- */

export type RadioJob = {
  id: number
  deviceId: number
  deviceName: string
  status: string
  result: string | null
  runAfter: string
  doneAt: string | null
}

export async function queueRadios(
  companyId: number,
  by: number | null,
  deviceIds: number[],
  runAfter: Date
): Promise<{ ok: true; queued: number } | { ok: false; error: string }> {
  const { data: ok } = await tenantClient()
    .from('network_devices')
    .select('id')
    .eq('company_id', companyId)
    .in('id', deviceIds)
  const ids = ((ok ?? []) as { id: number }[]).map((r) => r.id)
  if (ids.length === 0) return { ok: false, error: 'None of those radios are on your list.' }
  // A radio already waiting is not queued twice.
  await tenantClient()
    .from('radio_snmp_jobs')
    .update({ status: 'cancelled', done_at: new Date().toISOString() })
    .eq('company_id', companyId)
    .eq('status', 'waiting')
    .in('device_id', ids)
  const { error } = await tenantClient()
    .from('radio_snmp_jobs')
    .insert(ids.map((id) => ({ company_id: companyId, device_id: id, run_after: runAfter.toISOString(), created_by: by })))
  if (error) return { ok: false, error: 'Could not queue: ' + error.message }
  return { ok: true, queued: ids.length }
}

export async function cancelWaiting(companyId: number): Promise<number> {
  const { data } = await tenantClient()
    .from('radio_snmp_jobs')
    .update({ status: 'cancelled', done_at: new Date().toISOString() })
    .eq('company_id', companyId)
    .eq('status', 'waiting')
    .select('id')
  return (data ?? []).length
}

export async function recentJobs(companyId: number, limit = 200): Promise<RadioJob[]> {
  const { data, error } = await tenantClient()
    .from('radio_snmp_jobs')
    .select('id, device_id, status, result, run_after, done_at, network_devices(name)')
    .eq('company_id', companyId)
    .order('id', { ascending: false })
    .limit(limit)
  if (error) return []
  return ((data ?? []) as unknown as {
    id: number; device_id: number; status: string; result: string | null; run_after: string; done_at: string | null
    network_devices: { name: string } | { name: string }[] | null
  }[]).map((r) => {
    const dev = Array.isArray(r.network_devices) ? r.network_devices[0] : r.network_devices
    return {
      id: r.id,
      deviceId: r.device_id,
      deviceName: dev?.name ?? 'Device #' + r.device_id,
      status: r.status,
      result: r.result,
      runAfter: r.run_after,
      doneAt: r.done_at,
    }
  })
}

/**
 * Works through waiting jobs, one radio at a time, until the time given runs
 * out. Called from the five-minute ticker; unscoped, like the other passes.
 */
export async function runRadioJobs(budgetMs: number): Promise<{ ran: number }> {
  const stopAt = Date.now() + budgetMs
  let ran = 0
  // A job left 'running' by a restart mid-way goes back in the queue.
  await tenantClient()
    .from('radio_snmp_jobs')
    .update({ status: 'waiting' })
    .eq('status', 'running')
    .lt('run_after', new Date(Date.now() - 15 * 60_000).toISOString())
  while (Date.now() + 60_000 < stopAt) {
    const { data, error } = await tenantClient()
      .from('radio_snmp_jobs')
      .select('id, company_id, device_id')
      .eq('status', 'waiting')
      .lte('run_after', new Date().toISOString())
      .order('id')
      .limit(1)
    if (error || !data?.length) break
    const job = data[0] as { id: number; company_id: number; device_id: number }
    const { data: claimed } = await tenantClient()
      .from('radio_snmp_jobs')
      .update({ status: 'running' })
      .eq('id', job.id)
      .eq('status', 'waiting')
      .select('id')
    if (!claimed?.length) continue
    const step = await enableOneRadio(job.company_id, job.device_id)
    await tenantClient()
      .from('radio_snmp_jobs')
      .update({ status: step.outcome === 'checked' ? 'done' : step.outcome, result: step.message, done_at: new Date().toISOString() })
      .eq('id', job.id)
    ran += 1
  }
  return { ran }
}

/* ----------------------------------------------------------------------------
 * Reading
 * ------------------------------------------------------------------------- */

/**
 * Reads every radio with SNMP on, every company, a few at a time. Each radio
 * is reached through the port its router already has for it.
 */
export async function readRadios(budgetMs: number): Promise<{ read: number; silent: number }> {
  const stopAt = Date.now() + budgetMs
  const { data, error } = await tenantClient()
    .from('network_devices')
    .select('id, company_id, found_via, forward_port, snmp')
    .eq('snmp_state', 'on')
    .not('forward_port', 'is', null)
    .not('found_via', 'is', null)
    .limit(5000)
  if (error || !data?.length) return { read: 0, silent: 0 }
  const rows = data as { id: number; company_id: number; found_via: number; forward_port: number; snmp: RadioReading | null }[]

  const routers = new Map<string, PollTarget | null>()
  const logins = new Map<number, FullLogin | null>()
  let read = 0
  let silent = 0
  const queue = [...rows]
  const worker = async () => {
    for (;;) {
      const r = queue.shift()
      if (!r || Date.now() > stopAt) return
      const rk = r.company_id + ':' + r.found_via
      if (!routers.has(rk)) routers.set(rk, await routerLoginFor(r.company_id, r.found_via).catch(() => null))
      if (!logins.has(r.company_id)) logins.set(r.company_id, await fullLogin(r.company_id))
      const router = routers.get(rk)
      const login = logins.get(r.company_id)
      if (!router || !login) continue
      const reading = await readRadio(router.tunnelIp, r.forward_port, login.community, r.snmp).catch(() => null)
      if (reading) {
        read += 1
        await tenantClient()
          .from('network_devices')
          .update({ snmp: reading, snmp_read_at: new Date().toISOString() })
          .eq('id', r.id)
      } else {
        silent += 1
      }
    }
  }
  await Promise.all(Array.from({ length: 12 }, worker))
  return { read, silent }
}

/** Device id → its last reading, for the device list. Empty before migration 0075. */
export async function radioReadings(
  companyId: number
): Promise<Map<number, { state: string | null; note: string | null; reading: RadioReading | null; readAt: string | null }>> {
  const out = new Map<number, { state: string | null; note: string | null; reading: RadioReading | null; readAt: string | null }>()
  const { data, error } = await tenantClient()
    .from('network_devices')
    .select('id, snmp_state, snmp_note, snmp, snmp_read_at')
    .eq('company_id', companyId)
    .not('snmp_state', 'is', null)
    .limit(5000)
  if (error) return out
  for (const r of (data ?? []) as { id: number; snmp_state: string | null; snmp_note: string | null; snmp: RadioReading | null; snmp_read_at: string | null }[]) {
    out.set(r.id, { state: r.snmp_state, note: r.snmp_note, reading: r.snmp, readAt: r.snmp_read_at })
  }
  return out
}

/* ----------------------------------------------------------------------------
 * An access point and the radios connected to it (opened from the list)
 * ------------------------------------------------------------------------- */

export type ConnectedRadio = Station & Partial<Omit<SurveyStation, keyof Station>> & {
  /** The device on the company's list this is, matched by IP or MAC. */
  deviceId: number | null
  model: string | null
  kind: string | null
  customer: { id: number; name: string } | null
}

export type ApView =
  | {
      ok: true
      ap: { id: number; name: string; ip: string | null; model: string | null; reading: RadioReading | null; readAt: string | null }
      radios: ConnectedRadio[]
      pictures: Record<string, string>
      /** Set when the access point did not answer: the list is the one saved then. */
      savedAt?: string | null
    }
  | { ok: false; error: string }

/** Model names as a key: "PowerBeam 5AC Gen2" and "powerbeam 5ac gen2" are one picture. */
export function modelKey(model: string): string {
  return model.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 80)
}

/** MACs one or two apart are the same radio: its wireless and wired ports. */
export function macNear(a: string, b: string): boolean {
  const x = parseInt(a.replace(/:/g, ''), 16)
  const y = parseInt(b.replace(/:/g, ''), 16)
  return Number.isFinite(x) && Number.isFinite(y) && Math.abs(x - y) <= 3
}

/**
 * The device on the list a connected radio is: by MAC first (a radio's own
 * ports are numbered side by side), then by IP, but only an IP that this one
 * radio has. Radios set up as routers often all report the same LAN address
 * (192.168.10.1), and matching on that ties them all to one customer.
 */
export function matchStation<T extends { id: number; ip: string | null; mac: string | null }>(
  st: { ip: string | null; mac: string },
  all: T[],
  stations: { ip: string | null }[],
  skipId?: number
): T | undefined {
  const pool = skipId == null ? all : all.filter((x) => x.id !== skipId)
  const byMac = pool.find((x) => x.mac && macNear(x.mac, st.mac))
  if (byMac) return byMac
  if (!st.ip) return undefined
  if (stations.filter((o) => o.ip === st.ip).length > 1) return undefined
  const byIp = pool.filter((x) => x.ip === st.ip)
  return byIp.length === 1 ? byIp[0] : undefined
}

export async function picturesFor(companyId: number, models: string[]): Promise<Record<string, string>> {
  const keys = [...new Set(models.filter(Boolean).map(modelKey))]
  if (!keys.length) return {}
  const { data, error } = await tenantClient()
    .from('radio_pictures')
    .select('model, image')
    .eq('company_id', companyId)
    .in('model', keys)
  if (error) return {}
  return Object.fromEntries(((data ?? []) as { model: string; image: string }[]).map((r) => [r.model, r.image]))
}

export async function savePicture(
  companyId: number,
  by: number | null,
  model: string,
  image: string | null
): Promise<{ ok: true } | { ok: false; error: string }> {
  const key = modelKey(model)
  if (!key) return { ok: false, error: 'Which model is this picture for?' }
  if (image === null) {
    await tenantClient().from('radio_pictures').delete().eq('company_id', companyId).eq('model', key)
    return { ok: true }
  }
  if (!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(image)) {
    return { ok: false, error: 'That is not a PNG, JPEG or WebP picture.' }
  }
  if (image.length > 400_000) return { ok: false, error: 'That picture is too big. Use one under 300 KB.' }
  const { error } = await tenantClient()
    .from('radio_pictures')
    .upsert({ company_id: companyId, model: key, image, updated_at: new Date().toISOString(), updated_by: by }, { onConflict: 'company_id,model' })
  return error ? { ok: false, error: 'Could not save: ' + error.message } : { ok: true }
}

export async function apView(companyId: number, deviceId: number): Promise<ApView> {
  const { data } = await tenantClient()
    .from('network_devices')
    .select('id, name, ip, model, found_via, forward_port, snmp, snmp_read_at, snmp_state')
    .eq('company_id', companyId)
    .eq('id', deviceId)
    .maybeSingle()
  const d = data as {
    id: number; name: string; ip: string | null; model: string | null; found_via: number | null
    forward_port: number | null; snmp: RadioReading | null; snmp_read_at: string | null; snmp_state: string | null
  } | null
  if (!d) return { ok: false, error: 'That device is not on your list.' }
  let live: { model: string | null; stations: Station[] } | null = null
  // The demo company's radios are not real: show the list saved with them.
  if (await isDemoCompany(companyId)) {
    const { data: sv } = await tenantClient().from('network_devices').select('survey').eq('id', d.id).maybeSingle()
    const stored = (sv as { survey: { stations?: Station[] } | null } | null)?.survey?.stations ?? []
    live = { model: d.model, stations: stored }
  }
  if (!live && d.snmp_state === 'on' && d.forward_port && d.found_via) {
    const main = await fullLogin(companyId)
    const router = await routerLoginFor(companyId, d.found_via)
    if (main && router) {
      live = await readStations(router.tunnelIp, d.forward_port, main.community).catch(() => null)
    }
  }
  // No SNMP, or it did not answer: sign in and read the list from the radio.
  let savedAt: string | null = null
  if (!live) {
    const step = await surveyOneRadio(companyId, d.id)
    if (step.ok) {
      live = { model: step.survey.model, stations: step.survey.stations }
    } else {
      // Offline, or it refused: who was connected the last time it answered,
      // which for an offline access point is exactly who it has let down.
      const { data: sv } = await tenantClient().from('network_devices').select('survey').eq('id', d.id).maybeSingle()
      const stored = (sv as { survey: { at?: string; stations?: Station[] } | null } | null)?.survey
      if (!stored?.stations?.length) return { ok: false, error: step.message }
      live = { model: d.model, stations: stored.stations }
      savedAt = stored.at ?? null
    }
  }

  let model = d.model
  if (!model && live.model) {
    model = live.model
    await tenantClient().from('network_devices').update({ model }).eq('id', d.id)
  }

  // Match each connected radio to the company's own list.
  const { data: devs } = await tenantClient()
    .from('network_devices')
    .select('id, ip, mac, model, kind, name')
    .eq('company_id', companyId)
    .limit(5000)
  const all = (devs ?? []) as { id: number; ip: string | null; mac: string | null; model: string | null; kind: string; name: string }[]
  const owners = await deviceCustomers(companyId)
  const radios: ConnectedRadio[] = live.stations.map((st) => {
    const hit = matchStation(st, all, live.stations)
    return {
      ...st,
      deviceId: hit?.id ?? null,
      model: (st as Station & { model?: string | null }).model ?? hit?.model ?? null,
      kind: hit?.kind ?? null,
      customer: hit ? owners.get(hit.id) ?? null : null,
    }
  })

  return {
    ok: true,
    ap: { id: d.id, name: d.name, ip: d.ip, model, reading: d.snmp, readAt: d.snmp_read_at },
    radios,
    pictures: await picturesFor(companyId, [model ?? '', ...radios.map((r) => r.model ?? '')]),
    savedAt,
  }
}

/* ----------------------------------------------------------------------------
 * A customer's radio, as their access point hears it
 *
 * THE ACCESS POINT IS ASKED, NOT THE CUSTOMER'S RADIO. Customer radios rarely
 * have SNMP on; the access points the operator turned it on for list every
 * connected radio with its signal, noise, CCQ, rates and distance. So every
 * such access point of the company is read at once and the customer's radio is
 * picked out by its IP, or by a MAC within three of one on record (a radio's
 * wireless and wired ports are numbered side by side).
 * ------------------------------------------------------------------------- */

export type CustomerSignal =
  | {
      ok: true
      ap: { id: number; name: string }
      station: Station
      /** Set when this is the reading saved at the access point's last sign-in, not a live one. */
      savedAt?: string | null
    }
  | { ok: false; reason: 'no_radio' | 'no_snmp' | 'not_found' | 'error'; error?: string; checked?: number }

/**
 * `currentIp` is the address on the customer's page (their RADIUS session):
 * an access point lists it against the radio that customer is behind, so the
 * radio is found even when none is linked to the customer.
 */
export async function customerSignal(companyId: number, customerId: number, currentIp?: string | null): Promise<CustomerSignal> {
  const db = tenantClient()
  const { data: mine } = await db
    .from('network_devices')
    .select('ip, mac')
    .eq('company_id', companyId)
    .eq('customer_id', customerId)
    .eq('kind', 'cpe')
  const radios = (mine ?? []) as { ip: string | null; mac: string | null }[]
  const { data: cust } = await db
    .from('customers')
    .select('mac_address')
    .eq('company_id', companyId)
    .eq('id', customerId)
    .maybeSingle()
  const macs = [
    ...radios.map((r) => r.mac),
    (cust as { mac_address: string | null } | null)?.mac_address ?? null,
  ].filter((m): m is string => !!m).map((m) => m.toUpperCase())
  const ips = [...radios.map((r) => r.ip), currentIp ?? null].filter((x): x is string => !!x)
  if (!macs.length && !ips.length) return { ok: false, reason: 'no_radio' }

  // The demo company: read the station lists saved on its access points.
  if (await isDemoCompany(companyId)) {
    const { data: saved } = await db
      .from('network_devices')
      .select('id, name, survey')
      .eq('company_id', companyId)
      .in('kind', ['ap', 'backhaul'])
      .not('survey', 'is', null)
    for (const ap of (saved ?? []) as { id: number; name: string; survey: { stations?: Station[] } }[]) {
      const st = (ap.survey.stations ?? []).find(
        (x) => macs.some((m) => macNear(m, x.mac)) || (x.ip != null && ips.includes(x.ip))
      )
      if (st) return { ok: true, ap: { id: ap.id, name: ap.name }, station: st }
    }
    return { ok: false, reason: 'not_found', checked: (saved ?? []).length }
  }

  // The lists saved when ISPMan last signed in to each access point: for
  // access points without SNMP, or when the live read finds nothing.
  const fromSaved = async (): Promise<CustomerSignal | null> => {
    const { data: saved } = await db
      .from('network_devices')
      .select('id, name, survey')
      .eq('company_id', companyId)
      .in('kind', ['ap', 'backhaul'])
      .not('survey', 'is', null)
    for (const ap of (saved ?? []) as { id: number; name: string; survey: { at?: string; stations?: Station[] } }[]) {
      const sts = ap.survey.stations ?? []
      const st =
        sts.find((x) => macs.some((m) => macNear(m, x.mac))) ??
        sts.find((x) => x.ip != null && ips.includes(x.ip) && sts.filter((o) => o.ip === x.ip).length === 1)
      if (st) return { ok: true, ap: { id: ap.id, name: ap.name }, station: st, savedAt: ap.survey.at ?? null }
    }
    return null
  }

  const { data: aps } = await db
    .from('network_devices')
    .select('id, name, found_via, forward_port')
    .eq('company_id', companyId)
    .in('kind', ['ap', 'backhaul'])
    .eq('snmp_state', 'on')
    .not('forward_port', 'is', null)
    .not('found_via', 'is', null)
  const list = (aps ?? []) as { id: number; name: string; found_via: number; forward_port: number }[]
  if (!list.length) return (await fromSaved()) ?? { ok: false, reason: 'no_snmp' }

  const main = await fullLogin(companyId)
  if (!main) return (await fromSaved()) ?? { ok: false, reason: 'no_snmp' }

  const routers = new Map<number, Awaited<ReturnType<typeof routerLoginFor>>>()
  for (const id of new Set(list.map((a) => a.found_via))) routers.set(id, await routerLoginFor(companyId, id))

  const within = <T,>(p: Promise<T>, ms: number) =>
    Promise.race([p, new Promise<null>((r) => setTimeout(() => r(null), ms))])

  const reads = await Promise.all(
    list.map(async (ap) => {
      const router = routers.get(ap.found_via)
      if (!router) return null
      const live = await within(readStations(router.tunnelIp, ap.forward_port, main.community).catch(() => null), 12_000)
      if (!live) return null
      // MAC first; an IP only when no other radio on this AP reports it.
      const st =
        live.stations.find((s) => macs.some((m) => macNear(m, s.mac))) ??
        live.stations.find(
          (s) => s.ip && ips.includes(s.ip) && live.stations.filter((o) => o.ip === s.ip).length === 1
        )
      return st ? { ap, st } : null
    })
  )
  const hit = reads.find((r) => r !== null)
  if (!hit) return (await fromSaved()) ?? { ok: false, reason: 'not_found', checked: list.length }
  return { ok: true, ap: { id: hit.ap.id, name: hit.ap.name }, station: hit.st }
}

/**
 * The model the radio reported about itself when ISPMan signed in. Kept over
 * whatever discovery guessed: the router's neighbour list rarely names a
 * Ubiquiti model, and the radio's own board file is exact.
 */
async function saveModel(companyId: number, deviceId: number, model: string | null | undefined): Promise<void> {
  const m = (model ?? '').trim().slice(0, 80)
  if (!m) return
  await tenantClient().from('network_devices').update({ model: m }).eq('company_id', companyId).eq('id', deviceId)
}


/* ----------------------------------------------------------------------------
 * Surveying: signing in to see what a radio is and who is connected to it
 * (migration 0081). Changes nothing on the radio.
 * ------------------------------------------------------------------------- */

export type SurveyStep =
  | { ok: true; survey: Survey; changes: string[] }
  | { ok: false; outcome: RadioOutcome; message: string }

/** "Ubiquiti 10.10.4.10", "Ubiquiti E4:38:83:B9:93:BB": a name discovery made up, safe to replace. */
const madeUpName = (name: string) => /^(ubiquiti|mimosa|unknown|device)\s+[0-9a-f:.]+$/i.test(name.trim())

/**
 * Signs in to one radio (SSH, or its web page when SSH is off) and records:
 * its model and name, whether it is an access point or a station, and, for an
 * access point, the radios connected to it with their models. Each connected
 * radio already on the company's list gets its model from here.
 *
 * The device type is corrected from the radio's own mode only where nobody
 * chose it on the device list.
 */
export async function surveyOneRadio(companyId: number, deviceId: number): Promise<SurveyStep> {
  const db = tenantClient()
  const { data: row } = await db
    .from('network_devices')
    .select('id, company_id, name, ip, found_via, site_id, snmp, radio_login_id, kind, model, kind_set_by_user, customer_id')
    .eq('company_id', companyId)
    .eq('id', deviceId)
    .maybeSingle()
  const d = row as (DeviceRow & { kind: string; model: string | null; kind_set_by_user: boolean; customer_id: number | null }) | null
  if (!d) return { ok: false, outcome: 'failed', message: 'That device is not on your list.' }
  const logins = await loginsFor(companyId, d.radio_login_id)
  if (!logins.length) return { ok: false, outcome: 'failed', message: 'Save the radios’ login first.' }

  let survey: Survey
  try {
    try {
      survey = (await withLogins(d, logins, (l, router, port) =>
        surveyRadio({ host: router.tunnelIp, port, user: l.user, password: l.password })
      )).value
    } catch (err) {
      if (!sshOff(err)) throw err
      survey = (await withLogins(d, logins, (l, router) =>
        surveyRadioWeb({ host: router.tunnelIp, port: radioWebPort(d.id), user: l.user, password: l.password })
      )).value
    }
  } catch (err) {
    const f = describe(err)
    await db.from('network_devices').update({ survey_note: f.message, survey_at: new Date().toISOString() }).eq('id', d.id)
    return { ok: false, outcome: f.outcome, message: f.message }
  }

  const changes: string[] = []
  const patch: Record<string, unknown> = {
    radio_mode: survey.mode,
    survey: { at: new Date().toISOString(), name: survey.name, firmware: survey.firmware, ptp: survey.ptp, stations: survey.stations },
    survey_at: new Date().toISOString(),
    survey_note: null,
  }
  if (survey.model && survey.model !== d.model) {
    patch.model = survey.model.slice(0, 80)
    changes.push('model ' + survey.model)
  }
  if (survey.name && madeUpName(d.name)) {
    patch.name = survey.name.slice(0, 80)
    changes.push('named ' + survey.name)
  }
  // Only devices on the gear list are signed in to, so a station here is the
  // far end of a link, never a customer's radio. A link stays a link; an
  // "access point" that is really a station becomes a link; anything that is
  // really an access point becomes one.
  if (!d.kind_set_by_user && survey.mode) {
    const airfiber = /airfiber/i.test(survey.model ?? '')
    // A station linked to a customer is that customer's radio.
    const want =
      survey.mode === 'station' && d.customer_id != null && !airfiber
        ? 'cpe'
        : d.kind === 'backhaul' || airfiber || survey.ptp || survey.mode === 'station' ? 'backhaul' : 'ap'
    if (d.kind !== want && ['ap', 'cpe', 'other'].includes(d.kind)) {
      patch.kind = want
      changes.push(d.kind + ' → ' + want)
    }
  }
  await db.from('network_devices').update(patch).eq('id', d.id)

  // The connected radios on the company's list take the model their access
  // point heard from them.
  if (survey.stations.some((st) => st.model)) {
    const { data: devs } = await db
      .from('network_devices')
      .select('id, ip, mac, model')
      .eq('company_id', companyId)
      .limit(5000)
    const all = (devs ?? []) as { id: number; ip: string | null; mac: string | null; model: string | null }[]
    let named = 0
    for (const st of survey.stations) {
      if (!st.model) continue
      const hit = matchStation(st, all, survey.stations, d.id)
      if (hit && hit.model !== st.model) {
        await db.from('network_devices').update({ model: st.model }).eq('id', hit.id)
        named += 1
      }
    }
    if (named) changes.push(named + ' connected radio' + (named === 1 ? '' : 's') + ' given a model')
  }
  return { ok: true, survey, changes }
}

/**
 * Signs in to every Ubiquiti access point and link of every company with a
 * radio login, once a day each, a few at a time. Called from the radios
 * ticker. Customer radios are not signed in to one by one: their access
 * point names their model.
 */
export async function surveyRadios(budgetMs: number): Promise<{ surveyed: number; failed: number }> {
  const stopAt = Date.now() + budgetMs
  const { data: logins } = await tenantClient().from('radio_logins').select('company_id')
  const companies = [...new Set(((logins ?? []) as { company_id: number }[]).map((r) => r.company_id))]
  if (!companies.length) return { surveyed: 0, failed: 0 }
  const dayAgo = new Date(Date.now() - 24 * 3600_000).toISOString()
  const { data, error } = await tenantClient()
    .from('network_devices')
    .select('id, company_id, brand, survey_at')
    .in('company_id', companies)
    .in('kind', ['ap', 'backhaul'])
    .not('ip', 'is', null)
    .not('found_via', 'is', null)
    .or('survey_at.is.null,survey_at.lt.' + dayAgo)
    .order('survey_at', { ascending: true, nullsFirst: true })
    .limit(200)
  if (error || !data?.length) return { surveyed: 0, failed: 0 }
  const queue = (data as { id: number; company_id: number; brand: string | null }[]).filter(
    (r) => !r.brand || /ubiquiti/i.test(r.brand)
  )
  let surveyed = 0
  let failed = 0
  const worker = async () => {
    for (;;) {
      const r = queue.shift()
      if (!r || Date.now() + 45_000 > stopAt) return
      const step = await surveyOneRadio(r.company_id, r.id).catch((err) => ({
        ok: false as const, outcome: 'failed' as const, message: err instanceof Error ? err.message : String(err),
      }))
      if (step.ok) {
        surveyed += 1
        console.log('[radios] surveyed', r.id, step.survey.mode ?? '?', step.survey.model ?? '?', step.survey.stations.length + ' connected', step.changes.join('; '))
      } else {
        failed += 1
        console.log('[radios] could not survey', r.id + ':', step.message)
      }
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker))
  return { surveyed, failed }
}
