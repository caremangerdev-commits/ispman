import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { DeviceManager } from '@/components/network/DeviceManager'
import { DiscoveryPanel } from '@/components/network/DiscoveryPanel'
import { listSites } from '@/lib/data/sites'
import { listRouterTunnels } from '@/lib/data/tunnels'
import { isDemoCompany } from '@/lib/demo'
import { latestJobs, listHelpItems } from '@/lib/network/discovery-job'
import { buildInventory } from '@/lib/network/inventory'
import { networkPreview } from '@/lib/network/preview'
import { can } from '@/lib/permissions'
import { getSession } from '@/lib/session'

export const metadata: Metadata = { title: 'Devices · ISPMan' }
export const dynamic = 'force-dynamic'

/** One list of everything on the network. See lib/network/inventory.ts. */
export default async function DevicesPage() {
  const { company, profile } = await getSession()
  if (!can(profile.role, 'view_network_infrastructure')) {
    redirect('/dashboard?denied=view_network_infrastructure')
  }

  const [{ rows, ready }, sites, preview] = await Promise.all([buildInventory(company.id), listSites(company.id), networkPreview(company.id)])
  const siteOptions = (sites ?? []).map((s) => ({ id: s.id, name: s.name }))
  const canManage = can(profile.role, 'manage_router_tunnels')
  const manager = (
    <div id="new">
      <DeviceManager rows={rows} sites={siteOptions} canManage={canManage} ready={ready} oneDiscovery={preview} />
    </div>
  )
  if (!preview) return manager

  // The upgraded Network pages (migration 0094 switch): discovery and
  // "Needs your help" above the list.
  const [jobs, help, tunnels, demo] = await Promise.all([latestJobs(company.id, 1), listHelpItems(company.id), listRouterTunnels(company.id), isDemoCompany(company.id)])
  return (
    <div className="space-y-6">
      <DiscoveryPanel
        latest={jobs[0] ?? null}
        routers={tunnels.filter((t) => !t.revokedAt).map((t) => ({ id: t.id, name: t.name }))}
        help={help}
        sites={siteOptions}
        canManage={canManage}
        demo={demo}
      />
      {manager}
    </div>
  )
}
