import 'server-only'

import { routerLoginFor, type PollTarget } from '@/lib/data/router-logins'
import { routersWithLogin } from '@/lib/data/router-usage'
import { listRouterTunnels } from '@/lib/data/tunnels'
import { lookupModel } from '@/lib/equipment/catalogue'
import { autoDiscover } from '@/lib/network/discover'
import { macSubject, observe } from '@/lib/network/evidence'
import { readNeighbours, readSelf, withRouter } from '@/lib/routeros/api'
import { createAdminClient } from '@/lib/supabase/admin'

/**
 * A DISCOVERY SCAN (network upgrade phase 2; spec in docs/network-upgrade.md).
 *
 * A person presses "Discover devices"; one row in discovery_jobs is made and
 * the scan runs on the server, stage by stage, writing its progress to that
 * row. Closing the page changes nothing. A scan that is stopped or that some
 * routers do not answer keeps everything it learned.
 *
 * IT USES THE SAME ENGINE AS THE HALF-HOURLY PASS (autoDiscover): the wiring
 * of every port, the devices each router knows, customers' radios tied to
 * customers. On top of that it identifies models from the catalogue, looks
 * for routers that are not connected to ISPMan yet, and brings the "Needs your
 * help" list up to date. It never changes equipment.
 */

export type StageKey = 'routers' | 'equipment' | 'identify' | 'connections' | 'access'
export type StageState = 'waiting' | 'running' | 'done'
export type JobStatus = 'queued' | 'running' | 'completed' | 'partial' | 'failed' | 'cancelled'

export const STAGES: { key: StageKey; label: string }[] = [
  { key: 'routers', label: 'Reading your routers' },
  { key: 'equipment', label: 'Finding equipment' },
  { key: 'identify', label: 'Identifying equipment models' },
  { key: 'connections', label: 'Mapping connections' },
  { key: 'access', label: 'Checking management access' },
]

export type JobCounts = {
  routers?: number
  found?: number
  added?: number
  known?: number
  identified?: number
  connections?: number
  review?: number
  help?: number
}

export type DiscoveryJob = {
  id: number
  status: JobStatus
  scope: 'all' | 'router'
  routerId: number | null
  stages: Partial<Record<StageKey, StageState>>
  counts: JobCounts
  failed: { router: string; error: string }[]
  createdAt: string
  startedAt: string | null
  finishedAt: string | null
  error: string | null
}

type JobRow = {
  id: number
  status: JobStatus
  scope: 'all' | 'router'
  router_id: number | null
  stages: DiscoveryJob['stages']
  counts: JobCounts
  failed: DiscoveryJob['failed']
  created_at: string
  started_at: string | null
  finished_at: string | null
  error: string | null
  cancel_requested?: boolean
}

const toJob = (r: JobRow): DiscoveryJob => ({
  id: r.id,
  status: r.status,
  scope: r.scope,
  routerId: r.router_id,
  stages: r.stages ?? {},
  counts: r.counts ?? {},
  failed: r.failed ?? [],
  createdAt: r.created_at,
  startedAt: r.started_at,
  finishedAt: r.finished_at,
  error: r.error,
})

const COLS = 'id, status, scope, router_id, stages, counts, failed, created_at, started_at, finished_at, error, cancel_requested'
const db = () => createAdminClient()

export async function getJob(companyId: number, id: number): Promise<DiscoveryJob | null> {
  const { data } = await db().from('discovery_jobs').select(COLS).eq('company_id', companyId).eq('id', id).maybeSingle()
  return data ? toJob(data as JobRow) : null
}

export async function latestJobs(companyId: number, limit = 20): Promise<DiscoveryJob[]> {
  const { data, error } = await db()
    .from('discovery_jobs')
    .select(COLS)
    .eq('company_id', companyId)
    .order('created_at', { ascending: false })
    .limit(limit)
  return error ? [] : ((data ?? []) as JobRow[]).map(toJob)
}

/** The routers a scan can read: connected, with their setup command run. */
export async function scanTargets(companyId: number, routerId?: number | null): Promise<PollTarget[]> {
  const [tunnels, logins] = await Promise.all([listRouterTunnels(companyId), routersWithLogin(companyId)])
  const out: PollTarget[] = []
  for (const t of tunnels) {
    if (t.revokedAt || !logins.has(t.id)) continue
    if (routerId && t.id !== routerId) continue
    const r = await routerLoginFor(companyId, t.id)
    if (r) out.push(r)
  }
  return out
}

/** Makes the row; refuses while another scan of the same company is under way. */
export async function createJob(
  companyId: number,
  scope: 'all' | 'router',
  routerId: number | null,
  userId: number | null
): Promise<{ ok: true; id: number } | { ok: false; error: string }> {
  const busy = await db()
    .from('discovery_jobs')
    .select('id')
    .eq('company_id', companyId)
    .in('status', ['queued', 'running'])
    .gt('created_at', new Date(Date.now() - 30 * 60_000).toISOString())
    .limit(1)
  if (busy.data?.length) return { ok: true, id: (busy.data[0] as { id: number }).id }
  const stages = Object.fromEntries(STAGES.map((s) => [s.key, 'waiting']))
  const { data, error } = await db()
    .from('discovery_jobs')
    .insert({ company_id: companyId, scope, router_id: routerId, status: 'queued', stages, requested_by: userId })
    .select('id')
    .single()
  if (error) return { ok: false, error: 'Could not start discovery: ' + error.message }
  return { ok: true, id: (data as { id: number }).id }
}

export async function requestCancel(companyId: number, id: number): Promise<void> {
  await db().from('discovery_jobs').update({ cancel_requested: true }).eq('company_id', companyId).eq('id', id)
}

/** Scans the server lost (it restarted mid-scan) end as "could not finish". */
export async function failStaleJobs(): Promise<void> {
  await db()
    .from('discovery_jobs')
    .update({ status: 'failed', error: 'The scan was interrupted.', finished_at: new Date().toISOString() })
    .in('status', ['queued', 'running'])
    .lt('created_at', new Date(Date.now() - 30 * 60_000).toISOString())
}

/* ------------------------------ The run ------------------------------ */

class Cancelled extends Error {}

export async function runJob(companyId: number, id: number): Promise<void> {
  const stages: DiscoveryJob['stages'] = Object.fromEntries(STAGES.map((s) => [s.key, 'waiting']))
  const counts: JobCounts = {}
  const failed: DiscoveryJob['failed'] = []

  const save = async (patch: Record<string, unknown> = {}) => {
    await db().from('discovery_jobs').update({ stages, counts, failed, ...patch }).eq('id', id)
  }
  const checkCancel = async () => {
    const { data } = await db().from('discovery_jobs').select('cancel_requested').eq('id', id).maybeSingle()
    if ((data as { cancel_requested?: boolean } | null)?.cancel_requested) throw new Cancelled()
  }
  const stage = async (key: StageKey, work: () => Promise<void>) => {
    await checkCancel()
    stages[key] = 'running'
    await save()
    await work()
    stages[key] = 'done'
    await save()
  }

  const { data: row } = await db().from('discovery_jobs').select('scope, router_id').eq('id', id).maybeSingle()
  const job = row as { scope: 'all' | 'router'; router_id: number | null } | null
  if (!job) return
  await save({ status: 'running', started_at: new Date().toISOString() })

  // The demo company has made-up equipment and no real routers to read: its
  // scan walks the same stages over what is on record, so a visitor sees what
  // a scan looks like without anything being contacted.
  const { data: co } = await db().from('companies').select('is_demo').eq('id', companyId).maybeSingle()
  if ((co as { is_demo?: boolean } | null)?.is_demo) return runDemoJob(companyId, id, stages, counts, save, checkCancel)

  try {
    let targets: PollTarget[] = []
    const downstream: { mac: string; identity: string; board: string | null; address: string | null; via: PollTarget; port: string }[] = []

    await stage('routers', async () => {
      targets = await scanTargets(companyId, job.scope === 'router' ? job.router_id : null)
      counts.routers = targets.length
      if (targets.length === 0) throw new Error('None of your routers has had its setup command yet.')
      // MikroTiks that announce themselves but are not connected to ISPMan.
      // A connected router is known by its name in ISPMan, and also by what it
      // calls itself and its own MACs and addresses: "Wcnet Ccr1036" in ISPMan
      // announces itself as "ccr1036".
      const connected = new Set((await listRouterTunnels(companyId)).filter((t) => !t.revokedAt).map((t) => t.name.trim().toLowerCase()))
      const selfMacs = new Set<string>()
      const selfIps = new Set<string>()
      for (const r of await scanTargets(companyId)) {
        try {
          const me = await withRouter({ host: r.tunnelIp, port: r.login.port, user: r.login.user, password: r.login.password }, (s) => readSelf(s))
          if (me.identity) connected.add(me.identity.trim().toLowerCase())
          me.macs.forEach((m) => selfMacs.add(m))
          me.addresses.forEach((a) => selfIps.add(a))
          await markSameRouter(companyId, r.tunnelId, me)
        } catch {
          // Unreadable: it is reported below when its own turn comes.
        }
      }
      for (const r of targets) {
        try {
          const ns = await withRouter(
            { host: r.tunnelIp, port: r.login.port, user: r.login.user, password: r.login.password },
            (s) => readNeighbours(s)
          )
          for (const n of ns) {
            const mikrotik = /mikrotik|routeros/i.test(n.platform ?? '')
            if (!mikrotik || !n.mac || !n.identity) continue
            if (connected.has(n.identity.trim().toLowerCase())) continue
            if (selfMacs.has(n.mac.toUpperCase()) || (n.address && selfIps.has(n.address))) continue
            downstream.push({ mac: n.mac, identity: n.identity, board: n.board, address: n.address, via: r, port: (n.heardOn ?? '').split(',')[0].trim() })
          }
        } catch (err) {
          failed.push({ router: r.name, error: err instanceof Error ? err.message : String(err) })
        }
      }
    })

    await stage('equipment', async () => {
      const res = await autoDiscover(targets)
      counts.added = res.added
      const { count: total } = await db().from('network_devices').select('id', { count: 'exact', head: true }).eq('company_id', companyId)
      counts.found = (total ?? 0) + targets.length
      counts.known = Math.max(0, (counts.found ?? 0) - res.added)
    })

    await stage('identify', async () => {
      // Models the routers reported, matched to the catalogue. Only fills
      // what is empty; a model a person chose is never replaced.
      const { data } = await db()
        .from('network_devices')
        .select('id, kind, model, model_key')
        .eq('company_id', companyId)
        .is('model_key', null)
        .not('model', 'is', null)
        .limit(5000)
      let n = 0
      for (const d of (data ?? []) as unknown as { id: number; kind: string; model: string }[]) {
        const hit = lookupModel(d.model)
        if (!hit) continue
        await db().from('network_devices').update({ model_key: hit.key, identified_by: 'neighbour' }).eq('id', d.id)
        n += 1
      }
      const { count } = await db().from('network_devices').select('id', { count: 'exact', head: true }).eq('company_id', companyId).not('model_key', 'is', null)
      counts.identified = count ?? n
    })

    await stage('connections', async () => {
      // The wiring was read in the equipment stage (autoDiscover reads every
      // port first); here the result is counted.
      const { data } = await db().from('device_links').select('confidence, conflict').eq('company_id', companyId).limit(10000)
      const links = (data ?? []) as { confidence: string; conflict: boolean }[]
      counts.connections = links.length
      counts.review = links.filter((l) => l.conflict).length
      await observe(
        companyId,
        downstream.map((d) => ({
          subject: macSubject(d.mac), source: 'neighbour' as const, seenById: d.via.tunnelId, place: d.port,
          data: { identity: d.identity, board: d.board, address: d.address },
        }))
      )
    })

    await stage('access', async () => {
      counts.help = await syncHelpItems(companyId, downstream)
    })

    await checkCancel()
    await save({ status: failed.length ? 'partial' : 'completed', finished_at: new Date().toISOString() })
  } catch (err) {
    for (const k of Object.keys(stages) as StageKey[]) if (stages[k] === 'running') stages[k] = 'waiting'
    if (err instanceof Cancelled) {
      await save({ status: 'cancelled', finished_at: new Date().toISOString() })
    } else {
      await save({ status: 'failed', error: err instanceof Error ? err.message : String(err), finished_at: new Date().toISOString() })
    }
  }
}

async function runDemoJob(
  companyId: number,
  id: number,
  stages: DiscoveryJob['stages'],
  counts: JobCounts,
  save: (patch?: Record<string, unknown>) => Promise<void>,
  checkCancel: () => Promise<void>
): Promise<void> {
  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))
  try {
    const [{ count: routers }, { count: devices }, { count: identified }, { data: links }] = await Promise.all([
      db().from('router_tunnels').select('id', { count: 'exact', head: true }).eq('company_id', companyId).is('revoked_at', null),
      db().from('network_devices').select('id', { count: 'exact', head: true }).eq('company_id', companyId),
      db().from('network_devices').select('id', { count: 'exact', head: true }).eq('company_id', companyId).not('model', 'is', null),
      db().from('device_links').select('conflict').eq('company_id', companyId).limit(5000),
    ])
    const steps: [StageKey, () => void][] = [
      ['routers', () => { counts.routers = routers ?? 0 }],
      ['equipment', () => { counts.found = (devices ?? 0) + (routers ?? 0); counts.known = counts.found; counts.added = 0 }],
      ['identify', () => { counts.identified = identified ?? 0 }],
      ['connections', () => { counts.connections = (links ?? []).length; counts.review = ((links ?? []) as { conflict: boolean }[]).filter((l) => l.conflict).length }],
      ['access', () => {}],
    ]
    for (const [key, fill] of steps) {
      await checkCancel()
      stages[key] = 'running'
      await save()
      await pause(2500)
      fill()
      if (key === 'access') counts.help = await syncHelpItems(companyId)
      stages[key] = 'done'
      await save()
    }
    await save({ status: 'completed', finished_at: new Date().toISOString() })
  } catch (err) {
    for (const k of Object.keys(stages) as StageKey[]) if (stages[k] === 'running') stages[k] = 'waiting'
    await save({ status: err instanceof Cancelled ? 'cancelled' : 'failed', finished_at: new Date().toISOString() })
  }
}

/* --------------------------- Needs your help --------------------------- */

export type HelpProblem =
  | 'connect_router'
  | 'add_login'
  | 'unreachable'
  | 'identify'
  | 'duplicate'
  | 'confirm_connection'
  | 'review_connection'
  | 'assign_site'

type HelpDraft = { problem: HelpProblem; subject: string; title: string; detail: string; data?: Record<string, unknown> }

/**
 * Brings the list up to date: one item per thing per problem. Items found
 * again keep their "later" choice; items whose problem is gone close by
 * themselves. Returns how many are open or set aside.
 */
export async function syncHelpItems(
  companyId: number,
  downstream: { mac: string; identity: string; board: string | null; address: string | null; via: PollTarget; port: string }[] = []
): Promise<number> {
  const drafts: HelpDraft[] = []
  const now = new Date().toISOString()

  for (const d of downstream) {
    drafts.push({
      problem: 'connect_router',
      subject: macSubject(d.mac),
      title: 'Connect ' + d.identity,
      detail: [d.board ?? 'MikroTik', d.address].filter(Boolean).join(' · ') + ' — found behind ' + d.via.name + ' ' + d.port,
      data: { identity: d.identity, board: d.board, address: d.address, viaRouterId: d.via.tunnelId, port: d.port },
    })
  }

  const [{ data: devices }, { data: links }] = await Promise.all([
    db()
      .from('network_devices')
      .select('id, name, kind, brand, model, ip, mac, site_id, status, customer_id, radio_login_id, found_via')
      .eq('company_id', companyId)
      .is('same_as_router', null)
      .limit(5000),
    db().from('device_links').select('id, up_type, up_id, up_port, down_type, down_id, confidence, conflict, conflict_note, evidence').eq('company_id', companyId).limit(10000),
  ])
  type Dev = { id: number; name: string; kind: string; brand: string | null; model: string | null; ip: string | null; mac: string | null; site_id: number | null; status: string | null; customer_id?: number | null; found_via?: number | null }
  const devs = ((devices ?? []) as Dev[]).filter((d) => d.kind !== 'cpe' && !d.customer_id)
  const names = new Map(devs.map((d) => [d.id, d.name]))

  for (const d of devs) {
    const label = d.name || d.ip || d.mac || 'Device'
    if (d.kind === 'other' || !d.model) {
      drafts.push({
        problem: 'identify',
        subject: 'device:' + d.id,
        title: 'Identify ' + (d.kind === 'other' && !d.model ? 'unknown equipment' : label),
        detail: [d.brand ?? 'Maker not known', d.ip].filter(Boolean).join(' · '),
        data: { name: d.name, kind: d.kind, brand: d.brand, model: d.model, ip: d.ip, mac: d.mac },
      })
    }
    if (d.site_id == null) {
      drafts.push({
        problem: 'assign_site', subject: 'device:' + d.id, title: 'Choose a site for ' + label,
        detail: [d.model ?? d.kind, d.ip].filter(Boolean).join(' · '),
        data: { name: d.name, kind: d.kind, brand: d.brand, model: d.model, ip: d.ip },
      })
    }
    if (d.status === 'down') {
      drafts.push({ problem: 'unreachable', subject: 'device:' + d.id, title: label + ' is not answering', detail: [d.model ?? d.kind, d.ip].filter(Boolean).join(' · ') })
    }
  }

  // The same address twice behind the same router, under two names. Two
  // routers can each have a 192.168.1.1 behind them: those are two devices.
  const byIp = new Map<string, Dev[]>()
  for (const d of devs) {
    if (!d.ip) continue
    const k = (d.found_via ?? 0) + '|' + d.ip
    byIp.set(k, [...(byIp.get(k) ?? []), d])
  }
  for (const [k, list] of byIp) {
    const ip = k.split('|')[1]
    if (list.length < 2) continue
    const ids = list.map((d) => d.id).sort((a, b) => a - b)
    drafts.push({
      problem: 'duplicate',
      subject: 'device:' + ids.join('+'),
      title: 'Possible duplicate: ' + list.map((d) => d.name).join(' and '),
      detail: 'Both use ' + ip,
      data: { ids },
    })
  }

  type L = { id: number; up_type: string; up_id: number; up_port: string | null; down_type: string; down_id: number; confidence: string; conflict: boolean; conflict_note: string | null; evidence?: { detail?: string }[] | null }
  // Equipment only known to be "somewhere behind this port": one task per
  // port, not one per piece (the map shows them as one card).
  const behind = new Map<string, L[]>()
  for (const l of (links ?? []) as L[]) {
    if (l.conflict || l.confidence !== 'inferred' || l.down_type !== 'device') continue
    if (!(l.evidence ?? []).some((e) => / seen behind /.test(e.detail ?? ''))) continue
    const k = l.up_type + '-' + l.up_id + ':' + (l.up_port ?? '')
    behind.set(k, [...(behind.get(k) ?? []), l])
  }
  const grouped = new Set<number>()
  for (const [k, list] of behind) {
    if (list.length < 3) continue
    list.forEach((l) => grouped.add(l.id))
    const port = list[0].up_port
    drafts.push({
      problem: 'confirm_connection', subject: 'port:' + k,
      title: 'Place ' + list.length + ' pieces of equipment seen behind ' + (port ?? 'one connection'),
      detail: 'ISPMan sees them out that way but not what each one plugs into.',
      data: { ids: list.map((l) => l.down_id) },
    })
  }
  for (const l of (links ?? []) as L[]) {
    if (grouped.has(l.id)) continue
    const down = l.down_type === 'device' ? names.get(l.down_id) ?? 'Equipment' : l.down_type === 'olt' ? 'OLT' : 'Router'
    if (l.conflict) {
      drafts.push({ problem: 'review_connection', subject: 'link:' + l.id, title: 'Has ' + down + ' moved?', detail: l.conflict_note ?? 'New information differs from this connection.' })
    } else if (l.confidence === 'inferred') {
      drafts.push({ problem: 'confirm_connection', subject: 'link:' + l.id, title: 'Confirm where ' + down + ' connects', detail: (l.up_port ? 'Seen through port ' + l.up_port : 'Seen through a router port') })
    }
  }

  // Upsert what is current; close what is not.
  const { data: had } = await db().from('network_help_items').select('id, problem, subject, status').eq('company_id', companyId).neq('status', 'resolved')
  const key = (p: string, s: string) => p + '|' + s
  const current = new Set(drafts.map((d) => key(d.problem, d.subject)))
  for (let i = 0; i < drafts.length; i += 300) {
    const chunk = drafts.slice(i, i + 300)
    // A row closed before and now back opens again; a "later" row stays later.
    const rows = chunk.map((d) => ({ company_id: companyId, problem: d.problem, subject: d.subject, title: d.title, detail: d.detail, data: d.data ?? {}, last_seen: now }))
    await db().from('network_help_items').upsert(rows, { onConflict: 'company_id,problem,subject' })
  }
  await db()
    .from('network_help_items')
    .update({ status: 'open', resolved_at: null })
    .eq('company_id', companyId)
    .eq('status', 'resolved')
    .gte('last_seen', now)
  const gone = ((had ?? []) as { id: number; problem: string; subject: string }[]).filter((h) => !current.has(key(h.problem, h.subject))).map((h) => h.id)
  for (let i = 0; i < gone.length; i += 300) {
    await db().from('network_help_items').update({ status: 'resolved', resolved_at: now }).in('id', gone.slice(i, i + 300))
  }
  return drafts.length
}

export type HelpItem = {
  id: number
  problem: HelpProblem
  subject: string
  title: string
  detail: string | null
  data: Record<string, unknown>
  status: 'open' | 'later' | 'resolved'
  firstSeen: string
  lastSeen: string
}

export async function listHelpItems(companyId: number, includeLater = true): Promise<HelpItem[]> {
  let q = db()
    .from('network_help_items')
    .select('id, problem, subject, title, detail, data, status, first_seen, last_seen')
    .eq('company_id', companyId)
    .neq('status', 'resolved')
    .order('first_seen', { ascending: true })
    .limit(1000)
  if (!includeLater) q = q.eq('status', 'open')
  const { data, error } = await q
  if (error) return []
  return ((data ?? []) as { id: number; problem: HelpProblem; subject: string; title: string; detail: string | null; data: Record<string, unknown>; status: HelpItem['status']; first_seen: string; last_seen: string }[]).map((r) => ({
    id: r.id, problem: r.problem, subject: r.subject, title: r.title, detail: r.detail, data: r.data ?? {}, status: r.status, firstSeen: r.first_seen, lastSeen: r.last_seen,
  }))
}

export async function setHelpLater(companyId: number, id: number, later: boolean): Promise<void> {
  await db()
    .from('network_help_items')
    .update({ status: later ? 'later' : 'open', later_at: later ? new Date().toISOString() : null })
    .eq('company_id', companyId)
    .eq('id', id)
}


/**
 * A connected router that other routers also see was added a second time as
 * ordinary equipment. Mark that record as the router (migration 0100) so it
 * is shown once, and keep what the router says about itself for its picture.
 * Only ISPMan's own records change; nothing is sent to the router.
 */
async function markSameRouter(companyId: number, tunnelId: number, me: { identity: string | null; board: string | null; macs: string[]; addresses: string[] }): Promise<void> {
  await db().from('router_tunnels').update({ board: me.board, identity: me.identity }).eq('company_id', companyId).eq('id', tunnelId)
  const ips = me.addresses.filter((a) => !a.startsWith('10.250.'))
  const ors = [
    ips.length ? 'ip.in.(' + ips.map((a) => '"' + a + '"').join(',') + ')' : null,
    me.macs.length ? 'mac.in.(' + me.macs.map((m) => '"' + m + '"').join(',') + ')' : null,
  ].filter(Boolean)
  if (!ors.length) return
  await db()
    .from('network_devices')
    .update({ same_as_router: tunnelId })
    .eq('company_id', companyId)
    .in('kind', ['router', 'switch', 'other'])
    .or(ors.join(','))
}
