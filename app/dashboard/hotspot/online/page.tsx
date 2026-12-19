import type { Metadata } from 'next'
import Link from 'next/link'

import { listRouterTunnels } from '@/lib/data/tunnels'
import { listBatches, nowMs, recentCodes } from '@/lib/hotspot/data'
import { openSessions, voucherStates } from '@/lib/hotspot/radius'
import { AutoRefresh } from '@/components/hotspot/AutoRefresh'
import { radiusIdentity, usernameKey } from '@/lib/radius/format'
import { radiusConfigured } from '@/lib/radius-db'
import { requirePermission } from '@/lib/session'
import { tenantClient } from '@/lib/supabase/tenant'

export const metadata: Metadata = { title: 'Hotspot online now · ISPMan' }
export const dynamic = 'force-dynamic'

const time = (ms: number) =>
  new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/Jamaica' })

function bytes(n: number): string {
  if (n >= 1024 ** 3) return (n / 1024 ** 3).toFixed(1) + ' GB'
  if (n >= 1024 ** 2) return Math.round(n / 1024 ** 2) + ' MB'
  return n > 0 ? Math.max(1, Math.round(n / 1024)) + ' KB' : '0'
}

export default async function OnlinePage() {
  const { company } = await requirePermission('record_payment')
  if (!radiusConfigured()) return <p className="text-sm text-gray-400">The sign-in server is not connected.</p>

  const [codes, { data: custs }, routers, batches] = await Promise.all([
    recentCodes(company.id),
    tenantClient()
      .from('customers')
      .select('id, first_name, last_name, customer_type, mac_address, pppoe_username')
      .eq('company_id', company.id)
      .eq('customer_type', 'hotspot'),
    listRouterTunnels(company.id),
    listBatches(company.id, 500),
  ])
  const planOf = new Map(batches.map((b) => [b.id, b.planName]))

  const who = new Map<string, { label: string; href: string }>()
  const codePlan = new Map<string, string>()
  for (const c of codes) {
    who.set(c.code, { label: c.code, href: '/dashboard/hotspot/batches/' + c.batchId + '?code=' + c.code })
    codePlan.set(c.code, planOf.get(c.batchId) ?? '')
  }
  for (const c of (custs ?? []) as {
    id: number; first_name: string | null; last_name: string | null
    customer_type: string | null; mac_address: string | null; pppoe_username: string | null
  }[]) {
    const id = radiusIdentity({ customerType: c.customer_type, macAddress: c.mac_address, pppoeUsername: c.pppoe_username })
    if (id) who.set(usernameKey(id), { label: [c.first_name, c.last_name].filter(Boolean).join(' ') || 'Customer #' + c.id, href: '/dashboard/customers/' + c.id })
  }

  const sessions = await openSessions([...who.keys()]).catch(() => [])
  const routerName = new Map(routers.map((r) => [r.tunnelIp.split('/')[0], r.name]))
  const states = await voucherStates(sessions.map((x) => x.username).filter((u) => codePlan.has(u))).catch(() => new Map())
  const now = nowMs()
  const left = (u: string) => {
    const e = states.get(u)?.expiresAt
    if (!e) return null
    const m = Math.max(0, Math.round((e - now) / 60000))
    return m >= 1440 ? Math.floor(m / 1440) + 'd ' + Math.floor((m % 1440) / 60) + 'h left' : m >= 60 ? Math.floor(m / 60) + 'h ' + (m % 60) + 'm left' : m + 'm left'
  }

  return (
    <section className="rounded-xl border border-gray-800 bg-gray-900">
      <AutoRefresh seconds={30} />
      <h2 className="border-b border-gray-800 px-4 py-3 text-sm font-semibold text-white">
        <span className="text-green-400">●</span> {sessions.length} device{sessions.length === 1 ? '' : 's'} connected
        <span className="ml-2 text-xs font-normal text-gray-500">Updates every 30 seconds</span>
      </h2>
      {sessions.length === 0 ? (
        <p className="px-4 py-6 text-sm text-gray-400">No one is connected to your hotspot right now.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="border-b border-gray-800 text-left text-xs text-gray-400">
              <tr>
                <th className="px-4 py-2 font-medium">Code or customer</th>
                <th className="px-4 py-2 font-medium">Time left</th>
                <th className="px-4 py-2 font-medium">Data used</th>
                <th className="hidden px-4 py-2 font-medium sm:table-cell">Since</th>
                <th className="hidden px-4 py-2 font-medium md:table-cell">Device</th>
                <th className="hidden px-4 py-2 font-medium md:table-cell">Router</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-800">
              {sessions.map((s, i) => {
                const w = who.get(s.username)
                return (
                  <tr key={s.username + i}>
                    <td className="px-4 py-2">
                      {w ? <Link href={w.href} className="font-mono text-amber-400 hover:underline">{w.label}</Link> : s.username}
                      {codePlan.get(s.username) ? <span className="block text-xs text-gray-400">{codePlan.get(s.username)}</span> : null}
                    </td>
                    <td className="px-4 py-2 text-gray-300">{left(s.username) ?? '—'}</td>
                    <td className="px-4 py-2 text-gray-300">{bytes(s.bytes)}</td>
                    <td className="hidden px-4 py-2 text-gray-300 sm:table-cell">{time(s.startedAt)}</td>
                    <td className="hidden px-4 py-2 text-gray-300 md:table-cell">{[s.ip, s.mac].filter(Boolean).join(' · ') || '—'}</td>
                    <td className="hidden px-4 py-2 text-gray-300 md:table-cell">{routerName.get(s.router) ?? s.router}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
