import 'server-only'

import { oltWithLogin, listOlts } from '@/lib/data/olts'
import { DEMO_OLT_HOST, demoOltConfig, oltRouterLogin as routerLoginFor, runDemoJob } from '@/lib/olt/demo'
import { oltForwardPort } from '@/lib/olt/forward'
import { TelnetSession, CliError, type CliTarget } from '@/lib/olt/telnet'
import type { OltLogin } from '@/lib/olt/types'
import { login, parseCards, run, PROMPT } from '@/lib/olt/zte'
import { cardTypeFor, onusOn, onuTemplate, parseConfig, slotRestore } from '@/lib/olt/zte-config'
import { tenantClient } from '@/lib/supabase/tenant'

/**
 * Long work on a ZTE OLT, run on the server: daily and manual backups, setting
 * up a replaced or new card, and putting back missing ONU settings.
 *
 * One job per OLT at a time. Progress goes to olt_jobs as it runs, so the page
 * can show it and the work carries on if the page is closed. Every job that
 * changes anything takes a backup first. The olt_jobs row is the record of
 * who ran it and what it did; the audit log needs a signed-in request, which
 * a job running on after the page has gone does not have.
 */

export type JobKind = 'card-replace' | 'card-prepare' | 'repair-settings'

type Reach = { target: CliTarget; login: OltLogin; name: string }

async function reach(companyId: number, oltId: number): Promise<Reach | { error: string }> {
  const found = await oltWithLogin(companyId, oltId)
  if (!found) return { error: 'That OLT was not found.' }
  if (found.olt.brand !== 'zte') return { error: 'This is only available for ZTE OLTs so far.' }
  const router = await routerLoginFor(companyId, found.olt.tunnelId)
  if (!router) return { error: 'ISPMan has no login on the router this OLT sits behind.' }
  return {
    target: { host: router.tunnelIp, port: found.olt.forwardPort ?? oltForwardPort(found.olt.id) },
    login: found.login,
    name: found.olt.name,
  }
}

/** One telnet session for the length of a job. */
async function withSession<T>(r: Reach, fn: (s: TelnetSession) => Promise<T>): Promise<T> {
  const s = new TelnetSession(r.target)
  await s.open()
  try {
    await login(s, r.login)
    await run(s, 'terminal length 0')
    return await fn(s)
  } finally {
    s.close()
  }
}

/**
 * The whole running configuration. A full OLT takes a while to print it.
 *
 * Read to its last line, `end`, then the prompt. Waiting for the prompt alone
 * is not safe here: a line inside the configuration can end in > or # (a
 * description, say) and look like it, and a backup cut short there loses
 * every ONU after it. Seen on a real C320, 21 Dec 2026.
 */
async function readConfig(s: TelnetSession): Promise<string> {
  s.send('show running-config')
  const raw = await s.until(/(?:^|\n)end[ \t]*\r?\n[^\r\n]{1,60}[#>] ?$/, 'reading the configuration', 240_000)
  const text = raw.replace(/\r/g, '').split('\n').slice(1, -1).join('\n')
  if (!/\nend\s*$/.test(text)) throw new Error('The configuration came back incomplete. Nothing was changed.')
  return text
}

/**
 * Each ONU's own settings, asked one ONU at a time.
 *
 * The full configuration printout cannot be trusted for these: on a real C320
 * it left out the ONU-side settings of about a fifth of its ONUs while the
 * ONUs still had them (`show onu running config` showed them). Missed there,
 * they are lost when a card is set up again. Asking each ONU is slower — about
 * a third of a second each — but complete.
 */
async function readOnuSettings(
  s: TelnetSession,
  keys: string[],
  onProgress?: (done: number) => Promise<void>
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>()
  let i = 0
  for (const k of keys) {
    const text = await run(s, 'show onu running config gpon-onu_1/' + k, 30_000)
    if (!/%Error|%Code/.test(text)) {
      const blocks = parseConfig(text).filter((b) => b.header === 'pon-onu-mng gpon-onu_1/' + k)
      const lines = blocks.flatMap((b) => b.lines)
      if (lines.length) out.set(k, lines)
    }
    i += 1
    if (onProgress && i % 20 === 0) await onProgress(i)
  }
  return out
}

async function storeBackup(companyId: number, oltId: number, config: string, reason: string, by: string | null) {
  const { data, error } = await tenantClient()
    .from('olt_backups')
    .insert({ company_id: companyId, olt_id: oltId, config, reason, taken_by: by, bytes: config.length })
    .select('id')
    .single()
  if (error) throw new Error('Could not save the backup: ' + error.message)
  // Keep the newest 30 daily backups per OLT; job and manual ones stay.
  const { data: old } = await tenantClient()
    .from('olt_backups')
    .select('id')
    .eq('olt_id', oltId)
    .eq('reason', 'daily')
    .order('taken_at', { ascending: false })
    .range(30, 200)
  const ids = ((old ?? []) as { id: number }[]).map((r) => r.id)
  if (ids.length) await tenantClient().from('olt_backups').delete().in('id', ids)
  return Number((data as { id: number }).id)
}

export async function backupOlt(companyId: number, oltId: number, reason: string, by: string | null): Promise<number> {
  const r = await reach(companyId, oltId)
  if ('error' in r) throw new Error(r.error)
  if (r.target.host === DEMO_OLT_HOST) return storeBackup(companyId, oltId, demoOltConfig(), reason, by)
  const config = await withSession(r, readConfig)
  if (!/interface |add-card|config-version/.test(config)) throw new Error('The OLT did not print its configuration.')
  return storeBackup(companyId, oltId, config, reason, by)
}

/** Heads the per-ONU settings ISPMan adds to a backup taken before a card job. */
const ONU_MARK = '! ISPMan: ONU settings read one by one'

function withOnuSettings(config: string, settings: Map<string, string[]>, why: string): string {
  const extra = [...settings.entries()]
    .map(([k, lines]) => 'pon-onu-mng gpon-onu_1/' + k + '\n' + lines.map((l) => '  ' + l).join('\n') + '\n!')
    .join('\n')
  return config + '\n\n' + ONU_MARK + ' ' + why + '\n' + extra + '\n'
}

/**
 * The per-ONU settings saved by the latest "Prepare card replacement" (or an
 * earlier card setup) for this slot, within 60 days. Used when the OLT can no
 * longer show an ONU's settings once its card has been pulled.
 */
async function preparedSettings(oltId: number, slot: number): Promise<Map<string, string[]>> {
  const { data } = await tenantClient()
    .from('olt_backups')
    .select('config')
    .eq('olt_id', oltId)
    .in('reason', ['before card replacement (slot ' + slot + ')', 'before card setup (slot ' + slot + ')'])
    .gte('taken_at', new Date(Date.now() - 60 * 86_400_000).toISOString())
    .order('taken_at', { ascending: false })
    .limit(1)
  const config = ((data ?? []) as { config: string }[])[0]?.config ?? ''
  const at = config.indexOf(ONU_MARK)
  const out = new Map<string, string[]>()
  if (at < 0) return out
  for (const b of parseConfig(config.slice(at))) {
    const m = /^pon-onu-mng gpon-onu_1\/(\d+\/\d+:\d+)$/.exec(b.header)
    if (m && b.lines.length && Number(m[1].split('/')[0]) === slot) out.set(m[1], b.lines)
  }
  return out
}

/* ------------------------------------------------------------------ jobs -- */

const running = new Set<number>()
/** OLTs whose daily backup failed lately, so a dead one is not retried every tick. */
const backupTried = new Map<number, number>()

async function update(jobId: number, patch: Record<string, unknown>) {
  await tenantClient().from('olt_jobs').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', jobId)
}

/**
 * Runs commands inside configure terminal, one at a time, recording progress.
 * A refused command is noted and skipped: on a 300-ONU restore one ONU that
 * rejects an extra (an ONU that does not support web access control, say)
 * must not stop the other 299. Saves with `write` at the end.
 */
async function script(
  s: TelnetSession,
  commands: string[],
  onProgress: (done: number) => Promise<void>
): Promise<{ command: string; said: string }[]> {
  const refused: { command: string; said: string }[] = []
  await run(s, 'configure terminal')
  let i = 0
  for (const c of commands) {
    const out = await run(s, c, 120_000)
    if (/%Error|%Code/.test(out)) {
      refused.push({ command: c, said: (out.split('\n').map((l) => l.trim()).filter(Boolean).pop() ?? '').slice(0, 160) })
    }
    i += 1
    if (i % 25 === 0) await onProgress(i)
  }
  await run(s, 'end')
  s.send('write')
  await s.until(/\[OK\]|%Error|%Code/i, 'saving the configuration', 180_000)
  await onProgress(i)
  return refused
}

/** `del-card` asks "Confirm to delete card? [yes/no]". */
async function deleteCard(s: TelnetSession, slot: number) {
  await run(s, 'configure terminal')
  s.send('del-card rackno 1 shelfno 1 slotno ' + slot)
  const first = await s.until(/\[yes\/no\]:?\s*$|(?:^|[\r\n])[^\r\n (]{1,40}(?:\([^\r\n)]{1,60}\))?[>#] ?$/i, 'removing the old card', 60_000)
  if (/%Error|%Code/.test(first)) throw new CliError('The OLT would not remove the old card: ' + first.trim().split('\n').pop())
  if (/yes\/no/i.test(first)) {
    s.send('yes')
    const after = await s.until(PROMPT, 'removing the old card', 600_000)
    if (/%Error|%Code/.test(after)) throw new CliError('The OLT would not remove the old card: ' + after.trim().split('\n').pop())
  }
  await run(s, 'end')
}

async function onlineOn(s: TelnetSession, ports: string[]): Promise<{ working: number; offline: number }> {
  let working = 0
  let offline = 0
  for (const p of ports) {
    const text = await run(s, 'show gpon onu state gpon-olt_1/' + p, 60_000)
    working += (text.match(/\sworking\s/g) ?? []).length
    offline += (text.match(/OffLine|DyingGasp|LOS/g) ?? []).length
  }
  return { working, offline }
}

/**
 * A card was swapped for another type (8-port for 16-port, say) and the OLT
 * reports TYPEMISMATCH, or a slot with saved settings needs setting up again.
 */
async function cardReplace(jobId: number, companyId: number, oltId: number, slot: number, by: string | null) {
  const r = await reach(companyId, oltId)
  if ('error' in r) throw new Error(r.error)
  await withSession(r, async (s) => {
    await update(jobId, { step: 'Checking the card' })
    const before = parseCards(await run(s, 'show card'))
    const card = before.find((c) => c.slot === slot)
    if (!card || !card.actual) throw new Error('No card is running in slot ' + slot + '.')
    const want = cardTypeFor(card.actual)
    if (card.configured === want && card.status === 'INSERVICE') throw new Error('Slot ' + slot + ' is already set up for this card.')

    await update(jobId, { step: 'Backing up the OLT' })
    const config = await readConfig(s)
    const blocks = parseConfig(config)
    const onus = onusOn(blocks, slot)

    // Every ONU's own settings, asked one by one (see readOnuSettings), kept
    // with the backup so nothing depends on the printout having them.
    await update(jobId, { step: 'Reading the settings of ' + onus.size + ' ONUs', done: 0, total: onus.size })
    const settings = await readOnuSettings(s, [...onus.keys()], (done) => update(jobId, { done }))
    // Anything the OLT can no longer show, from a "Prepare card replacement".
    let fromPrepared = 0
    if (settings.size < onus.size) {
      for (const [k, lines] of await preparedSettings(oltId, slot)) {
        if (onus.has(k) && !settings.has(k)) {
          settings.set(k, lines)
          fromPrepared += 1
        }
      }
    }
    const backupId = await storeBackup(
      companyId, oltId, withOnuSettings(config, settings, 'before the card setup'),
      'before card setup (slot ' + slot + ')', by
    )
    const restore = [
      ...slotRestore(blocks.filter((b) => !b.header.startsWith('pon-onu-mng ')), slot),
      ...[...settings.entries()].flatMap(([k, lines]) => ['pon-onu-mng gpon-onu_1/' + k, ...lines, 'exit']),
    ]
    await update(jobId, { backup_id: backupId, done: 0, total: restore.length, step: 'Removing the old card setting' })

    await deleteCard(s, slot)

    // With plug-and-play on, the OLT adds the new card by itself the moment
    // the old setting is gone. Otherwise add it.
    await update(jobId, { step: 'Adding the new card' })
    let now = parseCards(await run(s, 'show card')).find((c) => c.slot === slot)
    if (!now || now.configured !== want) {
      await run(s, 'configure terminal')
      const out = await run(s, 'add-card rackno 1 shelfno 1 slotno ' + slot + ' ' + want, 60_000)
      await run(s, 'end')
      if (/%Error|%Code/.test(out) && !/configed/i.test(out)) throw new Error('The OLT would not add the new card: ' + out.trim())
    }
    for (let i = 0; i < 24; i += 1) {
      now = parseCards(await run(s, 'show card')).find((c) => c.slot === slot)
      if (now?.status === 'INSERVICE') break
      await new Promise((res) => setTimeout(res, 5000))
    }
    if (now?.status !== 'INSERVICE') throw new Error('The new card did not start (' + (now?.status ?? 'not found') + '). Nothing was put back yet; the backup is saved.')

    await update(jobId, { step: 'Putting back ' + onus.size + ' ONUs and their settings' })
    const refused = await script(s, restore, (done) => update(jobId, { done }))

    // A bigger card's extra ports have no saved setting and start switched off,
    // so an SFP put in them shows no light (Ezmze, 22 Dec 2026: ports 9-16 of
    // a new 16-port card). Switch on every port the old setting did not cover.
    const covered = new Set(
      restore.map((l) => /^interface gpon-olt_1\/\d+\/(\d+)/.exec(l)?.[1]).filter(Boolean) as string[]
    )
    const extra: string[] = []
    for (let p = 1; p <= (now?.ports ?? 0); p += 1) {
      if (!covered.has(String(p))) extra.push('interface gpon-olt_1/' + slot + '/' + p, 'no shutdown', 'exit')
    }
    if (extra.length) {
      await update(jobId, { step: 'Switching on the new ports' })
      refused.push(...(await script(s, extra, async () => {})))
    }

    // ONUs that came back with no ONU-side settings get the OLT's common set.
    await update(jobId, { step: 'Checking every ONU has its settings', done: 0, total: onus.size })
    const now2 = await readOnuSettings(s, [...onus.keys()], (done) => update(jobId, { done }))
    const missing = [...onus.keys()].filter((k) => !now2.has(k))
    const tpl = onuTemplate(blocks)
    let repaired = 0
    if (missing.length && tpl && tpl.share >= 0.8) {
      await update(jobId, { step: 'Putting back settings for ' + missing.length + ' ONUs', done: 0, total: missing.length * (tpl.lines.length + 2) })
      const cmds = missing.flatMap((k) => ['pon-onu-mng gpon-onu_1/' + k, ...tpl.lines, 'exit'])
      const more = await script(s, cmds, (done) => update(jobId, { done }))
      refused.push(...more)
      repaired = missing.length
    }

    await update(jobId, { step: 'Checking ONUs are back' })
    await new Promise((res) => setTimeout(res, 30_000))
    const ports = [...new Set([...onus.keys()].map((k) => k.split(':')[0]))]
    const state = await onlineOn(s, ports)
    // How many were online when the swap was prepared, if it was.
    const { data: prep } = await tenantClient()
      .from('olt_jobs')
      .select('result')
      .eq('olt_id', oltId)
      .eq('kind', 'card-prepare')
      .eq('status', 'done')
      .gte('started_at', new Date(Date.now() - 14 * 86_400_000).toISOString())
      .order('started_at', { ascending: false })
      .limit(1)
    const pr = ((prep ?? []) as { result: { slot?: number; online?: number } | null }[])[0]?.result
    const result = {
      onlineBefore: pr && pr.slot === slot && typeof pr.online === 'number' ? pr.online : null,
      fromPrepared,
      slot,
      card: want,
      ports: now?.ports ?? null,
      onus: onus.size,
      online: state.working,
      offline: state.offline,
      repaired,
      skipped: refused.length,
      skippedSample: refused.slice(0, 20),
    }
    await update(jobId, { status: 'done', step: 'Finished', result, finished_at: new Date().toISOString() })
  })
}

/**
 * Before a planned card swap: back up the OLT with every ONU's own settings on
 * that card, and count who is online, so the setup afterwards can put back
 * ONUs the OLT can no longer show and say how many came back. Changes nothing.
 */
async function cardPrepare(jobId: number, companyId: number, oltId: number, slot: number, by: string | null) {
  const r = await reach(companyId, oltId)
  if ('error' in r) throw new Error(r.error)
  await withSession(r, async (s) => {
    await update(jobId, { step: 'Checking the card' })
    const card = parseCards(await run(s, 'show card')).find((c) => c.slot === slot)
    if (!card) throw new Error('There is no card in slot ' + slot + '.')
    await update(jobId, { step: 'Backing up the OLT' })
    const config = await readConfig(s)
    const onus = onusOn(parseConfig(config), slot)
    await update(jobId, { step: 'Reading the settings of ' + onus.size + ' ONUs', done: 0, total: onus.size })
    const settings = await readOnuSettings(s, [...onus.keys()], (done) => update(jobId, { done }))
    const backupId = await storeBackup(
      companyId, oltId, withOnuSettings(config, settings, 'to prepare a card replacement'),
      'before card replacement (slot ' + slot + ')', by
    )
    await update(jobId, { backup_id: backupId, step: 'Counting who is online' })
    const ports = [...new Set([...onus.keys()].map((k) => k.split(':')[0]))]
    const state = await onlineOn(s, ports)
    const result = { slot, card: card.configured, ports: card.ports ?? null, onus: onus.size, saved: settings.size, online: state.working }
    await update(jobId, { status: 'done', step: 'Finished', result, finished_at: new Date().toISOString() })
  })
}

/** ONUs on a port, a card or the whole OLT that have no ONU-side settings get the OLT's common set. */
async function repairSettings(jobId: number, companyId: number, oltId: number, slot: number | null, port: number | null, by: string | null) {
  const r = await reach(companyId, oltId)
  if ('error' in r) throw new Error(r.error)
  await withSession(r, async (s) => {
    await update(jobId, { step: 'Backing up the OLT' })
    const config = await readConfig(s)
    const backupId = await storeBackup(companyId, oltId, config, 'before settings repair', by)
    const blocks = parseConfig(config)
    const tpl = onuTemplate(blocks)
    if (!tpl || tpl.share < 0.8) {
      throw new Error('The ONUs on this OLT do not share one set of settings, so ISPMan will not guess. Nothing was changed.')
    }
    const scope = [...onusOn(blocks, slot ?? undefined).keys()].filter((k) => port == null || k.split(':')[0] === slot + '/' + port)
    await update(jobId, { step: 'Checking ' + scope.length + ' ONUs for their settings', done: 0, total: scope.length })
    const have = await readOnuSettings(s, scope, (done) => update(jobId, { done }))
    const missing = scope.filter((k) => !have.has(k))
    if (missing.length === 0) {
      await update(jobId, { status: 'done', step: 'Finished', backup_id: backupId, result: { repaired: 0, skipped: 0 }, finished_at: new Date().toISOString() })
      return
    }
    const cmds = missing.flatMap((k) => ['pon-onu-mng gpon-onu_1/' + k, ...tpl.lines, 'exit'])
    await update(jobId, { backup_id: backupId, total: cmds.length, step: 'Putting back settings for ' + missing.length + ' ONUs' })
    const refused = await script(s, cmds, (done) => update(jobId, { done }))
    const result = { repaired: missing.length, skipped: refused.length, skippedSample: refused.slice(0, 20), onus: missing }
    await update(jobId, { status: 'done', step: 'Finished', result, finished_at: new Date().toISOString() })
  })
}

/** Starts a job and returns its id at once; the work carries on on the server. */
export async function startJob(
  companyId: number,
  oltId: number,
  kind: JobKind,
  params: { slot?: number; port?: number },
  by: string | null
): Promise<{ ok: true; id: number } | { ok: false; error: string }> {
  const { data: busy } = await tenantClient()
    .from('olt_jobs')
    .select('id, updated_at')
    .eq('olt_id', oltId)
    .eq('status', 'running')
    .limit(1)
  const stale = (busy ?? []).length && Date.now() - new Date((busy as { updated_at: string }[])[0].updated_at).getTime() > 15 * 60_000
  if (running.has(oltId) || ((busy ?? []).length && !stale)) return { ok: false, error: 'ISPMan is already working on this OLT.' }

  const { data, error } = await tenantClient()
    .from('olt_jobs')
    .insert({ company_id: companyId, olt_id: oltId, kind, params, started_by: by, step: 'Starting' })
    .select('id')
    .single()
  if (error || !data) return { ok: false, error: 'Could not start: ' + (error?.message ?? 'unknown') }
  const id = Number((data as { id: number }).id)

  running.add(oltId)
  const demo = await reach(companyId, oltId)
  const work =
    !('error' in demo) && demo.target.host === DEMO_OLT_HOST
      ? runDemoJob(kind, params, (patch) => update(id, patch), (config, reason) => storeBackup(companyId, oltId, config, reason, by))
      : kind === 'card-replace'
      ? cardReplace(id, companyId, oltId, Number(params.slot), by)
      : kind === 'card-prepare'
        ? cardPrepare(id, companyId, oltId, Number(params.slot), by)
        : repairSettings(id, companyId, oltId, params.slot ?? null, params.port ?? null, by)
  work
    .catch(async (err) => {
      await update(id, { status: 'failed', error: (err as Error).message, finished_at: new Date().toISOString() })
    })
    .finally(() => running.delete(oltId))
  return { ok: true, id }
}

/**
 * One backup per ZTE OLT per day, taken by the ticker. Takes at most one OLT
 * per call, the one whose last backup is oldest, so a tick stays short.
 */
export async function dailyOltBackups(): Promise<void> {
  const { data: companies } = await tenantClient().from('companies').select('id').eq('is_demo', false)
  const since = Date.now() - 22 * 3600_000
  for (const c of (companies ?? []) as { id: number }[]) {
    for (const o of (await listOlts(c.id)) ?? []) {
      if (o.brand !== 'zte' || running.has(o.id)) continue
      if (Date.now() - (backupTried.get(o.id) ?? 0) < 3 * 3600_000) continue
      const { data: last } = await tenantClient()
        .from('olt_backups')
        .select('taken_at')
        .eq('olt_id', o.id)
        .order('taken_at', { ascending: false })
        .limit(1)
      const at = (last as { taken_at: string }[] | null)?.[0]?.taken_at
      if (at && new Date(at).getTime() > since) continue
      backupTried.set(o.id, Date.now())
      try {
        await backupOlt(c.id, o.id, 'daily', null)
      } catch (err) {
        console.error('[olt-backup] %s failed: %s', o.name, (err as Error).message)
      }
      return
    }
  }
}
