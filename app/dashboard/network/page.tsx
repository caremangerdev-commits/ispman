import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { Plus } from 'lucide-react'
import Link from 'next/link'

import { NetworkBoard } from '@/components/network/NetworkBoard'
import { getNetworkView } from '@/lib/data/network'
import { can } from '@/lib/permissions'
import { getSchemaCapabilities } from '@/lib/schema'
import { getSession } from '@/lib/session'

export const metadata: Metadata = { title: 'Network · ISPMan' }

/** Never cached: every figure on it is about this minute. */
export const dynamic = 'force-dynamic'

async function guard() {
  const session = await getSession()
  if (!can(session.profile.role, 'view_network_infrastructure')) {
    redirect('/dashboard?denied=view_network_infrastructure')
  }
  return session
}

export default async function NetworkPage() {
  const { company } = await guard()
  const caps = await getSchemaCapabilities()

  if (!caps.routerTunnels) {
    return (
      <div className="max-w-2xl">
        <div className="rounded-xl border border-amber-900/50 bg-amber-950/30 px-4 py-3">
          <p className="text-sm font-semibold text-amber-300">Migration required</p>
          <p className="mt-1 text-xs leading-relaxed text-amber-300/80">
            The network view needs migration 0033, the same one router tunnels use.
          </p>
        </div>
      </div>
    )
  }

  const view = await getNetworkView(company.id)
  const live = view.routers.filter((r) => !r.revoked)

  return (
    <div className="rounded-2xl bg-[#F8FAFC] p-4 text-[#0F172A] sm:p-6">
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-[#0F172A]">Network Overview</h1>
          <p className="mt-0.5 text-sm text-[#64748B]">Your routers, whether each is answering, and what it is carrying.</p>
        </div>
        <Link
          href="/dashboard/settings/tunnels"
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-2 text-sm font-semibold text-[#ffffff] hover:bg-[#1D4ED8]"
        >
          <Plus className="h-4 w-4" aria-hidden="true" /> Add router
        </Link>
      </div>
      <NetworkBoard
        routers={live}
        totals={{
          up: view.up,
          down: view.down,
          customersDay: view.customersDay,
          usage: view.usageTotal
            ? {
                today: view.usageTotal.todayDown + view.usageTotal.todayUp,
                month: view.usageTotal.monthDown + view.usageTotal.monthUp,
              }
            : null,
          accounting: view.accountingAvailable,
        }}
        checkedAgo={view.checkedAgo}
        pending={view.pending}
      />
    </div>
  )
}
