import 'server-only'

import type { PollTarget } from '@/lib/data/router-logins'
import { routerLoginFor } from '@/lib/data/router-logins'
import { normaliseUsername } from '@/lib/radius/format'
import { withRouter, type RouterOsSession } from '@/lib/routeros/api'
import { tenantClient } from '@/lib/supabase/tenant'

/**
 * Plan speeds, set on the router's own queues.
 *
 * WHY QUEUES AND NOT RADIUS. A MikroTik DHCP server asks RADIUS only when it
 * hands out a new address. On a renewal it says yes without asking, and it
 * has no Change-of-Authorization for DHCP, so a speed sent through RADIUS
 * reached the customer days later, whenever their device happened to start
 * over. Editing the queue that already limits the customer's address takes
 * effect at once and drops nothing.
 *
 * WHICH QUEUE. Many networks (WCN's among them) already have one simple queue
 * per address, "queue-177" with target 192.168.88.177/32, under a site queue
 * such as "Main". The customer's address comes from the router's own lease
 * for their MAC, and the queue is the one whose target is exactly that
 * address. Where an address has no queue, one is added beside the others,
 * under the same parent, named the same way, with the comment "ISPMan".
 *
 * WHAT IS NEVER TOUCHED. Customers without a plan, or whose plan has no speed;
 * queues for anything that is not a single address; dynamic queues; and every
 * other setting of a queue (only max-limit changes).
 *
 * MAX-LIMIT IS UPLOAD/DOWNLOAD as RouterOS writes it for a simple queue:
 * target-upload first.
 */

export type QueueChange = {
  customerId: number
  name: string
  mac: string
  address: string
  queue: string | null
  /** As RouterOS shows it, e.g. "15000000/15000000"; null for a queue to be added. */
  now: string | null
  want: string
  downMbps: number
  upMbps: number
}

export type QueuePlan = {
  router: string
  changes: QueueChange[]
  /** Already at their plan speed. */
  same: number
  /** Customers with a lease here but no plan speed: left as they are. */
  noPlan: number
}

const bits = (mbps: number) => String(Math.round(mbps * 1_000_000))

export function maxLimitFor(downMbps: number, upMbps: number): string {
  return bits(upMbps) + '/' + bits(downMbps)
}

/** "15000000/15000000" → numbers, so "15M/15M" and "15000000/15000000" compare equal. */
function limitBits(raw: string | undefined | null): [number, number] | null {
  if (!raw) return null
  const part = (s: string) => {
    const m = /^([\d.]+)([kKmMgG]?)$/.exec(s.trim())
    if (!m) return NaN
    const mult = { '': 1, k: 1e3, K: 1e3, m: 1e6, M: 1e6, g: 1e9, G: 1e9 }[m[2]] ?? 1
    return Math.round(Number(m[1]) * mult)
  }
  const [u, d] = raw.split('/')
  const a = part(u ?? '')
  const b = part(d ?? '')
  return Number.isFinite(a) && Number.isFinite(b) ? [a, b] : null
}

const sameLimit = (a: string | null | undefined, b: string) => {
  const x = limitBits(a)
  const y = limitBits(b)
  return !!x && !!y && x[0] === y[0] && x[1] === y[1]
}

type PlanCustomer = { id: number; name: string; mac: string; down: number | null; up: number | null }

/** Every customer of the company with a MAC, and their plan's speed. */
async function customersWithPlans(companyId: number): Promise<PlanCustomer[]> {
  const db = tenantClient()
  const { data: plans } = await db.from('service_plans').select('id, speed_down_mbps, speed_up_mbps').eq('company_id', companyId)
  const speed = new Map(
    ((plans ?? []) as { id: number; speed_down_mbps: number | null; speed_up_mbps: number | null }[]).map((p) => [
      p.id,
      { down: Number(p.speed_down_mbps) || null, up: Number(p.speed_up_mbps) || null },
    ])
  )
  const out: PlanCustomer[] = []
  for (let from = 0; ; from += 1000) {
    const { data } = await db
      .from('customers')
      .select('id, first_name, last_name, mac_address, service_plan_id')
      .eq('company_id', companyId)
      .order('id')
      .range(from, from + 999)
    for (const c of (data ?? []) as {
      id: number
      first_name: string | null
      last_name: string | null
      mac_address: string | null
      service_plan_id: number | null
    }[]) {
      if (!c.mac_address || !c.mac_address.trim()) continue
      let mac: string
      try {
        mac = normaliseUsername(c.mac_address)
      } catch {
        continue
      }
      const s = c.service_plan_id ? speed.get(c.service_plan_id) : undefined
      out.push({
        id: c.id,
        name: [c.first_name, c.last_name].filter(Boolean).join(' ').trim() || 'Customer #' + c.id,
        mac,
        down: s?.down ?? null,
        up: s?.up ?? null,
      })
    }
    if (!data || data.length < 1000) break
  }
  return out
}

const target = (router: PollTarget) => ({
  host: router.tunnelIp.split('/')[0],
  port: router.login.port,
  user: router.login.user,
  password: router.login.password,
})

type Queue = { id: string; name: string; target: string; parent: string; maxLimit: string }

async function readRouter(s: RouterOsSession) {
  const leases = await s.command('/ip/dhcp-server/lease/print', '=.proplist=address,active-address,mac-address,active-mac-address,status')
  const queues = (await s.command('/queue/simple/print', '=.proplist=.id,name,target,parent,max-limit,dynamic'))
    .filter((q) => q.dynamic !== 'true')
    .map<Queue>((q) => ({
      id: q['.id'] ?? '',
      name: q.name ?? '',
      target: (q.target ?? '').trim(),
      parent: q.parent ?? 'none',
      maxLimit: q['max-limit'] ?? '',
    }))
  const addressOf = new Map<string, string>()
  for (const l of leases) {
    const mac = (l['active-mac-address'] || l['mac-address'] || '').toUpperCase()
    const address = (l['active-address'] || l.address || '').trim()
    if (!mac || !address) continue
    // A bound lease wins over a waiting one for the same device.
    if (!addressOf.has(mac) || l.status === 'bound') addressOf.set(mac, address)
  }
  const byTarget = new Map<string, Queue>()
  for (const q of queues) {
    const t = q.target.split(',')
    if (t.length !== 1) continue
    const ip = t[0].replace(/\/32$/, '')
    if (/^\d+\.\d+\.\d+\.\d+$/.test(ip)) byTarget.set(ip, q)
  }
  return { addressOf, byTarget, queues }
}

/** The parent most per-address queues sit under, so a new one joins them. */
function usualParent(queues: Queue[]): string {
  const count = new Map<string, number>()
  for (const q of queues) {
    if (!/\/32$/.test(q.target) && !/^\d+\.\d+\.\d+\.\d+$/.test(q.target)) continue
    count.set(q.parent, (count.get(q.parent) ?? 0) + 1)
  }
  return [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'none'
}

/**
 * Works out, and with `apply` makes, every queue change on one router.
 * `only` limits it to these MACs (the router's test setting) or customers.
 */
export async function queueSpeeds(
  companyId: number,
  tunnelId: number,
  opts: { apply: boolean; onlyMacs?: string[]; onlyCustomers?: number[] }
): Promise<QueuePlan> {
  const router = await routerLoginFor(companyId, tunnelId)
  if (!router) throw new Error('ISPMan has no login on this router yet.')
  const customers = await customersWithPlans(companyId)
  const onlyMacs = new Set((opts.onlyMacs ?? []).map((m) => m.toUpperCase()))
  const onlyCustomers = new Set(opts.onlyCustomers ?? [])

  return withRouter(target(router), async (s) => {
    const { addressOf, byTarget, queues } = await readRouter(s)
    const parent = usualParent(queues)
    const changes: QueueChange[] = []
    let same = 0
    let noPlan = 0
    const taken = new Set(queues.map((q) => q.name))

    for (const c of customers) {
      if (onlyMacs.size && !onlyMacs.has(c.mac)) continue
      if (onlyCustomers.size && !onlyCustomers.has(c.id)) continue
      const address = addressOf.get(c.mac)
      if (!address) continue
      if (!c.down || !c.up) {
        noPlan += 1
        continue
      }
      const want = maxLimitFor(c.down, c.up)
      const q = byTarget.get(address)
      if (q && sameLimit(q.maxLimit, want)) {
        same += 1
        continue
      }
      changes.push({
        customerId: c.id,
        name: c.name,
        mac: c.mac,
        address,
        queue: q?.name ?? null,
        now: q?.maxLimit ?? null,
        want,
        downMbps: c.down,
        upMbps: c.up,
      })
    }

    if (opts.apply) {
      for (const ch of changes) {
        const q = byTarget.get(ch.address)
        if (q) {
          await s.command('/queue/simple/set', '=.id=' + q.id, '=max-limit=' + ch.want)
        } else {
          let name = 'queue-' + ch.address.split('.').pop()
          if (taken.has(name)) name = 'queue-' + ch.address
          taken.add(name)
          const words = [
            '/queue/simple/add',
            '=name=' + name,
            '=target=' + ch.address + '/32',
            '=max-limit=' + ch.want,
            '=comment=ISPMan',
          ]
          if (parent !== 'none') words.push('=parent=' + parent)
          await s.command(...words)
          ch.queue = name
        }
      }
    }
    return { router: router.name, changes, same, noPlan }
  })
}

/** "15000000/15000000" → "15 down / 15 up". */
export function limitWords(raw: string | null): string {
  const b = limitBits(raw)
  if (!b) return 'no queue'
  const m = (n: number) => (n % 1_000_000 === 0 ? String(n / 1_000_000) : (n / 1_000_000).toFixed(1))
  return m(b[1]) + ' down / ' + m(b[0]) + ' up'
}
