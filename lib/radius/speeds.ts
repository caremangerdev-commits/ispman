import 'server-only'

import { radiusPool } from '@/lib/radius-db'
import { normaliseUsername, radiusIdentity } from '@/lib/radius/format'
import { tenantClient } from '@/lib/supabase/tenant'

/**
 * Plan speeds, sent to the routers through RADIUS.
 *
 * A customer's plan says 20 Mbps down, 5 up. On a router switched on for this
 * (Settings → Router tunnels → Plan speeds), ISPMan writes
 * `Mikrotik-Rate-Limit := "5M/20M"` for that customer in radreply. The router's
 * DHCP server, which already asks RADIUS before it gives out an address, turns
 * that into a queue for the customer's address — so the speed follows the
 * customer, not the address, and changes when the plan changes.
 *
 * WHEN A CHANGE REACHES THE ROUTER. MikroTik has no way to change a DHCP
 * customer's speed mid-lease from RADIUS (no CoA for DHCP — see lib/radius/coa.ts).
 * The new speed is used the next time the customer's device gets a fresh
 * lease. "Apply now" (applySpeedNow) hurries that along by removing the lease on
 * the router; the device keeps working on the router's own queue until it
 * renews, then comes back with the new speed.
 *
 * ORDER IS UPLOAD/DOWNLOAD. Mikrotik-Rate-Limit is rx/tx as the router sees the
 * customer: rx is what the customer sends (upload), tx what they receive.
 *
 * WHICH ROWS ARE OURS. radreply has no comment column, and a company may have
 * typed a rate there by hand (WCN has one). A row is treated as ISPMan's only
 * when its value is one of this company's plan rates; anything else is left
 * alone, in both directions.
 */

export const RATE_ATTRIBUTE = 'Mikrotik-Rate-Limit'

const amount = (mbps: number) =>
  Number.isInteger(mbps) ? mbps + 'M' : Math.max(1, Math.round(mbps * 1000)) + 'k'

/** "5M/20M" for 20 down, 5 up; null when either speed is missing. */
export function rateFor(downMbps: number | null | undefined, upMbps: number | null | undefined): string | null {
  const d = Number(downMbps)
  const u = Number(upMbps)
  if (!(d > 0) || !(u > 0)) return null
  return amount(u) + '/' + amount(d)
}

export type SpeedRouter = { tunnelId: number; name: string; nas: string; only: string[] }

const macList = (s: string | null | undefined) =>
  (s ?? '').split(',').map((x) => x.trim()).filter(Boolean).map(normaliseUsername)

/**
 * This company's routers that ISPMan can log in to. Every one of them follows
 * plan changes: there is no switch (owner, 13 Dec 2026).
 */
export async function speedRouters(companyId: number): Promise<SpeedRouter[]> {
  const { data, error } = await tenantClient()
    .from('router_tunnels')
    .select('id, name, tunnel_ip, plan_speeds_only')
    .eq('company_id', companyId)
    .not('api_secret', 'is', null)
    .is('revoked_at', null)
  if (error || !data) return []
  return (data as { id: number; name: string; tunnel_ip: string; plan_speeds_only: string | null }[]).map((r) => ({
    tunnelId: r.id,
    name: r.name,
    nas: String(r.tunnel_ip).split('/')[0],
    only: macList(r.plan_speeds_only),
  }))
}

type Cust = { id: number; mac: string; rate: string | null }

async function companyCustomers(companyId: number): Promise<{ customers: Cust[]; planRates: Set<string> }> {
  const db = tenantClient()
  const [{ data: plans }, customers] = await Promise.all([
    db.from('service_plans').select('id, speed_down_mbps, speed_up_mbps').eq('company_id', companyId),
    (async () => {
      const out: {
        id: number; mac_address: string | null; service_plan_id: number | null
        customer_type?: string | null; pppoe_username?: string | null
      }[] = []
      for (let from = 0; ; from += 1000) {
        const { data } = await db
          .from('customers')
          .select('id, mac_address, service_plan_id, customer_type, pppoe_username')
          .eq('company_id', companyId)
          .order('id')
          .range(from, from + 999)
        out.push(...((data ?? []) as typeof out))
        if (!data || data.length < 1000) break
      }
      return out
    })(),
  ])
  const byPlan = new Map<number, string | null>()
  const planRates = new Set<string>()
  for (const p of (plans ?? []) as { id: number; speed_down_mbps: number; speed_up_mbps: number }[]) {
    const r = rateFor(p.speed_down_mbps, p.speed_up_mbps)
    byPlan.set(p.id, r)
    if (r) planRates.add(r)
  }
  return {
    planRates,
    // `mac` is the RADIUS username: the login for a PPPoE customer or a
    // hotspot customer with one, otherwise the MAC (radiusIdentity's rule).
    customers: customers
      .map((c) => ({
        c,
        identity: radiusIdentity({
          customerType: c.customer_type ?? null,
          macAddress: c.mac_address,
          pppoeUsername: c.pppoe_username ?? null,
        }),
      }))
      .filter(({ identity }) => identity && identity.trim())
      .map(({ c, identity }) => ({
        id: c.id,
        mac: normaliseUsername(identity as string),
        rate: c.service_plan_id ? byPlan.get(c.service_plan_id) ?? null : null,
      })),
  }
}

/** The router each customer was last seen on: radacct's newest row, by NAS address. */
async function lastRouter(macs: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const pool = radiusPool()
  for (let i = 0; i < macs.length; i += 400) {
    const chunk = macs.slice(i, i + 400)
    const [rows] = await pool.query(
      'SELECT a.username, a.nasipaddress FROM radacct a JOIN (' +
        'SELECT MAX(radacctid) id FROM radacct WHERE username IN (?) GROUP BY username' +
        ') m ON m.id = a.radacctid',
      [chunk]
    )
    for (const r of rows as { username: string; nasipaddress: string }[]) out.set(r.username, r.nasipaddress)
  }
  return out
}

export type SpeedPlan = {
  /** Customers who would get (or keep) a speed from their plan. */
  sending: { mac: string; rate: string; customerId: number; router: string }[]
  /** On a switched-on router but with no plan: the router's own queue still limits them. */
  noPlan: number
}

/** What the switch means right now, without writing anything. */
export async function planSpeedsFor(companyId: number, routers?: SpeedRouter[]): Promise<SpeedPlan & { planRates: Set<string>; all: Cust[] }> {
  const on = routers ?? (await speedRouters(companyId))
  const { customers, planRates } = await companyCustomers(companyId)
  const sending: SpeedPlan['sending'] = []
  let noPlan = 0
  if (on.length && customers.length) {
    const seen = await lastRouter(customers.map((c) => c.mac))
    const byNas = new Map(on.map((r) => [r.nas, r]))
    for (const c of customers) {
      const router = byNas.get(seen.get(c.mac) ?? '')
      if (!router) continue
      if (router.only.length && !router.only.includes(c.mac)) continue
      if (c.rate) sending.push({ mac: c.mac, rate: c.rate, customerId: c.id, router: router.name })
      else noPlan += 1
    }
  }
  return { sending, noPlan, planRates, all: customers }
}

export type SyncResult = { written: number; removed: number; unchanged: number }

/**
 * Makes radreply match the switches: a row for every customer who should have
 * one, and ISPMan's own rows taken away from everyone else in this company.
 * Safe to run at any time and as often as wanted.
 */
export async function syncPlanSpeeds(companyId: number): Promise<SyncResult> {
  const { planRates, all } = await planSpeedsFor(companyId)
  // NO SPEEDS ARE SENT THROUGH RADIUS ANY MORE: they are set on the router's
  // queues (lib/network/queue-speeds.ts), which takes effect at once. A rate
  // here would only make the router add a second queue for the customer, in
  // front of theirs, at their next fresh address. So this now only takes
  // ISPMan's own rows back.
  const want = new Map<string, string>()
  const pool = radiusPool()
  const have = new Map<string, string>()
  const macs = all.map((c) => c.mac)
  for (let i = 0; i < macs.length; i += 400) {
    const [rows] = await pool.query(
      'SELECT username, value FROM radreply WHERE attribute = ? AND username IN (?)',
      [RATE_ATTRIBUTE, macs.slice(i, i + 400)]
    )
    for (const r of rows as { username: string; value: string }[]) have.set(r.username, r.value)
  }

  let written = 0
  let removed = 0
  let unchanged = 0
  for (const [mac, rate] of want) {
    const cur = have.get(mac)
    if (cur === rate) { unchanged += 1; continue }
    // A hand-typed rate that is not one of our plan rates is the company's
    // own: never overwritten.
    if (cur !== undefined && !planRates.has(cur)) { unchanged += 1; continue }
    await pool.query('DELETE FROM radreply WHERE username = ? AND attribute = ?', [mac, RATE_ATTRIBUTE])
    await pool.query('INSERT INTO radreply (username, attribute, op, value) VALUES (?, ?, ?, ?)', [mac, RATE_ATTRIBUTE, ':=', rate])
    written += 1
  }
  for (const [mac, cur] of have) {
    if (want.has(mac) || !planRates.has(cur)) continue
    await pool.query('DELETE FROM radreply WHERE username = ? AND attribute = ? AND value = ?', [mac, RATE_ATTRIBUTE, cur])
    removed += 1
  }
  return { written, removed, unchanged }
}

/**
 * For the places that change plans (a customer's plan, a plan's speed): sets
 * the new speeds on every router switched on. Never lets a router that does
 * not answer fail the save, and does not hold the save up: it carries on in
 * the background and writes what it did to the log.
 */
export async function syncPlanSpeedsQuietly(companyId: number, customerIds: number[], by: string | null = null): Promise<void> {
  // ONLY THE CUSTOMERS WHOSE PLAN CHANGED. Never a sweep of everyone: a queue
  // someone set by hand for a customer whose plan nobody touched stays as it is.
  if (customerIds.length === 0) return
  // ON THE OLT too, for a customer whose ONU sits on one that can limit speed
  // per ONU (ZTE): that is where companies such as Ezmze set speeds.
  void (async () => {
    try {
      const { applyOltSpeeds } = await import('@/lib/olt/plan-speed-apply')
      const r = await applyOltSpeeds(companyId, customerIds, by)
      for (const f of r.failed) console.error('[plan-speeds] OLT speed not set for ' + f.name + ': ' + f.error)
    } catch (err) {
      console.error('[plan-speeds] OLT speeds failed for company', companyId, err instanceof Error ? err.message : err)
    }
  })()
  try {
    const routers = await speedRouters(companyId)
    if (routers.length === 0) return
    const { queueSpeeds } = await import('@/lib/network/queue-speeds')
    void (async () => {
      for (const r of routers) {
        try {
          const done = await queueSpeeds(companyId, r.tunnelId, {
            apply: true,
            onlyCustomers: customerIds,
          })
          if (done.changes.length) {
            console.log(
              '[plan-speeds] ' + r.name + ': ' +
                done.changes.map((c) => c.name + ' ' + c.address + ' ' + c.downMbps + '/' + c.upMbps).join(', ')
            )
          }
        } catch (err) {
          console.error('[plan-speeds] could not set speeds on ' + r.name + ':', err instanceof Error ? err.message : err)
        }
      }
    })()
  } catch (err) {
    console.error('[plan-speeds] sync failed for company', companyId, err)
  }
}
