import 'server-only'

import type { SitePlacement } from '@/lib/data/sites'
import { confidenceOf, mergeEvidence, type Confidence, type Evidence } from '@/lib/network/evidence'
import { tenantClient } from '@/lib/supabase/tenant'

/**
 * What is plugged into what (migration 0063). See the migration for the model.
 *
 * Every link has an upstream end (nearer the internet) and a downstream end.
 * Following links downstream from a router's port gives the chain out that
 * port: CCR sfp2 → edge switch → PowerBeam → PowerBeam → Lacovia. A device
 * with several links below it (a switch feeding four access points) branches.
 */

export type EndType = 'router' | 'olt' | 'device'
export type End = { type: EndType; id: number }

export type DeviceLink = {
  id: number
  up: End
  upPort: string | null
  down: End
  downPort: string | null
  medium: 'wired' | 'fiber' | 'wireless'
  source: 'auto' | 'manual'
  /** Migration 0094. Empty / 'unknown' / null before it. */
  evidence: Evidence[]
  confidence: Confidence
  lastVerifiedAt: string | null
  conflict: boolean
  conflictNote: string | null
}

type Row = {
  id: number
  up_type: EndType
  up_id: number
  up_port: string | null
  down_type: EndType
  down_id: number
  down_port: string | null
  medium: DeviceLink['medium']
  source: DeviceLink['source']
  evidence?: Evidence[] | null
  confidence?: Confidence | null
  last_verified_at?: string | null
  conflict?: boolean | null
  conflict_note?: string | null
}

const NOT_READY = new Set(['PGRST205', 'PGRST204', '42P01', '42703'])
const TYPES = new Set<EndType>(['router', 'olt', 'device'])

export const endKey = (e: End) => e.type + '-' + e.id
export const isEnd = (e: unknown): e is End =>
  Boolean(e && typeof e === 'object' && TYPES.has((e as End).type) && Number.isInteger(Number((e as End).id)))
const same = (a: End, b: End) => a.type === b.type && a.id === b.id

const toLink = (r: Row): DeviceLink => ({
  id: r.id,
  up: { type: r.up_type, id: Number(r.up_id) },
  upPort: r.up_port,
  down: { type: r.down_type, id: Number(r.down_id) },
  downPort: r.down_port,
  medium: r.medium,
  source: r.source,
  evidence: Array.isArray(r.evidence) ? r.evidence : [],
  confidence: r.confidence ?? (r.source === 'manual' ? 'confirmed' : 'inferred'),
  lastVerifiedAt: r.last_verified_at ?? null,
  conflict: Boolean(r.conflict),
  conflictNote: r.conflict_note ?? null,
})

const BASE_COLUMNS = 'id, up_type, up_id, up_port, down_type, down_id, down_port, medium, source'
const EVIDENCE_COLUMNS = BASE_COLUMNS + ', evidence, confidence, last_verified_at, conflict, conflict_note'

/** Null before migration 0063. */
export async function listLinks(companyId: number): Promise<DeviceLink[] | null> {
  const read = (cols: string) => tenantClient().from('device_links').select(cols).eq('company_id', companyId).limit(5000)
  let { data, error } = await read(EVIDENCE_COLUMNS)
  // Before migration 0094 the evidence columns are not there yet.
  if (error && error.code === '42703') ({ data, error } = await read(BASE_COLUMNS))
  if (error) {
    if (NOT_READY.has(error.code ?? '')) return null
    throw new Error('Could not load links: ' + error.message)
  }
  return ((data ?? []) as unknown as Row[]).map(toLink)
}

async function dismissed(companyId: number): Promise<Set<string>> {
  const { data } = await tenantClient()
    .from('device_link_dismissed')
    .select('up_type, up_id, down_type, down_id')
    .eq('company_id', companyId)
  return new Set(
    ((data ?? []) as { up_type: string; up_id: number; down_type: string; down_id: number }[]).map(
      (r) => r.up_type + '-' + r.up_id + '>' + r.down_type + '-' + r.down_id
    )
  )
}

const PERSON = (): Evidence => ({ source: 'person', detail: 'Set by hand', at: new Date().toISOString() })

async function insert(
  companyId: number,
  link: {
    up: End
    upPort?: string | null
    down: End
    downPort?: string | null
    medium?: DeviceLink['medium']
    source: DeviceLink['source']
    evidence?: Evidence[]
  }
): Promise<boolean> {
  if (same(link.up, link.down)) return false
  const evidence = link.evidence ?? (link.source === 'manual' ? [PERSON()] : [])
  const row: Record<string, unknown> = {
    company_id: companyId,
    up_type: link.up.type,
    up_id: link.up.id,
    up_port: link.upPort ?? null,
    down_type: link.down.type,
    down_id: link.down.id,
    down_port: link.downPort ?? null,
    medium: link.medium ?? 'wired',
    source: link.source,
  }
  const withEvidence = {
    ...row,
    evidence,
    confidence: link.source === 'manual' ? 'confirmed' : confidenceOf(evidence),
    last_verified_at: evidence.length ? new Date().toISOString() : null,
  }
  const opts = { onConflict: 'company_id,up_type,up_id,down_type,down_id', ignoreDuplicates: true }
  let { error } = await tenantClient().from('device_links').upsert(withEvidence, opts)
  if (error && error.code === '42703') ({ error } = await tenantClient().from('device_links').upsert(row, opts))
  return !error
}

/** A link seen again: newer evidence, checked now. A person's link stays confirmed. */
async function refresh(companyId: number, link: DeviceLink, add: Evidence[]): Promise<void> {
  const evidence = mergeEvidence(link.evidence, add)
  await tenantClient()
    .from('device_links')
    .update({
      evidence,
      confidence: link.source === 'manual' ? 'confirmed' : confidenceOf(evidence),
      last_verified_at: new Date().toISOString(),
    })
    .eq('company_id', companyId)
    .eq('id', link.id)
}

/** New evidence disagrees with a link: say so on the link, change nothing. */
async function flag(companyId: number, link: DeviceLink, note: string): Promise<void> {
  if (link.conflict && link.conflictNote === note) return
  await tenantClient().from('device_links').update({ conflict: true, conflict_note: note }).eq('company_id', companyId).eq('id', link.id)
}

/** A person looked at a flagged link and kept it as it is. */
export async function clearConflict(companyId: number, linkId: number): Promise<boolean> {
  const { error } = await tenantClient()
    .from('device_links')
    .update({ conflict: false, conflict_note: null })
    .eq('company_id', companyId)
    .eq('id', linkId)
  return !error
}

/** Delete a link; an automatic one is remembered so discovery leaves it out. */
async function drop(companyId: number, link: DeviceLink): Promise<void> {
  const db = tenantClient()
  await db.from('device_links').delete().eq('company_id', companyId).eq('id', link.id)
  if (link.source === 'auto') {
    await db.from('device_link_dismissed').upsert(
      { company_id: companyId, up_type: link.up.type, up_id: link.up.id, down_type: link.down.type, down_id: link.down.id },
      { onConflict: 'company_id,up_type,up_id,down_type,down_id', ignoreDuplicates: true }
    )
  }
}

/**
 * Links discovery found on one router: who announced themselves on which
 * port, and which OLT sits behind which port.
 *
 *  - Seen again where it already is: the link's evidence and "last checked"
 *    move on.
 *  - Seen somewhere else than where the map has it: the existing link is
 *    flagged with what was seen, and nothing is moved. Whether a person drew
 *    it or discovery did, a wrong move is worse than a question.
 *  - Not on the map yet: added, with its evidence.
 */
export async function addDiscoveredLinks(
  companyId: number,
  found: { up: End; upPort: string | null; down: End; downPort: string | null; evidence?: Evidence[]; label?: string }[]
): Promise<number> {
  if (found.length === 0) return 0
  const links = await listLinks(companyId)
  if (!links) return 0
  const skip = await dismissed(companyId)
  const placed = new Map<string, DeviceLink>()
  for (const l of links) placed.set(endKey(l.down), l)
  let added = 0
  for (const f of found) {
    if (same(f.up, f.down)) continue
    // The upstream end must not itself sit below the new end: that would be
    // the other router's view of the same link, backwards.
    if (links.some((l) => same(l.up, f.down) && same(l.down, f.up))) continue
    if (skip.has(endKey(f.up) + '>' + endKey(f.down))) continue
    const evidence = f.evidence ?? []
    const existing = placed.get(endKey(f.down))
    if (existing) {
      if (same(existing.up, f.up)) {
        if (evidence.length) await refresh(companyId, existing, evidence).catch(() => {})
      } else if (existing.up.type === 'router' && f.up.type === 'router') {
        // Another router hearing it is a conflict only when the map says it
        // hangs straight off a different router; deeper chains pass the
        // announcement through and are expected to.
        await flag(companyId, existing, (f.label ?? 'Discovery') + ' now sees it on port ' + f.upPort).catch(() => {})
      }
      continue
    }
    if (await insert(companyId, { ...f, source: 'auto', evidence })) {
      added += 1
      placed.set(endKey(f.down), { ...(f as unknown as DeviceLink) })
    }
  }
  return added
}

/** Take one connection off the map; one discovery drew stays off. */
export async function removeLink(companyId: number, linkId: number): Promise<boolean> {
  const link = ((await listLinks(companyId)) ?? []).find((l) => l.id === linkId)
  if (!link) return false
  await drop(companyId, link)
  return true
}

/** Plug a device into a router port, in front of whatever was on it. */
export async function attachToPort(companyId: number, router: number, port: string, end: End): Promise<boolean> {
  const links = (await listLinks(companyId)) ?? []
  const first = links.filter((l) => l.up.type === 'router' && l.up.id === router && l.upPort === port)
  if (first.some((l) => same(l.down, end))) return true
  if (!(await insert(companyId, { up: { type: 'router', id: router }, upPort: port, down: end, source: 'manual' }))) return false
  // What was on the port now hangs off the new device.
  for (const l of first) {
    await drop(companyId, l)
    await insert(companyId, { up: end, down: l.down, downPort: l.downPort, medium: l.medium, source: 'manual' })
  }
  return true
}

/** Put a device in the middle of a link: up → new → down. */
export async function insertIntoLink(companyId: number, linkId: number, end: End): Promise<boolean> {
  const links = (await listLinks(companyId)) ?? []
  const link = links.find((l) => l.id === linkId)
  if (!link || same(link.up, end) || same(link.down, end)) return false
  await drop(companyId, link)
  const a = await insert(companyId, { up: link.up, upPort: link.upPort, down: end, source: 'manual' })
  const b = await insert(companyId, { up: end, down: link.down, downPort: link.downPort, medium: link.medium, source: 'manual' })
  return a && b
}

/** Hang a device below another, as a new branch (a switch feeding an AP). */
export async function addBelow(companyId: number, parent: End, end: End, medium: DeviceLink['medium'] = 'wired'): Promise<boolean> {
  return insert(companyId, { up: parent, down: end, medium, source: 'manual' })
}

/** Take a device out of the map; what hung below it moves up to its parent. */
export async function removeFromMap(companyId: number, end: End): Promise<boolean> {
  const links = (await listLinks(companyId)) ?? []
  const above = links.filter((l) => same(l.down, end))
  const below = links.filter((l) => same(l.up, end))
  if (above.length === 0 && below.length === 0) return false
  for (const l of [...above, ...below]) await drop(companyId, l)
  const parent = above[0]
  if (parent) {
    for (const l of below) {
      await insert(companyId, { up: parent.up, upPort: parent.upPort, down: l.down, downPort: l.downPort, medium: l.medium, source: 'manual' })
    }
  }
  return true
}

/** Mark a link as a wireless hop or a cable. */
export async function setMedium(companyId: number, linkId: number, medium: DeviceLink['medium']): Promise<boolean> {
  const { data, error } = await tenantClient()
    .from('device_links')
    .update({ medium })
    .eq('company_id', companyId)
    .eq('id', linkId)
    .select('id')
  return !error && Boolean(data && data.length)
}

/* ------------------------------ The tree ------------------------------ */

export type ChainNode = {
  end: End
  key: string
  /** The link that reaches this node from above. */
  linkId: number
  medium: DeviceLink['medium']
  source: DeviceLink['source']
  /** Port on this device facing up, when known ("13 - Uplink"). */
  port: string | null
  children: ChainNode[]
}

/** Everything downstream of one router port, as a tree. */
export function chainFrom(links: DeviceLink[], router: number, port: string): ChainNode[] {
  const below = new Map<string, DeviceLink[]>()
  for (const l of links) below.set(endKey(l.up), [...(below.get(endKey(l.up)) ?? []), l])
  const seen = new Set<string>([endKey({ type: 'router', id: router })])
  const grow = (l: DeviceLink, depth: number): ChainNode => {
    const key = endKey(l.down)
    seen.add(key)
    // A router ISPMan is connected to is the start of its own map: shown as
    // the end of this chain, not expanded again here.
    const next =
      depth > 12 || l.down.type === 'router'
        ? []
        : (below.get(key) ?? []).filter((x) => !seen.has(endKey(x.down))).map((x) => grow(x, depth + 1))
    return { end: l.down, key, linkId: l.id, medium: l.medium, source: l.source, port: l.downPort, children: next }
  }
  return (below.get(endKey({ type: 'router', id: router })) ?? [])
    .filter((l) => l.upPort === port && !seen.has(endKey(l.down)))
    .map((l) => grow(l, 0))
}

/**
 * The site a port serves: the farthest site along its chain. Customers and
 * equipment out that port that are not on the chain themselves are beyond its
 * last hop, so they are served from there.
 */
export function chainSite(nodes: ChainNode[], placed: SitePlacement): number | null {
  const siteOf = (e: End) =>
    (e.type === 'router' ? placed.routers : e.type === 'olt' ? placed.olts : placed.devices).get(e.id) ?? null
  let best: { site: number; depth: number } | null = null
  const walk = (list: ChainNode[], depth: number) => {
    for (const n of list) {
      const s = siteOf(n.end)
      if (s != null && (!best || depth > best.depth)) best = { site: s, depth }
      walk(n.children, depth + 1)
    }
  }
  walk(nodes, 0)
  return (best as { site: number; depth: number } | null)?.site ?? null
}
