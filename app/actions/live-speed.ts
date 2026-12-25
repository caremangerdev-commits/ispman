'use server'

import { routerLoginFor } from '@/lib/data/router-logins'
import { isDemoCompany } from '@/lib/demo'
import { can } from '@/lib/permissions'
import { withRouter } from '@/lib/routeros/api'
import { getSession } from '@/lib/session'
import { tenantClient } from '@/lib/supabase/tenant'

/**
 * What a customer is using right now, read from their own queue on the router.
 *
 * WHICH QUEUE. The usage poller already worked out which router and queue are
 * this customer's (usage_state: tunnel and target, matched through the
 * router's lease for their MAC). Nothing is guessed here: a customer with no
 * matched queue gets `none`.
 *
 * ONE LOGIN PER CALL, SEVERAL READINGS. Each call reads the queue a few times,
 * a second or two apart, inside one router session, so the page can draw a
 * moving line without logging in to the router every two seconds.
 *
 * RouterOS writes a simple queue's rate and max-limit as upload/download
 * (target-upload first).
 */

export type SpeedSample = { at: number; down: number; up: number }

export type LiveSpeedResult =
  | { ok: true; samples: SpeedSample[]; limitDown: number | null; limitUp: number | null; router: string }
  | { ok: false; reason: 'none' | 'error'; error?: string }

function pair(raw: string | undefined): [number, number] | null {
  if (!raw) return null
  const part = (s: string) => {
    const m = /^([\d.]+)([kKmMgG]?)$/.exec(s.trim())
    if (!m) return NaN
    const mult = { '': 1, k: 1e3, K: 1e3, m: 1e6, M: 1e6, g: 1e9, G: 1e9 }[m[2]] ?? 1
    return Number(m[1]) * mult
  }
  const [u, d] = raw.split('/')
  const up = part(u ?? '')
  const down = part(d ?? '')
  return Number.isFinite(up) && Number.isFinite(down) ? [up, down] : null
}

export async function customerLiveSpeed(customerId: number, readings = 5): Promise<LiveSpeedResult> {
  const session = await getSession()
  if (!can(session.profile.role, 'view_customer_tech_info')) {
    return { ok: false, reason: 'error', error: 'You do not have permission to see this.' }
  }
  const companyId = session.company.id

  // The demo company has no router to ask: a believable reading instead,
  // moving a little each time, under a 25/5 Mbps plan.
  if (await isDemoCompany(companyId)) {
    const now = Date.now()
    const seed = Number(customerId) % 7
    const samples: SpeedSample[] = Array.from({ length: Math.max(1, Math.min(8, Math.round(readings))) }, (_, i) => ({
      at: now + i * 1500,
      down: Math.round((4 + seed + Math.random() * 9) * 1e6),
      up: Math.round((0.6 + Math.random() * 1.8) * 1e6),
    }))
    await new Promise((r) => setTimeout(r, 1200))
    // The demo router enforces the customer's own plan.
    const { data: plan } = await tenantClient()
      .from('customers')
      .select('service_plans!customers_service_plan_id_fkey(speed_down_mbps, speed_up_mbps)')
      .eq('company_id', companyId)
      .eq('id', Number(customerId))
      .maybeSingle()
    const sp = (plan as { service_plans?: { speed_down_mbps: number | null; speed_up_mbps: number | null } | null } | null)?.service_plans
    return { ok: true, samples, limitDown: (sp?.speed_down_mbps ?? 25) * 1e6, limitUp: (sp?.speed_up_mbps ?? 5) * 1e6, router: 'Core router' }
  }

  const { data, error } = await tenantClient()
    .from('usage_state')
    .select('tunnel_id, target, last_seen')
    .eq('company_id', companyId)
    .eq('customer_id', Number(customerId))
    .order('last_seen', { ascending: false })
    .limit(1)
  if (error || !data?.length) return { ok: false, reason: 'none' }
  const row = data[0] as { tunnel_id: number; target: string }

  const router = await routerLoginFor(companyId, row.tunnel_id)
  if (!router) return { ok: false, reason: 'none' }

  const count = Math.max(1, Math.min(8, Math.round(readings)))
  try {
    return await withRouter(
      {
        host: router.tunnelIp.split('/')[0],
        port: router.login.port,
        user: router.login.user,
        password: router.login.password,
      },
      async (s) => {
        const samples: SpeedSample[] = []
        let limit: [number, number] | null = null
        for (let i = 0; i < count; i++) {
          if (i) await new Promise((r) => setTimeout(r, 1500))
          const rows = await s.command('/queue/simple/print', '=.proplist=rate,max-limit', '?target=' + row.target)
          const q = rows[0]
          if (!q) break
          const rate = pair(q.rate)
          limit = pair(q['max-limit']) ?? limit
          if (rate) samples.push({ at: Date.now(), up: rate[0], down: rate[1] })
        }
        if (!samples.length) return { ok: false as const, reason: 'none' as const }
        return {
          ok: true as const,
          samples,
          limitDown: limit && limit[1] > 0 ? limit[1] : null,
          limitUp: limit && limit[0] > 0 ? limit[0] : null,
          router: router.name,
        }
      }
    )
  } catch (err) {
    return { ok: false, reason: 'error', error: err instanceof Error ? err.message : String(err) }
  }
}
