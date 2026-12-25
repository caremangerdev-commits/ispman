import 'server-only'

import { pollTargetsAllCompanies, routerLoginFor, type PollTarget } from '@/lib/data/router-logins'
import { withRouter, type RouterOsSession } from '@/lib/routeros/api'
import { tenantClient } from '@/lib/supabase/tenant'

/**
 * IS THIS CUSTOMER CONNECTED RIGHT NOW? Asked of the router itself.
 *
 * Why: the customer page used to say Online when the newest RADIUS login had
 * no "ended" record. Measured 25 Dec 2026 across all companies: several
 * routers never send "ended", and almost none send "still connected" updates,
 * so a router reboot or power cut left customers showing Online for days.
 *
 * What counts as connected:
 *   PPPoE    an active session under their username;
 *   Hotspot  an active hotspot user with their name or MAC;
 *   DHCP     their MAC holds an address AND the router can reach it now: a
 *            fresh ARP entry, or it answers two pings from the router. A lease
 *            alone is not proof: it lasts days after the customer has gone.
 *
 * Reads only. The router the usage poller last matched them to is asked
 * first; the company's other routers only if that one does not have them.
 */

export type LiveSession =
  | { state: 'online'; router: string; address: string | null; uptime: string | null; how: 'pppoe' | 'hotspot' | 'arp' | 'ping'; checkedAt: string }
  | { state: 'offline'; routers: number; checkedAt: string; leaseOnly?: { router: string; address: string } }
  | { state: 'unknown'; reason: string; checkedAt: string }

type Who = { type: 'dhcp' | 'pppoe' | 'hotspot'; mac: string | null; username: string | null }

const target = (r: PollTarget) => ({
  host: r.tunnelIp.split('/')[0],
  port: r.login.port,
  user: r.login.user,
  password: r.login.password,
  timeoutMs: 6000,
})

/** RouterOS "1d2h3m4s" to "1 day 2 hours" (the two biggest parts). */
export function readableUptime(text: string | undefined | null): string | null {
  if (!text) return null
  const names: Record<string, string> = { w: 'week', d: 'day', h: 'hour', m: 'minute', s: 'second' }
  const parts = [...text.matchAll(/(\d+)([wdhms])/g)].filter(([, n]) => Number(n) > 0).slice(0, 2)
  if (!parts.length) return null
  return parts.map(([, n, u]) => n + ' ' + names[u] + (Number(n) === 1 ? '' : 's')).join(' ')
}

type Found = Omit<Extract<LiveSession, { state: 'online' }>, 'checkedAt' | 'router'> | { lease: string } | null

async function lookOn(s: RouterOsSession, who: Who): Promise<Found> {
  const mac = who.mac?.trim().toUpperCase() ?? null
  if (who.type === 'pppoe' && who.username) {
    const rows = await s.command('/ppp/active/print', '?name=' + who.username, '=.proplist=address,uptime')
    if (rows[0]) return { state: 'online', address: rows[0].address ?? null, uptime: readableUptime(rows[0].uptime), how: 'pppoe' }
    return null
  }
  if (who.type === 'hotspot') {
    const rows = await s.command('/ip/hotspot/active/print', '=.proplist=user,mac-address,address,uptime').catch(() => [])
    const hit = rows.find((r) => (who.username && r.user === who.username) || (mac && (r['mac-address'] ?? '').toUpperCase() === mac))
    if (hit) return { state: 'online', address: hit.address ?? null, uptime: readableUptime(hit.uptime), how: 'hotspot' }
    // A hotspot customer may also be known only by a lease: fall through to DHCP.
  }
  if (!mac) return null
  const leases = (await s.command('/ip/dhcp-server/lease/print', '=.proplist=address,active-address,mac-address,active-mac-address,status'))
    .filter((l) => (l['active-mac-address'] || l['mac-address'] || '').toUpperCase() === mac && (l.status ?? '') === 'bound')
  const address = (leases[0]?.['active-address'] || leases[0]?.address || '').trim()
  if (!address) return null
  // Reachable now? A fresh ARP entry first, two pings if not.
  const arp = await s.command('/ip/arp/print', '?address=' + address, '=.proplist=mac-address,status,complete').catch(() => [])
  const a = arp.find((x) => (x['mac-address'] ?? '').toUpperCase() === mac)
  const st = (a?.status ?? '').toLowerCase()
  if (a && (st === 'reachable' || st === 'delay' || st === 'probe')) return { state: 'online', address, uptime: null, how: 'arp' }
  const ping = await s.command('/ping', '=address=' + address, '=count=2', '=interval=0.4').catch(() => [])
  if (ping.some((p) => Number(p.received ?? 0) > 0 || (p.time ?? '') !== '')) return { state: 'online', address, uptime: null, how: 'ping' }
  return { lease: address }
}

export async function liveSession(companyId: number, customerId: number, who: Who): Promise<LiveSession> {
  const checkedAt = new Date().toISOString()
  if (who.type === 'pppoe' ? !who.username : !who.mac && !who.username) {
    return { state: 'unknown', reason: 'No MAC address or login on record to look for.', checkedAt }
  }
  // Their router first (as the usage poller matched it), then the rest.
  const { data: last } = await tenantClient()
    .from('usage_state')
    .select('tunnel_id')
    .eq('company_id', companyId)
    .eq('customer_id', Number(customerId))
    .order('last_seen', { ascending: false })
    .limit(1)
  const firstId = (last?.[0] as { tunnel_id: number } | undefined)?.tunnel_id
  const all = (await pollTargetsAllCompanies()).targets.filter((t) => t.companyId === companyId)
  const first = firstId != null ? all.find((t) => t.tunnelId === firstId) ?? (await routerLoginFor(companyId, firstId)) : null
  const rest = all.filter((t) => t.tunnelId !== firstId)
  if (!first && !rest.length) return { state: 'unknown', reason: 'No router of yours is connected to ISPMan.', checkedAt }

  let reached = 0
  let lease: { router: string; address: string } | undefined
  const ask = async (r: PollTarget) => {
    try {
      const got = await withRouter(target(r), (s) => lookOn(s, who))
      reached += 1
      if (got && 'state' in got) return { ...got, router: r.name, checkedAt } as LiveSession
      if (got && 'lease' in got) lease ??= { router: r.name, address: got.lease }
    } catch {
      // Unreachable: counted as not asked.
    }
    return null
  }
  if (first) {
    const hit = await ask(first)
    if (hit) return hit
  }
  const hits = (await Promise.all(rest.map(ask))).filter(Boolean) as LiveSession[]
  if (hits[0]) return hits[0]
  if (!reached) return { state: 'unknown', reason: 'Their router could not be reached just now.', checkedAt }
  return { state: 'offline', routers: reached, checkedAt, leaseOnly: lease }
}
