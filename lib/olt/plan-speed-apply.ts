import 'server-only'

import { logEvent } from '@/lib/audit'
import { listOlts, oltWithLogin } from '@/lib/data/olts'
import { oltRouterLogin as routerLoginFor } from '@/lib/olt/demo'
import { oltFeatures } from '@/lib/olt/features'
import { oltForwardPort } from '@/lib/olt/forward'
import { oltDriver } from '@/lib/olt'
import { onuSpeedSupport, planProfileNames } from '@/lib/olt/plan-speed'
import { tenantClient } from '@/lib/supabase/tenant'

/**
 * Plan speeds on the OLT, for companies that limit speed there (Ezmze, Scomm).
 *
 * WHO. A customer linked to an ONU (network_devices, kind onu) on an OLT whose
 * make ISPMan can change per ONU — ZTE today. Their ONU is put on the upload
 * and download profiles for their plan, "ISPMAN-U10M" and "ISPMAN-D25M",
 * created on the OLT the first time a plan needs them.
 *
 * WHEN. Only when a customer's plan changes, or a plan's speed does, and only
 * for those customers. Never a sweep of a whole OLT.
 */

export type OltSpeedRow = {
  customerId: number
  name: string
  onuId: string
  plan: string
  downMbps: number
  upMbps: number
  up: string
  down: string
}

/** One change at a time on any one OLT, shared with the OLT pages' own changes. */
export const oltBusy = new Set<number>()

/** The ONUs on one OLT linked to customers, with each customer's plan speed. */
export async function oltSpeedRows(companyId: number, oltId: number, customerIds?: number[]) {
  let q = tenantClient()
    .from('network_devices')
    .select('onu_ref, customer_id, customers(first_name, last_name, service_plan_id, service_plans!customers_service_plan_id_fkey(name, speed_down_mbps, speed_up_mbps))')
    .eq('company_id', companyId)
    .eq('olt_id', oltId)
    .eq('kind', 'onu')
    .not('customer_id', 'is', null)
    .limit(5000)
  if (customerIds?.length) q = q.in('customer_id', customerIds)
  const { data } = await q
  type L = {
    onu_ref: string | null
    customer_id: number
    customers: {
      first_name: string | null
      last_name: string | null
      service_plans: { name: string; speed_down_mbps: number; speed_up_mbps: number } | null
    } | null
  }
  const rows: OltSpeedRow[] = []
  let noPlan = 0
  for (const l of (data ?? []) as unknown as L[]) {
    const p = l.customers?.service_plans
    if (!l.onu_ref) continue
    if (!p || !(p.speed_down_mbps > 0) || !(p.speed_up_mbps > 0)) {
      noPlan += 1
      continue
    }
    const names = planProfileNames(p.speed_down_mbps, p.speed_up_mbps)
    rows.push({
      customerId: l.customer_id,
      name: [l.customers?.first_name, l.customers?.last_name].filter(Boolean).join(' ').trim() || 'Customer',
      onuId: l.onu_ref,
      plan: p.name,
      downMbps: p.speed_down_mbps,
      upMbps: p.speed_up_mbps,
      up: names.up,
      down: names.down,
    })
  }
  return { rows, noPlan }
}

export function missingProfiles(rows: OltSpeedRow[], have: { name: string; direction: 'up' | 'down' }[]) {
  const got = new Set(have.map((p) => p.direction + ':' + p.name))
  const out = new Map<string, { direction: 'up' | 'down'; name: string; mbps: number }>()
  for (const r of rows) {
    if (!got.has('up:' + r.up)) out.set('up:' + r.up, { direction: 'up', name: r.up, mbps: r.upMbps })
    if (!got.has('down:' + r.down)) out.set('down:' + r.down, { direction: 'down', name: r.down, mbps: r.downMbps })
  }
  return [...out.values()]
}

/**
 * Puts these customers' ONUs on their plan speed, on every OLT of the company
 * that can. Returns what it did; never throws for one OLT that does not answer.
 */
export async function applyOltSpeeds(
  companyId: number,
  customerIds: number[],
  by: string | null
): Promise<{ done: OltSpeedRow[]; failed: { name: string; error: string }[] }> {
  const done: OltSpeedRow[] = []
  const failed: { name: string; error: string }[] = []
  if (customerIds.length === 0) return { done, failed }

  const olts = (await listOlts(companyId)) ?? []
  for (const o of olts) {
    if (!onuSpeedSupport(o.brand).perOnu || !oltFeatures(o.brand).writes) continue
    const { rows } = await oltSpeedRows(companyId, o.id, customerIds)
    if (rows.length === 0) continue

    const found = await oltWithLogin(companyId, o.id)
    const router = found ? await routerLoginFor(companyId, found.olt.tunnelId) : null
    const driver = oltDriver(o.brand)
    if (!found || !router || !driver || !driver.planChange || !driver.runCommands) {
      for (const r of rows) failed.push({ name: r.name, error: 'ISPMan cannot reach ' + o.name + '.' })
      continue
    }
    const target = { host: router.tunnelIp, port: found.olt.forwardPort ?? oltForwardPort(found.olt.id) }

    // Wait briefly for a change someone else is making on this OLT.
    for (let i = 0; i < 30 && oltBusy.has(o.id); i += 1) await new Promise((r) => setTimeout(r, 2000))
    if (oltBusy.has(o.id)) {
      for (const r of rows) failed.push({ name: r.name, error: o.name + ' was busy with another change.' })
      continue
    }
    oltBusy.add(o.id)
    try {
      const info = await driver.inspect(target, found.login)
      for (const m of missingProfiles(rows, info.speedProfiles ?? [])) {
        const plan = await driver.planChange(target, found.login, { kind: 'speed-add', direction: m.direction, name: m.name, mbps: m.mbps })
        await driver.runCommands(target, found.login, plan.commands)
        await tenantClient().from('olt_changes').insert({
          company_id: companyId,
          olt_id: o.id,
          made_by: by,
          summary: plan.summary,
          commands: plan.commands,
          undo: plan.undo,
          undo_of: null,
        })
      }
      for (const r of rows) {
        try {
          await driver.onuAction(target, found.login, r.onuId, { kind: 'speed', up: r.up, down: r.down })
          done.push(r)
        } catch (err) {
          failed.push({ name: r.name, error: err instanceof Error ? err.message : String(err) })
        }
      }
    } catch (err) {
      for (const r of rows) failed.push({ name: r.name, error: err instanceof Error ? err.message : String(err) })
    } finally {
      oltBusy.delete(o.id)
    }
  }

  if (done.length) {
    await logEvent({
      type: 'onu_plan_speed',
      tag: '[olt]',
      details:
        'Plan speed set on ' + done.length + ' ONU(s): ' +
        done.map((x) => x.name + ' ' + x.downMbps + '/' + x.upMbps + ' Mbps').join(', ') + (by ? ' | by=' + by : ''),
    })
  }
  return { done, failed }
}
