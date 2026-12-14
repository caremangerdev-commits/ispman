'use server'

import { logEvent } from '@/lib/audit'
import { routerLoginFor } from '@/lib/data/router-logins'
import { queueSpeeds, type QueueChange } from '@/lib/network/queue-speeds'
import { normaliseUsername } from '@/lib/radius/format'
import { syncPlanSpeeds } from '@/lib/radius/speeds'
import { can } from '@/lib/permissions'
import { getSession } from '@/lib/session'
import { tenantClient } from '@/lib/supabase/tenant'

/** "Plan speeds", per router, set on the router's queues. See lib/network/queue-speeds.ts. */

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
      /** Queues that switching on (or "Set speeds now") would change, and to what. */
      changes: QueueChange[]
      /** Customers whose queue is already at their plan speed. */
      same: number
      /** Customers on this router with no plan speed: left as they are. */
      noPlan: number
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

const onlyOf = (s: string | null | undefined) =>
  (s ?? '').split(',').map((x) => x.trim()).filter(Boolean)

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
    const only = row.plan_speeds ? onlyOf(row.plan_speeds_only).map(normaliseUsername) : []
    const plan = await queueSpeeds(session.company.id, tunnelId, { apply: false, onlyMacs: only })
    return {
      ok: true,
      name: router.name,
      on: row.plan_speeds,
      only: onlyOf(row.plan_speeds_only),
      changes: plan.changes,
      same: plan.same,
      noPlan: plan.noPlan,
    }
  } catch (err) {
    return { ok: false, error: 'Could not read ' + router.name + ': ' + (err instanceof Error ? err.message : String(err)) }
  }
}

export type SpeedsResult = { ok: true; message: string } | { ok: false; error: string }

/**
 * Switches plan speeds on or off for one router. On sets every customer's
 * queue to their plan speed there and then (or only the test device's).
 * Off stops ISPMan changing queues; the queues keep the speeds they have.
 */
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

  const { error } = await tenantClient()
    .from('router_tunnels')
    .update({ plan_speeds: input.on, plan_speeds_only: input.on ? only : null })
    .eq('company_id', session.company.id)
    .eq('id', input.tunnelId)
  if (error) return { ok: false, error: 'Could not save the switch: ' + error.message }

  // Speeds sent the old way, through RADIUS, are taken back either way: they
  // would add a second queue in front of the customer's own.
  await syncPlanSpeeds(session.company.id).catch(() => null)

  let changed = 0
  if (input.on) {
    try {
      const done = await queueSpeeds(session.company.id, input.tunnelId, { apply: true, onlyMacs: only ? [only] : [] })
      changed = done.changes.length
    } catch (err) {
      return { ok: false, error: 'Switched on, but the speeds could not be set: ' + (err instanceof Error ? err.message : String(err)) }
    }
  }

  await logEvent({
    type: 'router_plan_speeds',
    tag: '[network]',
    details:
      'Plan speeds ' + (input.on ? (only ? 'on (test: ' + only + ')' : 'on') : 'off') + ' on ' + router.name +
      (input.on ? ': ' + changed + ' queue(s) set' : '') + ' | by=' + session.profile.email,
  })

  const msg = input.on
    ? (only ? 'On for ' + only + ' only. ' : 'On for every customer with a plan on this router. ') +
      changed + ' queue' + (changed === 1 ? '' : 's') + ' set to the plan speed, in effect now. ' +
      'From now on a plan change takes effect as soon as it is saved.'
    : 'Off. ISPMan no longer changes speeds on this router; each queue keeps the speed it has now.'
  return { ok: true, message: msg }
}

/** Sets the speeds now, for a router already switched on: the same as switching on again. */
export async function applyPlanSpeedsNow(tunnelId: number): Promise<SpeedsResult> {
  const session = await manager()
  if (!session) return { ok: false, error: 'You do not have permission to change routers.' }
  const row = await readRow(session.company.id, tunnelId)
  if (!row?.plan_speeds) return { ok: false, error: 'Switch plan speeds on for this router first.' }
  try {
    const only = onlyOf(row.plan_speeds_only).map(normaliseUsername)
    const done = await queueSpeeds(session.company.id, tunnelId, { apply: true, onlyMacs: only })
    await logEvent({
      type: 'router_plan_speeds',
      tag: '[network]',
      details: 'Plan speeds set now on ' + done.router + ': ' + done.changes.length + ' queue(s) | by=' + session.profile.email,
    })
    return { ok: true, message: done.changes.length + ' queue' + (done.changes.length === 1 ? '' : 's') + ' set. Every customer here is now at their plan speed.' }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}
