import { HotspotTabs } from '@/components/hotspot/HotspotTabs'
import { hotspotReady } from '@/lib/hotspot/data'
import { can } from '@/lib/permissions'
import { getSession } from '@/lib/session'

export default async function HotspotLayout({ children }: { children: React.ReactNode }) {
  const { profile } = await getSession()
  const ready = await hotspotReady()
  const tabs = [
    { href: '/dashboard/hotspot', label: 'Vouchers', show: can(profile.role, 'record_payment') },
    { href: '/dashboard/hotspot/plans', label: 'Voucher plans', show: can(profile.role, 'manage_company_settings') },
    { href: '/dashboard/hotspot/online', label: 'Online now', show: can(profile.role, 'record_payment') },
    { href: '/dashboard/hotspot/router', label: 'Router setup', show: can(profile.role, 'manage_router_tunnels') },
  ].filter((t) => t.show).map(({ href, label }) => ({ href, label }))

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-semibold text-white">Hotspot</h1>
        <p className="text-sm text-gray-400">Sell codes that get people online for a set time.</p>
      </div>
      <HotspotTabs tabs={tabs} />
      {ready ? children : (
        <p className="rounded-lg border border-amber-900/50 bg-amber-950/30 px-4 py-3 text-sm text-amber-300/90">
          Hotspot is not set up on this server yet.
        </p>
      )}
    </div>
  )
}
