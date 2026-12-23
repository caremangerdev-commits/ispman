import 'server-only'

import { tenantClient } from '@/lib/supabase/tenant'

/**
 * HOW ISPMAN KNOWS WHAT IT SHOWS (migration 0094, docs/network-upgrade.md).
 *
 * Every link carries the evidence for it and a confidence:
 *   confirmed  — a person drew it, or the device at the far end announced
 *                itself on that port;
 *   inferred   — worked out from tables (an address seen behind a port);
 *   unknown    — kept for completeness, nothing backs it now.
 *
 * Every sighting is an observation: what was seen, how, by whom, where, when
 * first and last. Repeated sightings move last_seen on; they do not pile up.
 */

export type Confidence = 'confirmed' | 'inferred' | 'unknown'

export type EvidenceSource =
  | 'person'
  | 'neighbour'
  | 'bridge_host'
  | 'arp'
  | 'dhcp'
  | 'route'
  | 'station'
  | 'onu'
  | 'snmp'
  | 'ping'
  | 'port_check'

export type Evidence = { source: EvidenceSource; detail: string; at: string }

/** Plain words for each source, for the link panel. */
export const EVIDENCE_LABEL: Record<EvidenceSource, string> = {
  person: 'Set by a person',
  neighbour: 'The device announced itself on this port',
  bridge_host: 'Its address was seen behind this port',
  arp: 'The router knows its address',
  dhcp: 'It got its address from this router',
  route: 'The router sends traffic for it this way',
  station: 'Listed as connected on the radio',
  onu: 'Listed on the OLT',
  snmp: 'Reported by the device',
  ping: 'Answered a ping',
  port_check: 'Answered on a management port',
}

/** The strongest source decides: a person or an announcement confirms; anything else infers. */
export function confidenceOf(evidence: Evidence[]): Confidence {
  if (evidence.length === 0) return 'unknown'
  return evidence.some((e) => e.source === 'person' || e.source === 'neighbour' || e.source === 'station' || e.source === 'onu')
    ? 'confirmed'
    : 'inferred'
}

/** One entry per source, newest kept, so a list never grows past the number of sources. */
export function mergeEvidence(had: Evidence[], add: Evidence[]): Evidence[] {
  const bySource = new Map<string, Evidence>()
  for (const e of [...had, ...add]) {
    const prev = bySource.get(e.source)
    if (!prev || prev.at < e.at) bySource.set(e.source, e)
  }
  return [...bySource.values()].sort((a, b) => (a.at < b.at ? 1 : -1))
}

export type Observation = {
  subject: string
  source: EvidenceSource
  seenByType?: 'router' | 'olt' | 'device'
  seenById?: number
  place?: string
  data?: Record<string, unknown>
}

export const macSubject = (mac: string) => 'mac:' + mac.toUpperCase()

/**
 * Records sightings. Never throws: observations are history, and a page or a
 * discovery pass must not fail because one could not be written (for
 * instance before migration 0094).
 */
export async function observe(companyId: number, rows: Observation[]): Promise<number> {
  if (rows.length === 0) return 0
  let saved = 0
  for (let i = 0; i < rows.length; i += 500) {
    const chunk = rows.slice(i, i + 500).map((r) => ({
      company_id: companyId,
      subject: r.subject,
      source: r.source,
      seen_by_type: r.seenByType ?? 'router',
      seen_by_id: r.seenById ?? 0,
      place: r.place ?? '',
      data: r.data ?? {},
    }))
    const { data, error } = await tenantClient().rpc('observe', { rows: chunk })
    if (error) return saved
    saved += Number(data ?? 0)
  }
  return saved
}

/** The sightings of one thing, newest first. */
export async function observationsOf(companyId: number, subjects: string[], limit = 50) {
  if (subjects.length === 0) return []
  const { data, error } = await tenantClient()
    .from('network_observations')
    .select('subject, source, seen_by_type, seen_by_id, place, data, first_seen, last_seen, times')
    .eq('company_id', companyId)
    .in('subject', subjects)
    .order('last_seen', { ascending: false })
    .limit(limit)
  return error ? [] : (data ?? [])
}
