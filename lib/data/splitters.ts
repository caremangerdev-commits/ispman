import 'server-only'

import { savedOnuReading } from '@/lib/data/olts'
import { tenantClient } from '@/lib/supabase/tenant'

/**
 * Fibre splitters under an OLT's PON ports (migration 0078). The OLT cannot
 * see a splitter, so these are what the company records, helped by two clues
 * the OLT does give: ONUs that keep dropping at the same moment, and ONUs at
 * the same fibre distance.
 */

export { RATIOS, SPLITTER_LOSS_DB, WEAK_BY_DB, type Ratio } from '@/lib/splitter-ratios'
import { RATIOS, WEAK_BY_DB, type Ratio } from '@/lib/splitter-ratios'

export type Splitter = {
  id: number
  port: string
  parentId: number | null
  parentOut: number | null
  name: string
  location: string | null
  ratio: Ratio
  notes: string | null
}

export type SplitterOnu = {
  serial: string
  onuRef: string | null
  port: string
  online: boolean
  rx: number | null
  distanceM: number | null
  splitterId: number | null
  splitterOut: number | null
  customer: { id: number; name: string } | null
  /** Set when this ONU's signal is well below the others on its splitter. */
  weakBy: number | null
}

export type SplitterSuggestion = {
  port: string
  serials: string[]
  /** Plain words: why these look like one splitter. */
  reason: string
}

export type SplitterView = {
  splitters: Splitter[]
  onus: SplitterOnu[]
  suggestions: SplitterSuggestion[]
  /** Splitter id → the outage open on it now, if any. */
  down: Record<number, { since: string; count: number }>
}

const n = (v: unknown) => {
  const x = typeof v === 'number' ? v : Number.parseFloat(String(v ?? ''))
  return Number.isFinite(x) ? x : null
}

function median(xs: number[]): number | null {
  if (!xs.length) return null
  const s = [...xs].sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

export async function listSplitters(companyId: number, oltId: number): Promise<Splitter[] | 'missing'> {
  const { data, error } = await tenantClient()
    .from('olt_splitters')
    .select('id, port, parent_id, parent_out, name, location, ratio, notes')
    .eq('company_id', companyId)
    .eq('olt_id', oltId)
    .order('id')
  if (error) return error.code === 'PGRST205' || error.code === '42P01' ? 'missing' : []
  return ((data ?? []) as {
    id: number; port: string; parent_id: number | null; parent_out: number | null; name: string
    location: string | null; ratio: number; notes: string | null
  }[]).map((r) => ({
    id: r.id, port: r.port, parentId: r.parent_id, parentOut: r.parent_out, name: r.name,
    location: r.location, ratio: r.ratio as Ratio, notes: r.notes,
  }))
}

/** Every splitter below `id` (children, their children…), and `id` itself. */
export function subtree(splitters: Splitter[], id: number): Set<number> {
  const out = new Set<number>([id])
  let grew = true
  while (grew) {
    grew = false
    for (const s of splitters) {
      if (s.parentId !== null && out.has(s.parentId) && !out.has(s.id)) {
        out.add(s.id)
        grew = true
      }
    }
  }
  return out
}

export async function splitterView(companyId: number, oltId: number): Promise<SplitterView | 'missing'> {
  const splitters = await listSplitters(companyId, oltId)
  if (splitters === 'missing') return 'missing'

  const [{ data: rows }, saved] = await Promise.all([
    tenantClient()
      .from('olt_onus')
      .select('serial, onu_ref, port, online, rx, distance_m, splitter_id, splitter_out')
      .eq('company_id', companyId)
      .eq('olt_id', oltId)
      .limit(5000),
    savedOnuReading(companyId, oltId).catch(() => null),
  ])
  const customers = saved?.customers ?? {}
  const onus: SplitterOnu[] = ((rows ?? []) as {
    serial: string; onu_ref: string | null; port: string; online: boolean; rx: unknown
    distance_m: number | null; splitter_id: number | null; splitter_out: number | null
  }[]).map((r) => {
    const c = customers[r.serial]
    return {
      serial: r.serial, onuRef: r.onu_ref, port: r.port, online: r.online, rx: n(r.rx),
      distanceM: r.distance_m, splitterId: r.splitter_id, splitterOut: r.splitter_out,
      customer: c ? { id: c.customerId, name: c.name } : null, weakBy: null,
    }
  })

  // Weak against its neighbours on the same splitter (online ones with a reading).
  const bySplitter = new Map<number, SplitterOnu[]>()
  for (const o of onus) if (o.splitterId) bySplitter.set(o.splitterId, [...(bySplitter.get(o.splitterId) ?? []), o])
  for (const group of bySplitter.values()) {
    const live = group.filter((o) => o.online && o.rx !== null)
    if (live.length < 3) continue
    const mid = median(live.map((o) => o.rx as number)) as number
    for (const o of live) {
      const below = mid - (o.rx as number)
      if (below >= WEAK_BY_DB) o.weakBy = Math.round(below * 10) / 10
    }
  }

  const { data: open } = await tenantClient()
    .from('pon_outages')
    .select('splitter_id, started_at, serials')
    .eq('olt_id', oltId)
    .is('ended_at', null)
    .not('splitter_id', 'is', null)
  const down: SplitterView['down'] = {}
  for (const r of (open ?? []) as { splitter_id: number; started_at: string; serials: string[] }[]) {
    down[r.splitter_id] = { since: r.started_at, count: r.serials.length }
  }

  return { splitters, onus, suggestions: await suggest(companyId, oltId, onus), down }
}

/**
 * Groups of ONUs not yet on a splitter that look like they share one:
 *   1. they went down at the same moment, on the same port, at least twice
 *      in the last 120 days (a fibre or splitter fault takes them together);
 *   2. failing that, they sit within 30 m of each other on the same port.
 */
async function suggest(companyId: number, oltId: number, onus: SplitterOnu[]): Promise<SplitterSuggestion[]> {
  const free = new Map(onus.filter((o) => !o.splitterId).map((o) => [o.serial, o]))
  if (free.size < 2) return []
  const since = new Date(Date.now() - 120 * 86400_000).toISOString()
  const { data } = await tenantClient()
    .from('onu_drops')
    .select('serial, port, down_at, together')
    .eq('company_id', companyId)
    .eq('olt_id', oltId)
    .gt('together', 0)
    .gte('down_at', since)
    .limit(20000)
  const events = new Map<string, string[]>()
  for (const r of (data ?? []) as { serial: string; port: string; down_at: string }[]) {
    if (!free.has(r.serial)) continue
    const k = r.port + '|' + r.down_at
    events.set(k, [...(events.get(k) ?? []), r.serial])
  }
  const pair = new Map<string, number>()
  for (const serials of events.values()) {
    const s = [...new Set(serials)].sort()
    if (s.length > 40) continue // a whole port going down says nothing about splitters
    for (let i = 0; i < s.length; i++) for (let j = i + 1; j < s.length; j++) {
      const k = s[i] + '|' + s[j]
      pair.set(k, (pair.get(k) ?? 0) + 1)
    }
  }

  // Union-find over pairs seen together at least twice.
  const parent = new Map<string, string>()
  const find = (x: string): string => {
    const p = parent.get(x) ?? x
    if (p === x) return x
    const r = find(p)
    parent.set(x, r)
    return r
  }
  const times = new Map<string, number>()
  for (const [k, c] of pair) {
    if (c < 2) continue
    const [a, b] = k.split('|')
    parent.set(find(a), find(b))
    times.set(a, Math.max(times.get(a) ?? 0, c))
    times.set(b, Math.max(times.get(b) ?? 0, c))
  }
  const groups = new Map<string, string[]>()
  for (const s of times.keys()) groups.set(find(s), [...(groups.get(find(s)) ?? []), s])

  const out: SplitterSuggestion[] = []
  const used = new Set<string>()
  for (const g of groups.values()) {
    if (g.length < 2) continue
    const port = free.get(g[0])?.port ?? ''
    const most = Math.max(...g.map((s) => times.get(s) ?? 0))
    out.push({ port, serials: g, reason: 'These went offline at the same moment up to ' + most + ' times.' })
    g.forEach((s) => used.add(s))
  }

  // Same distance, same port.
  const byPort = new Map<string, SplitterOnu[]>()
  for (const o of free.values()) {
    if (used.has(o.serial) || o.distanceM === null) continue
    byPort.set(o.port, [...(byPort.get(o.port) ?? []), o])
  }
  for (const [port, list] of byPort) {
    list.sort((a, b) => (a.distanceM as number) - (b.distanceM as number))
    let run: SplitterOnu[] = []
    const flush = () => {
      if (run.length >= 2) {
        const lo = run[0].distanceM as number
        const hi = run[run.length - 1].distanceM as number
        out.push({
          port,
          serials: run.map((o) => o.serial),
          reason: 'Within ' + (hi - lo) + ' m of each other on the fibre (' + lo + '–' + hi + ' m).',
        })
      }
      run = []
    }
    for (const o of list) {
      if (run.length && (o.distanceM as number) - (run[run.length - 1].distanceM as number) > 30) flush()
      run.push(o)
    }
    flush()
  }
  return out.sort((a, b) => a.port.localeCompare(b.port, undefined, { numeric: true }) || b.serials.length - a.serials.length)
}

/* ----------------------------------------------------------------------------
 * Writes
 * ------------------------------------------------------------------------- */

export type SplitterInput = {
  port: string
  parentId: number | null
  parentOut: number | null
  name: string
  location: string
  ratio: number
  notes: string
}

async function check(companyId: number, oltId: number, input: SplitterInput, selfId: number | null): Promise<string | null> {
  if (!input.name.trim()) return 'Give the splitter a name.'
  if (!RATIOS.includes(input.ratio as Ratio)) return 'Pick the ratio: 1:2, 1:4, 1:8, 1:16, 1:32 or 1:64.'
  if (input.parentId !== null) {
    const all = await listSplitters(companyId, oltId)
    if (all === 'missing') return 'Splitters need migration 0078.'
    const parent = all.find((s) => s.id === input.parentId)
    if (!parent) return 'The splitter it is fed from is not on this OLT.'
    if (parent.port !== input.port) return 'A splitter is fed from a splitter on the same PON port.'
    if (selfId !== null && subtree(all, selfId).has(parent.id)) return 'A splitter cannot be fed from itself or one below it.'
    if (input.parentOut !== null && (input.parentOut < 1 || input.parentOut > parent.ratio)) {
      return parent.name + ' has outputs 1 to ' + parent.ratio + '.'
    }
  }
  return null
}

export async function saveSplitter(
  companyId: number,
  oltId: number,
  by: number | null,
  id: number | null,
  input: SplitterInput
): Promise<{ ok: true; id: number } | { ok: false; error: string }> {
  const problem = await check(companyId, oltId, input, id)
  if (problem) return { ok: false, error: problem }
  const row = {
    company_id: companyId,
    olt_id: oltId,
    port: input.port,
    parent_id: input.parentId,
    parent_out: input.parentId === null ? null : input.parentOut,
    name: input.name.trim().slice(0, 60),
    location: input.location.trim().slice(0, 120) || null,
    ratio: input.ratio,
    notes: input.notes.trim().slice(0, 500) || null,
  }
  const db = tenantClient()
  const q = id === null
    ? db.from('olt_splitters').insert({ ...row, created_by: by }).select('id').single()
    : db.from('olt_splitters').update(row).eq('company_id', companyId).eq('olt_id', oltId).eq('id', id).select('id').single()
  const { data, error } = await q
  if (error) return { ok: false, error: 'Could not save: ' + error.message }
  return { ok: true, id: (data as { id: number }).id }
}

export async function deleteSplitter(companyId: number, oltId: number, id: number): Promise<boolean> {
  const { data, error } = await tenantClient()
    .from('olt_splitters')
    .delete()
    .eq('company_id', companyId)
    .eq('olt_id', oltId)
    .eq('id', id)
    .select('id')
  return !error && Boolean(data?.length)
}

/** Put ONUs on a splitter (or take them off with splitterId null). */
export async function assignOnus(
  companyId: number,
  oltId: number,
  serials: string[],
  splitterId: number | null,
  out: number | null
): Promise<{ ok: true; count: number } | { ok: false; error: string }> {
  if (!serials.length) return { ok: false, error: 'Pick at least one ONU.' }
  if (splitterId !== null) {
    const all = await listSplitters(companyId, oltId)
    const s = all === 'missing' ? undefined : all.find((x) => x.id === splitterId)
    if (!s) return { ok: false, error: 'That splitter is not on this OLT.' }
    const { data: ports } = await tenantClient()
      .from('olt_onus')
      .select('serial, port')
      .eq('olt_id', oltId)
      .in('serial', serials)
    const elsewhere = ((ports ?? []) as { serial: string; port: string }[]).filter((p) => p.port !== s.port)
    if (elsewhere.length) {
      return { ok: false, error: elsewhere.map((p) => p.serial).join(', ') + ' are on another PON port than ' + s.name + '.' }
    }
    if (out !== null && (out < 1 || out > s.ratio)) return { ok: false, error: s.name + ' has outputs 1 to ' + s.ratio + '.' }
  }
  const { data, error } = await tenantClient()
    .from('olt_onus')
    .update({ splitter_id: splitterId, splitter_out: splitterId === null ? null : out })
    .eq('company_id', companyId)
    .eq('olt_id', oltId)
    .in('serial', serials)
    .select('serial')
  if (error) return { ok: false, error: 'Could not save: ' + error.message }
  return { ok: true, count: (data ?? []).length }
}

/** "1234m", "1.2km", "1234" → metres. */
export function parseDistance(raw: string | null | undefined): number | null {
  if (!raw) return null
  const m = /([\d.]+)\s*(km|m)?/i.exec(raw)
  if (!m) return null
  const v = Number.parseFloat(m[1])
  if (!Number.isFinite(v)) return null
  return Math.round((m[2] ?? '').toLowerCase() === 'km' ? v * 1000 : v)
}

export async function saveDistance(oltId: number, serial: string, metres: number): Promise<void> {
  await tenantClient().from('olt_onus').update({ distance_m: metres }).eq('olt_id', oltId).eq('serial', serial)
}
