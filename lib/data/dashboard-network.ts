import 'server-only'

import { buildInventory } from '@/lib/network/inventory'
import { tenantClient } from '@/lib/supabase/tenant'

/**
 * THE NETWORK ON THE MAIN DASHBOARD (owner, 22 Dec 2026; designed with ChatGPT).
 *
 * Three tiles in the KPI grid's empty slots and a short "Network now" list of
 * what is wrong right now. Billing stays first; this answers "is the network
 * healthy, and what needs me".
 *
 * Everything here is read from what ISPMan already keeps (the inventory the
 * Sites page uses, the ONU list the OLT check saves every five minutes, the
 * usage poller's unusual-traffic flag, OLT backups). Nothing is read live from
 * equipment, so the dashboard stays as fast as before.
 */

export type NetTile = {
  label: string
  value: string
  hint: string
  tone: 'good' | 'warn' | 'bad' | 'none'
  href: string
}

export type NetIssue = {
  /** Lower is more urgent. */
  rank: number
  title: string
  detail: string
  href: string
  tone: 'bad' | 'warn'
}

export type NetworkSummary = {
  /** False when the company has no equipment in ISPMan: show nothing. */
  hasEquipment: boolean
  tiles: NetTile[]
  issues: NetIssue[]
}

const CORE = new Set(['router', 'olt', 'backhaul', 'switch'])

function ago(iso: string | null | undefined): string {
  if (!iso) return ''
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000))
  if (mins < 60) return mins + ' min'
  const h = Math.round(mins / 60)
  if (h < 48) return h + (h === 1 ? ' hour' : ' hours')
  return Math.round(h / 24) + ' days'
}

export async function getNetworkSummary(companyId: number): Promise<NetworkSummary> {
  const db = tenantClient()
  const [inv, onus, flood, backups, olts] = await Promise.all([
    buildInventory(companyId).catch(() => ({ rows: [], ready: false })),
    db.from('olt_onus').select('online').eq('company_id', companyId).limit(20000),
    db
      .from('usage_state')
      .select('customer_id, flood_alerted_at')
      .eq('company_id', companyId)
      .gt('flood_hits', 0)
      .not('flood_alerted_at', 'is', null)
      .gte('flood_alerted_at', new Date(Date.now() - 86_400_000).toISOString())
      .limit(10),
    db.from('olt_backups').select('olt_id, taken_at').eq('company_id', companyId).order('taken_at', { ascending: false }).limit(500),
    db.from('olts').select('id, name').eq('company_id', companyId),
  ])

  // Infrastructure only: a customer's own radio or router is not "the network".
  const infra = inv.rows.filter((r) => !r.customer && r.kind !== 'onu' && r.kind !== 'cpe')
  const hasEquipment = infra.length > 0
  if (!hasEquipment) return { hasEquipment, tiles: [], issues: [] }

  // A router added but never connected is waiting for setup, not broken:
  // amber, never red (ChatGPT review, 22 Dec 2026).
  const waiting = infra.filter((r) => r.neverSeen)
  const up = infra.filter((r) => r.status === 'up').length
  const down = infra.filter((r) => r.status === 'down' && !r.neverSeen)
  const unchecked = infra.filter((r) => r.status == null).length

  const tiles: NetTile[] = []
  tiles.push({
    label: 'Network Devices Online',
    value: up + ' / ' + infra.length,
    hint:
      down.length === 0 && unchecked === 0 && waiting.length === 0
        ? 'All equipment online'
        : [down.length ? down.length + ' offline' : '', waiting.length ? waiting.length + ' waiting for setup' : '', unchecked ? unchecked + ' not checked' : ''].filter(Boolean).join(' · '),
    tone: down.length ? 'bad' : unchecked || waiting.length ? 'warn' : 'good',
    href: '/dashboard/network/sites',
  })

  const onuRows = (onus.data ?? []) as { online: boolean }[]
  const radios = infra.filter((r) => r.kind === 'ap' || r.kind === 'radio' || r.kind === 'backhaul')
  if (onuRows.length) {
    const on = onuRows.filter((r) => r.online).length
    const off = onuRows.length - on
    tiles.push({
      label: 'ONUs Online',
      value: on + ' / ' + onuRows.length,
      // An ONU off is usually a customer's power or choice, not an outage, so
      // a few offline is amber, never red.
      hint: off ? off + ' offline' : 'All ONUs online',
      tone: off === 0 ? 'good' : 'warn',
      href: '/dashboard/network/olts',
    })
  } else if (radios.length) {
    const on = radios.filter((r) => r.status === 'up').length
    tiles.push({
      label: 'Radios Online',
      value: on + ' / ' + radios.length,
      hint: on === radios.length ? 'All access points and links online' : radios.length - on + ' not online',
      tone: radios.some((r) => r.status === 'down') ? 'bad' : on === radios.length ? 'good' : 'warn',
      href: '/dashboard/network/devices',
    })
  }

  const routers = infra.filter((r) => r.kind === 'router')
  if (routers.length) {
    const on = routers.filter((r) => r.status === 'up').length
    tiles.push({
      label: 'Routers Connected',
      value: on + ' / ' + routers.length,
      hint:
        on === routers.length
          ? 'All routers reachable'
          : [routers.filter((r) => r.status === 'down' && !r.neverSeen).length ? routers.filter((r) => r.status === 'down' && !r.neverSeen).length + ' not reachable' : '', routers.filter((r) => r.neverSeen).length ? routers.filter((r) => r.neverSeen).length + ' waiting for setup' : ''].filter(Boolean).join(' · '),
      tone: on === routers.length ? 'good' : routers.some((r) => r.status === 'down' && !r.neverSeen) ? 'bad' : 'warn',
      href: '/dashboard/network',
    })
  }

  // ---- Network now: what is wrong, most urgent first -------------------
  const issues: NetIssue[] = []
  for (const r of down) {
    const core = CORE.has(r.kind)
    issues.push({
      rank: core ? 1 : 3,
      title: (r.kind === 'olt' ? 'OLT' : r.kind === 'router' ? 'Router' : r.kind === 'backhaul' ? 'Backhaul' : r.kind === 'ap' ? 'Access point' : 'Device') + ' offline',
      detail: r.name + (r.statusSince ? ' · ' + ago(r.statusSince) : ''),
      href: r.href ?? '/dashboard/network/sites',
      tone: 'bad',
    })
  }

  const floods = (flood.data ?? []) as { customer_id: number | null; flood_alerted_at: string }[]
  const ids = floods.map((f) => f.customer_id).filter((v): v is number => typeof v === 'number')
  if (ids.length) {
    const { data: names } = await db.from('customers').select('id, first_name, last_name').in('id', ids)
    const byId = new Map(((names ?? []) as { id: number; first_name: string | null; last_name: string | null }[]).map((c) => [c.id, [c.first_name, c.last_name].filter(Boolean).join(' ')]))
    for (const f of floods) {
      if (!f.customer_id) continue
      issues.push({
        rank: 4,
        title: 'Unusual upload traffic',
        detail: (byId.get(f.customer_id) || 'Customer #' + f.customer_id) + ' · ' + ago(f.flood_alerted_at),
        href: '/dashboard/customers/' + f.customer_id + '?tab=network',
        tone: 'warn',
      })
    }
  }

  // A backup overdue only matters for an OLT that has been backed up before.
  const latest = new Map<number, string>()
  for (const b of (backups.data ?? []) as { olt_id: number; taken_at: string }[]) if (!latest.has(b.olt_id)) latest.set(b.olt_id, b.taken_at)
  const oltName = new Map(((olts.data ?? []) as { id: number; name: string }[]).map((o) => [o.id, o.name]))
  for (const [oltId, at] of latest) {
    if (Date.now() - new Date(at).getTime() > 2 * 86_400_000 && oltName.has(oltId)) {
      issues.push({
        rank: 5,
        title: 'OLT backup overdue',
        detail: oltName.get(oltId) + ' · last backup ' + ago(at) + ' ago',
        href: '/dashboard/network/olts/' + oltId + '?tab=tools',
        tone: 'warn',
      })
    }
  }

  for (const r of waiting) {
    issues.push({ rank: 6, title: 'Router waiting for setup', detail: r.name + ' · run its setup line', href: '/dashboard/network', tone: 'warn' })
  }

  issues.sort((a, b) => a.rank - b.rank)
  return { hasEquipment, tiles, issues }
}
