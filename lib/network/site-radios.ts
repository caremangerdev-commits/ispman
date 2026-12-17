import 'server-only'

import { matchStation } from '@/lib/network/radio-jobs'
import { tenantClient } from '@/lib/supabase/tenant'

/**
 * Who is on each access point, for the Sites page: how many radios are
 * connected, which customers they are, and so how many customers an offline
 * access point leaves without service.
 *
 * Read from the station list ISPMan last saved for each access point (the
 * radio survey, or SNMP's client count when there is no list). For an
 * offline access point that is the list from before it went down, which is
 * exactly who it is letting down.
 */
export type SiteCustomer = {
  customerId: number
  name: string
  apId: number
  apName: string
  signal: number | null
}

export type SiteRadios = {
  /** Device id → radios connected, and how many of them are customers'. */
  byDevice: Record<number, { connected: number; customers: number }>
  /** Site id → the customers on its access points. */
  bySite: Record<number, SiteCustomer[]>
}

type Row = {
  id: number
  kind: string
  name: string
  site_id: number | null
  ip: string | null
  mac: string | null
  customer_id: number | null
  survey: { stations?: { mac: string; ip: string | null; signal: number | null }[] } | null
  snmp: { clients?: number | null } | null
}

export async function siteRadios(companyId: number): Promise<SiteRadios> {
  const out: SiteRadios = { byDevice: {}, bySite: {} }
  const db = tenantClient()
  const all: Row[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db
      .from('network_devices')
      .select('id, kind, name, site_id, ip, mac, customer_id, survey, snmp')
      .eq('company_id', companyId)
      .order('id')
      .range(from, from + 999)
    if (error) return out
    all.push(...((data ?? []) as Row[]))
    if (!data || data.length < 1000) break
  }
  const withCustomer = all.filter((d) => d.customer_id != null)
  const seen = new Set<number>()
  const pending: { siteId: number; customerId: number; ap: Row; signal: number | null }[] = []

  for (const ap of all) {
    if (ap.kind !== 'ap' && ap.kind !== 'backhaul') continue
    const stations = ap.survey?.stations ?? []
    let customers = 0
    for (const st of stations) {
      const hit = matchStation(st, withCustomer, stations, ap.id)
      if (hit?.customer_id == null) continue
      customers += 1
      if (ap.site_id != null && !seen.has(hit.customer_id)) {
        seen.add(hit.customer_id)
        pending.push({ siteId: ap.site_id, customerId: hit.customer_id, ap, signal: st.signal ?? null })
      }
    }
    const connected = stations.length || Number(ap.snmp?.clients ?? 0) || 0
    if (connected || customers) out.byDevice[ap.id] = { connected, customers }
  }

  if (pending.length) {
    const names = new Map<number, string>()
    const ids = [...new Set(pending.map((p) => p.customerId))]
    for (let i = 0; i < ids.length; i += 200) {
      const { data } = await db
        .from('customers')
        .select('id, first_name, last_name')
        .eq('company_id', companyId)
        .in('id', ids.slice(i, i + 200))
      for (const c of (data ?? []) as { id: number; first_name: string | null; last_name: string | null }[]) {
        names.set(c.id, [c.first_name, c.last_name].filter(Boolean).join(' ') || 'Customer ' + c.id)
      }
    }
    for (const p of pending) {
      if (!names.has(p.customerId)) continue
      ;(out.bySite[p.siteId] ??= []).push({
        customerId: p.customerId,
        name: names.get(p.customerId)!,
        apId: p.ap.id,
        apName: p.ap.name,
        signal: p.signal,
      })
    }
    for (const list of Object.values(out.bySite)) list.sort((a, b) => a.name.localeCompare(b.name))
  }
  return out
}

/* ----------------------------------------------------------------------------
 * The access point a customer's radio is connected to
 * ------------------------------------------------------------------------- */

export type CustomerAccessPoint = {
  id: number
  name: string
  ip: string | null
  model: string | null
  site: string | null
  siteId: number | null
  status: string | null
  signal: number | null
  /** When that access point's list of connected radios was read. */
  readAt: string | null
}

/**
 * Found in the lists of connected radios ISPMan saved for each access point,
 * so it shows at once, without reaching any radio. Matched on the customer's
 * radio (its MAC first, then an IP no other radio on that access point has),
 * or on the MAC on the customer's account.
 */
export async function customerAccessPoint(
  companyId: number,
  customerId: number,
  accountMac: string | null,
  currentIp: string | null = null
): Promise<CustomerAccessPoint | null> {
  const db = tenantClient()
  const [{ data: own }, { data: aps }] = await Promise.all([
    db.from('network_devices').select('id, ip, mac').eq('company_id', companyId).eq('customer_id', customerId),
    db
      .from('network_devices')
      .select('id, kind, name, ip, model, site_id, status, survey')
      .eq('company_id', companyId)
      .in('kind', ['ap', 'backhaul'])
      .not('survey', 'is', null),
  ])
  const mine = ((own ?? []) as { id: number; ip: string | null; mac: string | null }[]).slice()
  if (accountMac) mine.push({ id: -1, ip: null, mac: accountMac })
  // The address on the customer's page: an access point lists it against the
  // radio the customer is behind.
  if (currentIp) mine.push({ id: -2, ip: currentIp, mac: null })
  if (!mine.length) return null

  type Ap = { id: number; kind: string; name: string; ip: string | null; model: string | null; site_id: number | null; status: string | null; survey: { at?: string; stations?: { mac: string; ip: string | null; signal: number | null }[] } }
  const list = ((aps ?? []) as Ap[]).sort((a, b) => Number(b.kind === 'ap') - Number(a.kind === 'ap'))
  for (const ap of list) {
    const stations = ap.survey?.stations ?? []
    const st = stations.find((x) => matchStation(x, mine, stations) != null)
    if (!st) continue
    let site: string | null = null
    if (ap.site_id != null) {
      const { data } = await db.from('network_sites').select('name').eq('id', ap.site_id).maybeSingle()
      site = (data as { name: string } | null)?.name ?? null
    }
    return {
      id: ap.id, name: ap.name, ip: ap.ip, model: ap.model, site, siteId: ap.site_id, status: ap.status,
      signal: st.signal ?? null, readAt: ap.survey?.at ?? null,
    }
  }
  return null
}
