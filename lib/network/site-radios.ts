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
