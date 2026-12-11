'use server'

import { logEvent } from '@/lib/audit'
import { routerLoginFor, type PollTarget } from '@/lib/data/router-logins'
import { normaliseUsername } from '@/lib/radius/format'
import { planSpeedsFor, syncPlanSpeeds, type SpeedRouter } from '@/lib/radius/speeds'
import { can } from '@/lib/permissions'
import { withRouter } from '@/lib/routeros/api'
import { getSession } from '@/lib/session'
import { tenantClient } from '@/lib/supabase/tenant'

/** "Plan speeds", per router. See lib/radius/speeds.ts. */

async function manager() {
  const session = await getSession()
  return can(session.profile.role, 'manage_router_tunnels') ? session : null
}

export type SpeedsView =
  | {
      ok: true
      name: string
      on: boolean
      only: string[]
      /** Customers on this router who get their plan's speed (or would, once on). */
      sending: { mac: string; rate: string; customerId: number }[]
      noPlan: number
      /** The DHCP server's parent queue on the router, so the site total still applies. */
      parentQueue: string | null
    }
  | { ok: false; error: string; noLogin?: boolean; noColumn?: boolean }

async function readRow(companyId: number, tunnelId: number) {
  const { data, error } = await tenantClient()
    .from('router_tunnels')
    .select('plan_speeds, plan_speeds_only')
    .eq('company_id', companyId)
    .eq('id', tunnelId)
    .maybeSingle()
  if (error) return null
  return data as { plan_speeds: boolean; plan_speeds_only: string | null } | null
}

const target = (router: PollTarget) => ({
  host: router.tunnelIp.split('/')[0],
  port: router.login.port,
  user: router.login.user,
  password: router.login.password,
})

const onlyOf = (s: string | null | undefined) =>
  (s ?? '').split(',').map((x) => x.trim()).filter(Boolean)

/**
 * Reads the DHCP server(s) that ask RADIUS, and the queue the customer queues
 * should sit under. A dynamic queue made from a RADIUS rate is placed FIRST in
 * the queue list, ahead of a site-wide queue such as WCN's "Main", which would
 * take those customers out of the site total. Making it a child of that queue
 * keeps them inside it.
 */
async function dhcpQueues(router: PollTarget) {
  return withRouter(target(router), async (s) => {
    const servers = (await s.command('/ip/dhcp-server/print', '=.proplist=.id,name,use-radius,parent-queue'))
      .filter((r) => r['use-radius'] === 'yes' || r['use-radius'] === 'true')
    const networks = (await s.command('/ip/dhcp-server/network/print', '=.proplist=address')).map((r) => r.address)
    const queues = await s.command('/queue/simple/print', '=.proplist=.id,name,target,parent,dynamic')
    const site = queues.find(
      (q) => q.dynamic !== 'true' && (q.parent ?? 'none') === 'none' && networks.includes((q.target ?? '').split(',')[0])
    )
    return { servers, site: site?.name ?? null }
  })
}

export async function loadPlanSpeeds(tunnelId: number): Promise<SpeedsView> {
  const session = await manager()
  if (!session) return { ok: false, error: 'You do not have permission to change routers.' }
  const router = await routerLoginFor(session.company.id, tunnelId)
  if (!router) {
    return {
      ok: false,
      noLogin: true,
      error: 'ISPMan has no login on this router yet. Run its setup command (Get setup command) first, then come back.',
    }
  }
  const row = await readRow(session.company.id, tunnelId)
  if (!row) return { ok: false, noColumn: true, error: 'Plan speeds need database update 0079. Ask the platform operator to run it.' }
  try {
    const nas = router.tunnelIp.split('/')[0]
    // Shown as if switched on (whole router), so the numbers say what turning
    // it on would do.
    const preview: SpeedRouter = { tunnelId, name: router.name, nas, only: onlyOf(row.plan_speeds_only).map(normaliseUsername) }
    const plan = await planSpeedsFor(session.company.id, [row.plan_speeds ? preview : { ...preview, only: [] }])
    const q = await dhcpQueues(router).catch(() => null)
    return {
      ok: true,
      name: router.name,
      on: row.plan_speeds,
      only: onlyOf(row.plan_speeds_only),
      sending: plan.sending.map(({ mac, rate, customerId }) => ({ mac, rate, customerId })),
      noPlan: plan.noPlan,
      parentQueue: q ? (q.servers.map((x) => x['parent-queue']).find((p) => p && p !== 'none') ?? null) : null,
    }
  } catch (err) {
    return { ok: false, error: 'Could not read ' + router.name + ': ' + (err instanceof Error ? err.message : String(err)) }
  }
}

export type SpeedsResult = { ok: true; message: string } | { ok: false; error: string }

export async function setPlanSpeeds(input: { tunnelId: number; on: boolean; testMac: string | null }): Promise<SpeedsResult> {
  const session = await manager()
  if (!session) return { ok: false, error: 'You do not have permission to change routers.' }
  const router = await routerLoginFor(session.company.id, input.tunnelId)
  if (!router) return { ok: false, error: 'ISPMan has no login on this router yet.' }

  let only: string | null = null
  const test = (input.testMac ?? '').trim()
  if (input.on && test) {
    if (!/^([0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}$/.test(test)) {
      return { ok: false, error: 'The test device is a MAC address, like AA:BB:CC:DD:EE:FF.' }
    }
    only = normaliseUsername(test)
  }

  const notes: string[] = []
  if (input.on) {
    // Keep the customer queues inside the site total before any speed is sent.
    try {
      await withRouter(target(router), async (s) => {
        const servers = (await s.command('/ip/dhcp-server/print', '=.proplist=.id,name,use-radius,parent-queue'))
          .filter((r) => r['use-radius'] === 'yes' || r['use-radius'] === 'true')
        if (!servers.length) {
          throw new Error('No DHCP server on this router asks RADIUS (use-radius), so it would never receive a speed.')
        }
        const networks = (await s.command('/ip/dhcp-server/network/print', '=.proplist=address')).map((r) => r.address)
        const queues = await s.command('/queue/simple/print', '=.proplist=.id,name,target,parent,dynamic')
        const site = queues.find(
          (q) => q.dynamic !== 'true' && (q.parent ?? 'none') === 'none' && networks.includes((q.target ?? '').split(',')[0])
        )
        for (const sv of servers) {
          if (site && (sv['parent-queue'] ?? 'none') === 'none') {
            await s.command('/ip/dhcp-server/set', '=.id=' + sv['.id'], '=parent-queue=' + site.name)
            notes.push('Customer speeds on ' + sv.name + ' now sit inside the "' + site.name + '" total.')
          }
        }
      })
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  const { error } = await tenantClient()
    .from('router_tunnels')
    .update({ plan_speeds: input.on, plan_speeds_only: input.on ? only : null })
    .eq('company_id', session.company.id)
    .eq('id', input.tunnelId)
  if (error) return { ok: false, error: 'Could not save the switch: ' + error.message }

  let sync
  try {
    sync = await syncPlanSpeeds(session.company.id)
  } catch (err) {
    return { ok: false, error: 'Saved, but the speeds could not be written to RADIUS: ' + (err instanceof Error ? err.message : String(err)) }
  }

  await logEvent({
    type: 'router_plan_speeds',
    tag: '[network]',
    details:
      'Plan speeds ' + (input.on ? (only ? 'on (test: ' + only + ')' : 'on') : 'off') + ' on ' + router.name +
      ': ' + sync.written + ' sent, ' + sync.removed + ' taken back | by=' + session.profile.email,
  })

  const msg = input.on
    ? (only ? 'On for ' + only + ' only. ' : 'On for every customer with a plan on this router. ') +
      sync.written + ' speed' + (sync.written === 1 ? '' : 's') + ' sent. Each takes effect when that device next gets a fresh address; use "Apply now" to hurry one.'
    : 'Off. ' + sync.removed + ' speed' + (sync.removed === 1 ? '' : 's') + ' taken back; those customers fall back to the router\'s own queues at their next fresh address.'
  return { ok: true, message: [msg, ...notes].join(' ') }
}

/**
 * Makes one customer pick up their new speed sooner: removes their address
 * lease on the router. Their device keeps working (on the router's own queue)
 * until its next renewal, which the router refuses, so it asks again from the
 * start — and that request goes to RADIUS and comes back with the plan speed.
 */
export async function applySpeedNow(input: { tunnelId: number; mac: string }): Promise<SpeedsResult> {
  const session = await manager()
  if (!session) return { ok: false, error: 'You do not have permission to change routers.' }
  const router = await routerLoginFor(session.company.id, input.tunnelId)
  if (!router) return { ok: false, error: 'ISPMan has no login on this router yet.' }
  let mac: string
  try {
    mac = normaliseUsername(input.mac)
  } catch {
    return { ok: false, error: 'That is not a MAC address.' }
  }
  try {
    const removed = await withRouter(target(router), async (s) => {
      const leases = await s.command('/ip/dhcp-server/lease/print', '?mac-address=' + mac, '=.proplist=.id,dynamic,radius')
      let n = 0
      for (const l of leases) {
        // Only addresses the server handed out itself; a static lease typed in
        // on the router is someone's deliberate setup.
        if (l.dynamic === 'true' || l.radius === 'true') {
          await s.command('/ip/dhcp-server/lease/remove', '=.id=' + l['.id'])
          n += 1
        }
      }
      return n
    })
    await logEvent({
      type: 'router_plan_speed_apply',
      tag: '[network]',
      details: 'Plan speed applied now for ' + mac + ' on ' + router.name + ' (' + removed + ' lease released) | by=' + session.profile.email,
    })
    return removed
      ? { ok: true, message: mac + ': address released. The new speed starts when the device next renews, within about half its lease time.' }
      : { ok: true, message: mac + ' has no address on this router right now. It gets the new speed when it next connects.' }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}
