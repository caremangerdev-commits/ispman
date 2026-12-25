import 'server-only'

import type { InventoryRow } from '@/components/network/DeviceManager'
import { devicePicture } from '@/lib/equipment/catalogue'
import type { Evidence } from '@/lib/network/evidence'
import { createAdminClient } from '@/lib/supabase/admin'

/**
 * THE OVERVIEW MAP'S DATA (network upgrade phase 4; ChatGPT's spec in
 * docs/network-upgrade.md).
 *
 * Accuracy over completeness: a line is drawn only where a connection is on
 * record (device_links) — confirmed solid, possible dashed, needs-review amber
 * — never from an address sighting. Infrastructure is drawn; equipment at
 * customers is folded into one group per piece of equipment it hangs off.
 * Equipment with no known connection is drawn apart, under "Not yet
 * connected on the map", never wired up by guesswork.
 */

export type MapNode = {
  key: string
  type: 'router' | 'olt' | 'device' | 'group'
  id: number
  name: string
  model: string | null
  kind: string
  status: 'online' | 'offline' | 'unchecked' | 'setup'
  siteId: number | null
  picture: string
  metric: string | null
  connected: boolean
  ip: string | null
  where: string | null
  /** Group nodes: how many pieces of customer equipment it stands for. */
  count?: number
}

export type MapEdge = {
  id: string
  linkId: number | null
  source: string
  target: string
  sourcePort: string | null
  targetPort: string | null
  state: 'confirmed' | 'possible' | 'review' | 'unknown' | 'access'
  medium: string
  evidence: { label: string; detail: string; at: string }[]
  lastChecked: string | null
  conflictNote: string | null
}

export type NetworkMapData = {
  nodes: MapNode[]
  edges: MapEdge[]
  access: MapEdge[]
  positions: Record<string, { x: number; y: number }>
  sites: { id: number; name: string }[]
  counts: {
    equipment: number; connections: number; routersToConnect: number; customerOff: number
    /** Infrastructure with at least one known physical connection (ChatGPT: the honest coverage figure). */
    infraLinked: number
    /** Of those, with at least one confirmed connection. */
    infraConfirmed: number
  }
  lastScan: string | null
  /** Open help items by problem, with the map keys they are about (to focus them). */
  tasks: { problem: string; count: number; keys: string[] }[]
}

const LABEL: Record<string, string> = {
  neighbour: 'Equipment reported this connection',
  bridge_host: 'Equipment was seen through this port',
  person: 'Confirmed by you',
}

export async function networkMapData(companyId: number, rows: InventoryRow[]): Promise<NetworkMapData> {
  const db = createAdminClient()
  const [{ data: links }, { data: pos }, { data: sites }, { data: onus }, { data: paths }, { data: help }, { data: job }] = await Promise.all([
    db.from('device_links').select('id, up_type, up_id, up_port, down_type, down_id, down_port, medium, source, evidence, confidence, last_verified_at, conflict, conflict_note').eq('company_id', companyId).limit(10000),
    db.from('network_map_positions').select('node_key, x, y').eq('company_id', companyId).eq('view', 'topology').limit(10000),
    db.from('network_sites').select('id, name').eq('company_id', companyId).order('name'),
    db.from('olt_onus').select('olt_id, online').eq('company_id', companyId).limit(20000),
    db.from('management_paths').select('end_type, end_id, via_router_id').eq('company_id', companyId).not('via_router_id', 'is', null).limit(5000),
    db.from('network_help_items').select('problem, subject, data').eq('company_id', companyId).eq('status', 'open').limit(5000),
    db.from('discovery_jobs').select('finished_at').eq('company_id', companyId).not('finished_at', 'is', null).order('finished_at', { ascending: false }).limit(1),
  ])
  // A connected router seen a second time as equipment (migration 0100): its
  // connections belong to the router.
  const { data: twins } = await db.from('network_devices').select('id, same_as_router').eq('company_id', companyId).not('same_as_router', 'is', null)
  const alias = new Map(((twins ?? []) as { id: number; same_as_router: number }[]).map((t) => ['device-' + t.id, 'router-' + t.same_as_router]))

  const onuBy = new Map<number, { on: number; all: number }>()
  for (const o of (onus ?? []) as { olt_id: number; online: boolean }[]) {
    const c = onuBy.get(o.olt_id) ?? { on: 0, all: 0 }
    c.all += 1
    if (o.online) c.on += 1
    onuBy.set(o.olt_id, c)
  }

  type L = {
    id: number; up_type: string; up_id: number; up_port: string | null; down_type: string; down_id: number; down_port: string | null
    medium: string; source: string; evidence: Evidence[] | null; confidence: string | null; last_verified_at: string | null; conflict: boolean | null; conflict_note: string | null
  }
  const ls = (links ?? []) as L[]
  const keyOf = (t: string, id: number) => alias.get(t + '-' + id) ?? t + '-' + id
  const linked = new Set(ls.flatMap((l) => [keyOf(l.up_type, l.up_id), keyOf(l.down_type, l.down_id)]))

  const nodes: MapNode[] = []
  const customerByParent = new Map<string, number>()
  let customerOff = 0

  for (const r of rows) {
    const k = keyOf(r.place.table, r.place.id)
    if (r.customer) {
      // At a customer: folded into the equipment above it, when that is known.
      const up = ls.find((l) => keyOf(l.down_type, l.down_id) === k)
      if (up) customerByParent.set(keyOf(up.up_type, up.up_id), (customerByParent.get(keyOf(up.up_type, up.up_id)) ?? 0) + 1)
      else customerOff += 1
      continue
    }
    const sn = r.snmp?.reading
    const o = r.place.table === 'olt' ? onuBy.get(r.place.id) : undefined
    nodes.push({
      key: k,
      type: r.place.table,
      id: r.place.id,
      name: r.name,
      model: [r.brand, r.model].filter(Boolean).join(' ') || null,
      kind: r.kind,
      status: r.neverSeen ? 'setup' : r.status === 'up' ? 'online' : r.status === 'down' ? 'offline' : 'unchecked',
      siteId: r.siteId,
      picture: devicePicture({ kind: r.kind, model: r.model, brand: r.brand }, 'full').src,
      metric:
        o ? o.on + '/' + o.all + ' ONUs online'
        : r.kind === 'ap' && sn?.clients != null ? sn.clients + ' stations'
        : (r.kind === 'backhaul' || r.kind === 'cpe') && sn?.signal != null ? sn.signal + ' dBm'
        : null,
      connected: linked.has(k),
      ip: r.ip,
      where: r.where,
    })
  }
  const present = new Set(nodes.map((n) => n.key))

  // One group per piece of equipment that has customers' equipment below it.
  for (const [parent, count] of customerByParent) {
    if (!present.has(parent)) continue
    nodes.push({
      key: 'group-' + parent, type: 'group', id: 0, name: count + ' at customers', model: null, kind: 'group',
      status: 'unchecked', siteId: null, picture: '/equipment/ubiquiti-lbe-5ac-gen2-sm.webp', metric: null, connected: true, count, ip: null, where: null,
    })
  }

  const edges: MapEdge[] = []
  const pairSeen = new Set<string>()
  const rank = (l: L) => (l.conflict ? 0 : l.confidence === 'confirmed' || l.source === 'manual' ? 2 : 1)
  for (const l of [...ls].sort((a, b) => rank(b) - rank(a))) {
    const s = keyOf(l.up_type, l.up_id)
    const t = keyOf(l.down_type, l.down_id)
    if (!present.has(s) || !present.has(t) || s === t) continue
    // One line per pair of equipment, whichever way round it was recorded.
    const pair = [s, t].sort().join('|')
    if (pairSeen.has(pair)) continue
    pairSeen.add(pair)
    edges.push({
      id: 'link-' + l.id,
      linkId: l.id,
      source: s,
      target: t,
      sourcePort: l.up_port,
      targetPort: l.down_port,
      state: l.conflict ? 'review' : l.confidence === 'confirmed' || l.source === 'manual' ? 'confirmed' : l.confidence === 'inferred' ? 'possible' : 'unknown',
      medium: l.medium,
      evidence: (l.evidence ?? []).map((e) => ({ label: LABEL[e.source] ?? e.detail, detail: e.detail, at: e.at })),
      lastChecked: l.last_verified_at,
      conflictNote: l.conflict_note,
    })
  }
  dropThroughRadios(edges, new Map(nodes.map((n) => [n.key, n.kind])))
  for (const [parent] of customerByParent) {
    if (!present.has(parent)) continue
    edges.push({ id: 'group-' + parent, linkId: null, source: parent, target: 'group-' + parent, sourcePort: null, targetPort: null, state: 'confirmed', medium: 'wireless', evidence: [], lastChecked: null, conflictNote: null })
  }

  const access: MapEdge[] = []
  for (const p of (paths ?? []) as { end_type: string; end_id: number; via_router_id: number }[]) {
    const s = 'router-' + p.via_router_id
    const t = keyOf(p.end_type, p.end_id)
    if (!present.has(s) || !present.has(t) || s === t) continue
    access.push({ id: 'access-' + t, linkId: null, source: s, target: t, sourcePort: null, targetPort: null, state: 'access', medium: 'logical', evidence: [], lastChecked: null, conflictNote: null })
  }

  const counts = new Map<string, number>()
  const taskKeys = new Map<string, Set<string>>()
  // Routers set up in ISPMan but never connected belong in "Routers to connect"
  // too, so the banner and the list agree (ChatGPT, 23 Dec).
  for (const n of nodes) {
    if (n.type !== 'router' || n.status !== 'setup') continue
    counts.set('connect_router', (counts.get('connect_router') ?? 0) + 1)
    taskKeys.set('connect_router', (taskKeys.get('connect_router') ?? new Set<string>()).add(n.key))
  }
  const linkEnds = new Map(edges.filter((e) => e.linkId).map((e) => [String(e.linkId), [e.source, e.target]]))
  for (const h of (help ?? []) as { problem: string; subject: string; data?: { ids?: number[] } | null }[]) {
    counts.set(h.problem, (counts.get(h.problem) ?? 0) + 1)
    const [t, id] = [h.subject.slice(0, h.subject.indexOf(':')), h.subject.slice(h.subject.indexOf(':') + 1)]
    const keys = t === 'link' ? linkEnds.get(id) ?? [] : t === 'port' ? (h.data?.ids ?? []).map((x) => 'device-' + x) : [t + '-' + id]
    const set = taskKeys.get(h.problem) ?? new Set<string>()
    for (const k of keys) if (present.has(k)) set.add(k)
    taskKeys.set(h.problem, set)
  }

  return {
    nodes,
    edges,
    access,
    positions: Object.fromEntries(((pos ?? []) as { node_key: string; x: number; y: number }[]).map((p) => [p.node_key, { x: p.x, y: p.y }])),
    sites: (sites ?? []) as { id: number; name: string }[],
    counts: {
      equipment: nodes.filter((n) => n.type !== 'group').length,
      connections: ls.length,
      routersToConnect: counts.get('connect_router') ?? 0,
      customerOff,
      infraLinked: nodes.filter((n) => n.type !== 'group' && n.connected).length,
      infraConfirmed: new Set(edges.filter((e) => e.linkId && e.state === 'confirmed').flatMap((e) => [e.source, e.target])).size,
    },
    lastScan: ((job ?? []) as { finished_at: string }[])[0]?.finished_at ?? null,
    tasks: [...counts.entries()].map(([problem, count]) => ({ problem, count, keys: [...(taskKeys.get(problem) ?? [])] })),
  }
}


/**
 * Two routers that talk across bridged radios see each other as neighbours,
 * so the record has both the radio chain and a direct line between the
 * routers. The direct line is the same path drawn twice: it is left out when
 * the two ends are also joined through backhaul radios only.
 */
function dropThroughRadios(edges: MapEdge[], kind: Map<string, string>): void {
  const adj = new Map<string, Set<string>>()
  const add = (a: string, b: string) => adj.set(a, (adj.get(a) ?? new Set()).add(b))
  for (const e of edges) { add(e.source, e.target); add(e.target, e.source) }
  const viaRadios = (from: string, to: string): boolean => {
    const seen = new Set([from])
    let frontier = [from]
    for (let depth = 0; depth < 5 && frontier.length; depth++) {
      const next: string[] = []
      for (const n of frontier) {
        for (const m of adj.get(n) ?? []) {
          if (n === from && m === to) continue
          if (m === to && n !== from) return true
          if (seen.has(m) || kind.get(m) !== 'backhaul') continue
          seen.add(m)
          next.push(m)
        }
      }
      frontier = next
    }
    return false
  }
  for (let i = edges.length - 1; i >= 0; i--) {
    const e = edges[i]
    if (kind.get(e.source) === 'backhaul' || kind.get(e.target) === 'backhaul') continue
    if (viaRadios(e.source, e.target)) edges.splice(i, 1)
  }
}
