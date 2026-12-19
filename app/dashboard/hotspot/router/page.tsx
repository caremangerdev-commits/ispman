import type { Metadata } from 'next'

import { RouterHotspot } from '@/components/hotspot/HotspotForms'
import { listRouterTunnels } from '@/lib/data/tunnels'
import { requirePermission } from '@/lib/session'

export const metadata: Metadata = { title: 'Hotspot router setup · ISPMan' }
export const dynamic = 'force-dynamic'

export default async function HotspotRouterPage() {
  const { company } = await requirePermission('manage_router_tunnels')
  const routers = (await listRouterTunnels(company.id)).filter((t) => !t.revokedAt)

  return (
    <section className="space-y-4 rounded-xl border border-gray-800 bg-gray-900 p-5">
      <div>
        <h2 className="text-sm font-semibold text-white">Turn on the hotspot on a router</h2>
        <p className="text-sm text-gray-400">
          Pick the router and the port your hotspot customers plug into. ISPMan sets up the router, and devices on that
          port see the sign-in page.
        </p>
      </div>
      <RouterHotspot routers={routers.map((r) => ({ id: r.id, name: r.name }))} />
    </section>
  )
}
