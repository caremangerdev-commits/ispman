import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { NetworkCanvas } from '@/components/network/NetworkCanvas'
import { buildInventory } from '@/lib/network/inventory'
import { networkMapData } from '@/lib/network/map-data'
import { networkPreview } from '@/lib/network/preview'
import { can } from '@/lib/permissions'
import { getSession } from '@/lib/session'

export const metadata: Metadata = { title: 'Network Overview · ISPMan' }
export const dynamic = 'force-dynamic'

/** The network map (network upgrade phase 4). Upgraded companies only. */
export default async function NetworkOverviewPage() {
  const { company, profile } = await getSession()
  if (!can(profile.role, 'view_network_infrastructure')) redirect('/dashboard?denied=view_network_infrastructure')
  if (!(await networkPreview(company.id))) redirect('/dashboard/network')
  const { rows } = await buildInventory(company.id)
  const data = await networkMapData(company.id, rows)
  return <NetworkCanvas data={data} canManage={can(profile.role, 'manage_router_tunnels')} />
}
