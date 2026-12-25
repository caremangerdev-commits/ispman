import 'server-only'

import { devicePicture } from '@/lib/equipment/catalogue'
import { EVIDENCE_LABEL, macSubject, type Evidence } from '@/lib/network/evidence'
import { listHelpItems, type HelpItem } from '@/lib/network/discovery-job'
import { createAdminClient } from '@/lib/supabase/admin'

/**
 * EVERYTHING ABOUT ONE PIECE OF EQUIPMENT, for the one equipment panel that
 * opens from anywhere (network upgrade phase 3; spec in docs/network-upgrade.md).
 *
 * Four parts, as agreed with ChatGPT: Overview (identity, status, its open
 * help items), Connections (confirmed, possible, needs review — kept apart
 * from how ISPMan reaches it), Access (every management path), History
 * (where it has been seen, and when).
 */

export type EquipmentKey = { type: 'router' | 'olt' | 'device'; id: number }

export type EquipmentConnection = {
  linkId: number
  /** The other end, and which side of this equipment it is on. */
  other: { type: string; id: number; name: string }
  direction: 'upstream' | 'downstream'
  port: string | null
  otherPort: string | null
  medium: string
  state: 'confirmed' | 'possible' | 'review' | 'unknown'
  stateLabel: string
  evidence: { label: string; detail: string; at: string }[]
  lastChecked: string | null
  conflictNote: string | null
}

export type EquipmentAccess = {
  via: string | null
  address: string
  protocol: string
  login: string
  lastSuccess: string | null
  lastError: string | null
}

export type EquipmentSighting = { how: string; by: string; where: string; first: string; last: string; times: number }

export type EquipmentDetail = {
  key: EquipmentKey
  name: string
  maker: string | null
  model: string | null
  kind: string
  /** 'ap' or 'station' as the radio reports, for radios. */
  radioMode: string | null
  picture: { src: string; known: boolean }
  status: 'online' | 'offline' | 'unchecked'
  statusSince: string | null
  site: { id: number; name: string } | null
  address: string | null
  mac: string | null
  serial: string | null
  firmware: string | null
  identification: string
  customer: { id: number; name: string } | null
  manageHref: string | null
  help: HelpItem[]
  connections: EquipmentConnection[]
  access: EquipmentAccess[]
  sightings: EquipmentSighting[]
}

const PROTOCOL: Record<string, string> = {
  routeros_api: 'MikroTik API', ssh: 'SSH', telnet: 'Telnet', http: 'Web (HTTP)', https: 'Web (HTTPS)', snmp: 'SNMP', ping: 'Ping', wireguard: 'Secure tunnel',
}
const HOW: Record<string, string> = {
  neighbour: 'Announced itself', arp: 'Address seen', bridge_host: 'Seen through a port', dhcp: 'Got an address', station: 'Listed on a radio', onu: 'Listed on the OLT', snmp: 'Reported by the device', ping: 'Answered a ping', person: 'Set by a person',
}
const IDENTIFIED: Record<string, string> = {
  person: 'Model confirmed by you',
  device: 'Model verified directly from equipment',
  snmp: 'Model reported by the equipment',
  neighbour: 'Model announced by the equipment',
  mac_maker: 'Maker worked out from its network address',
}
const OLT_BRAND: Record<string, string> = { zte: 'ZTE', huawei: 'Huawei', vsol: 'V-SOL', cdata: 'C-Data', gcom: 'GCOM' }

export async function equipmentDetail(companyId: number, key: EquipmentKey): Promise<EquipmentDetail | null> {
  const db = createAdminClient()
  const [{ data: tunnels }, { data: olts }, { data: sites }] = await Promise.all([
    db.from('router_tunnels').select('id, name, tunnel_ip, site_id, revoked_at').eq('company_id', companyId),
    db.from('olts').select('id, name, brand, model, mgmt_ip, ok, checked_at, site_id, tunnel_id, info').eq('company_id', companyId),
    db.from('network_sites').select('id, name').eq('company_id', companyId),
  ])
  const siteName = new Map(((sites ?? []) as { id: number; name: string }[]).map((s) => [s.id, s.name]))
  const routerName = new Map(((tunnels ?? []) as { id: number; name: string }[]).map((t) => [t.id, t.name]))
  const oltName = new Map(((olts ?? []) as { id: number; name: string }[]).map((o) => [o.id, o.name]))

  let d: EquipmentDetail
  if (key.type === 'device') {
    const { data } = await db
      .from('network_devices')
      .select('id, kind, name, brand, model, ip, mac, version, found_via, found_on, site_id, status, status_at, serial, identified_by, customer_id, radio_mode')
      .eq('company_id', companyId)
      .eq('id', key.id)
      .maybeSingle()
    if (!data) return null
    const r = data as {
      id: number; kind: string; name: string; brand: string | null; model: string | null; ip: string | null; mac: string | null; version: string | null
      found_via: number | null; found_on: string | null; site_id: number | null; status: string | null; status_at: string | null
      serial: string | null; identified_by: string | null; customer_id: number | null; radio_mode: string | null
    }
    let customer: EquipmentDetail['customer'] = null
    if (r.customer_id) {
      const { data: c } = await db.from('customers').select('id, first_name, last_name').eq('id', r.customer_id).maybeSingle()
      const cc = c as { id: number; first_name: string | null; last_name: string | null } | null
      if (cc) customer = { id: cc.id, name: [cc.first_name, cc.last_name].filter(Boolean).join(' ') || 'Customer' }
    }
    d = {
      key, name: r.name, maker: r.brand, model: r.model, kind: r.kind, radioMode: r.radio_mode,
      picture: devicePicture({ kind: r.kind, model: r.model, brand: r.brand }),
      status: r.status === 'up' ? 'online' : r.status === 'down' ? 'offline' : 'unchecked',
      statusSince: r.status_at,
      site: r.site_id ? { id: r.site_id, name: siteName.get(r.site_id) ?? 'Site' } : null,
      address: r.ip, mac: r.mac, serial: r.serial, firmware: r.version,
      identification: r.identified_by ? IDENTIFIED[r.identified_by] ?? 'Identified' : r.model ? 'Model as recorded' : 'Not identified yet',
      customer,
      manageHref: customer ? '/dashboard/customers/' + customer.id : null,
      help: [], connections: [], access: [], sightings: [],
    }
  } else if (key.type === 'router') {
    const t = ((tunnels ?? []) as { id: number; name: string; tunnel_ip: string; site_id?: number | null; revoked_at: string | null }[]).find((x) => x.id === key.id)
    if (!t) return null
    d = {
      key, name: t.name, maker: 'MikroTik', model: null, kind: 'router', radioMode: null,
      picture: devicePicture({ kind: 'router', model: null }),
      status: 'unchecked', statusSince: null,
      site: t.site_id ? { id: t.site_id, name: siteName.get(t.site_id) ?? 'Site' } : null,
      address: t.tunnel_ip, mac: null, serial: null, firmware: null,
      identification: 'Connected to ISPMan', customer: null, manageHref: '/dashboard/network',
      help: [], connections: [], access: [{ via: null, address: t.tunnel_ip, protocol: PROTOCOL.wireguard, login: 'Set up by ISPMan', lastSuccess: null, lastError: null }],
      sightings: [],
    }
  } else {
    const o = ((olts ?? []) as { id: number; name: string; brand: string; model: string | null; mgmt_ip: string; ok: boolean | null; checked_at: string | null; site_id?: number | null; info?: { model?: string; version?: string } | null }[]).find((x) => x.id === key.id)
    if (!o) return null
    d = {
      key, name: o.name, maker: OLT_BRAND[o.brand] ?? o.brand, model: o.info?.model ?? o.model, kind: 'olt', radioMode: null,
      picture: devicePicture({ kind: 'olt', model: o.info?.model ?? o.model }),
      status: o.ok === true ? 'online' : o.ok === false ? 'offline' : 'unchecked', statusSince: o.checked_at,
      site: o.site_id ? { id: o.site_id, name: siteName.get(o.site_id) ?? 'Site' } : null,
      address: o.mgmt_ip, mac: null, serial: null, firmware: o.info?.version ?? null,
      identification: 'Read from the OLT', customer: null, manageHref: '/dashboard/network/olts/' + o.id,
      help: [], connections: [], access: [], sightings: [],
    }
  }

  const nameOf = (type: string, id: number) =>
    type === 'router' ? routerName.get(id) ?? 'Router' : type === 'olt' ? oltName.get(id) ?? 'OLT' : null

  // Connections, with the other end's name.
  const { data: links } = await db
    .from('device_links')
    .select('id, up_type, up_id, up_port, down_type, down_id, down_port, medium, source, evidence, confidence, last_verified_at, conflict, conflict_note')
    .eq('company_id', companyId)
    .or(`and(up_type.eq.${key.type},up_id.eq.${key.id}),and(down_type.eq.${key.type},down_id.eq.${key.id})`)
  type L = {
    id: number; up_type: string; up_id: number; up_port: string | null; down_type: string; down_id: number; down_port: string | null
    medium: string; source: string; evidence: Evidence[] | null; confidence: string | null; last_verified_at: string | null; conflict: boolean | null; conflict_note: string | null
  }
  const ls = (links ?? []) as L[]
  const devIds = ls.flatMap((l) => [l.up_type === 'device' ? l.up_id : null, l.down_type === 'device' ? l.down_id : null]).filter((x): x is number => x != null)
  const devNames = new Map<number, string>()
  if (devIds.length) {
    const { data: dn } = await db.from('network_devices').select('id, name').in('id', devIds)
    for (const x of (dn ?? []) as { id: number; name: string }[]) devNames.set(x.id, x.name)
  }
  d.connections = ls.map((l) => {
    const up = l.down_type === key.type && Number(l.down_id) === key.id
    const otherType = up ? l.up_type : l.down_type
    const otherId = Number(up ? l.up_id : l.down_id)
    const state = l.conflict ? 'review' : l.confidence === 'confirmed' ? 'confirmed' : l.confidence === 'inferred' ? 'possible' : 'unknown'
    const isPerson = (l.evidence ?? []).some((e) => e.source === 'person') || l.source === 'manual'
    return {
      linkId: l.id,
      other: { type: otherType, id: otherId, name: nameOf(otherType, otherId) ?? devNames.get(otherId) ?? 'Equipment' },
      direction: up ? 'upstream' : 'downstream',
      port: up ? l.down_port : l.up_port,
      otherPort: up ? l.up_port : l.down_port,
      medium: l.medium,
      state,
      stateLabel:
        state === 'review' ? 'Connection needs review'
        : state === 'confirmed' ? (isPerson ? 'Confirmed by you' : 'Confirmed connection')
        : state === 'possible' ? 'Possible connection'
        : 'Connection not yet known',
      evidence: (l.evidence ?? []).map((e) => ({
        label: e.source === 'neighbour' ? 'Equipment reported this connection' : e.source === 'bridge_host' ? 'Equipment was seen through this port' : e.source === 'person' ? 'Confirmed by you' : EVIDENCE_LABEL[e.source] ?? e.source,
        detail: e.detail, at: e.at,
      })),
      lastChecked: l.last_verified_at,
      conflictNote: l.conflict_note,
    }
  })

  // How ISPMan reaches it.
  const { data: paths } = await db
    .from('management_paths')
    .select('via_router_id, address, protocol, port, login_kind, last_success_at, last_error')
    .eq('company_id', companyId)
    .eq('end_type', key.type)
    .eq('end_id', key.id)
  const LOGIN: Record<string, string> = { router: 'Router login', olt: 'OLT login', radio: 'Saved radio login', radio_default: 'Company radio login', none: 'No login needed' }
  for (const p of (paths ?? []) as { via_router_id: number | null; address: string; protocol: string; port: number | null; login_kind: string; last_success_at: string | null; last_error: string | null }[]) {
    d.access.push({
      via: p.via_router_id ? routerName.get(p.via_router_id) ?? 'a router' : null,
      address: p.address + (p.port ? ':' + p.port : ''),
      protocol: PROTOCOL[p.protocol] ?? p.protocol,
      login: LOGIN[p.login_kind] ?? p.login_kind,
      lastSuccess: p.last_success_at,
      lastError: p.last_error,
    })
  }

  // Where it has been seen.
  const subjects = [key.type + ':' + key.id, ...(d.mac ? [macSubject(d.mac)] : [])]
  const { data: obs } = await db
    .from('network_observations')
    .select('source, seen_by_type, seen_by_id, place, first_seen, last_seen, times')
    .eq('company_id', companyId)
    .in('subject', subjects)
    .order('last_seen', { ascending: false })
    .limit(30)
  d.sightings = ((obs ?? []) as { source: string; seen_by_type: string; seen_by_id: number; place: string; first_seen: string; last_seen: string; times: number }[]).map((o) => ({
    how: HOW[o.source] ?? o.source,
    by: nameOf(o.seen_by_type, Number(o.seen_by_id)) ?? 'Equipment',
    where: o.place,
    first: o.first_seen,
    last: o.last_seen,
    times: o.times,
  }))

  // Its own help items, for the top of the panel.
  const linkSubjects = new Set(d.connections.map((c) => 'link:' + c.linkId))
  d.help = (await listHelpItems(companyId)).filter(
    (h) => h.subject === key.type + ':' + key.id || (d.mac && h.subject === macSubject(d.mac)) || linkSubjects.has(h.subject)
  )
  return d
}
