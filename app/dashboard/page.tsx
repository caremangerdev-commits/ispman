import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import {
  AlertCircle, Banknote, CheckCircle2, Clock, DollarSign, Network, RadioTower, Router, UserPlus, Users, WifiOff, XCircle,
} from 'lucide-react'

import { CustomerDonut } from '@/components/charts/CustomerDonut'
import { RevenueChart } from '@/components/charts/RevenueChart'
import { ActivityLog } from '@/components/dashboard/ActivityLog'
import { ExpiringCustomers } from '@/components/dashboard/ExpiringCustomers'
import { NetworkNow } from '@/components/dashboard/NetworkNow'
import { RecentPayments } from '@/components/dashboard/RecentPayments'
import { RecentTickets } from '@/components/dashboard/RecentTickets'
import {
  CashierDashboard, CsrDashboard, TechnicianDashboard,
} from '@/components/dashboard/RoleDashboards'
import { AccessDenied } from '@/components/ui/AccessDenied'
import { StatCard } from '@/components/ui/StatCard'
import { companySymbol } from '@/lib/data/currency'
import { searchCustomers, toCustomerHit } from '@/lib/data/customer-search'
import { getDashboardData } from '@/lib/data/dashboard'
import { getNetworkSummary } from '@/lib/data/dashboard-network'
import {
  getCashierDashboard, getCsrDashboard, getTechnicianDashboard,
} from '@/lib/data/roleDashboards'
import { formatCurrency } from '@/lib/format'
import { skipsDashboard } from '@/lib/home'
import { can, ROLE_LABELS } from '@/lib/permissions'
import { displayName, getSession } from '@/lib/session'

export const metadata: Metadata = { title: 'Dashboard · ISPMan' }

export default async function DashboardPage({ searchParams }: PageProps<'/dashboard'>) {
  const sp = await searchParams
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)
  const denied = one(sp.denied)
  const query = one(sp.q) ?? ''

  const { profile, company } = await getSession()
  const role = profile.role

  // A cashier has no dashboard — the record-payment screen is their home.
  // requirePermission() bounces refused access to /dashboard?denied=…, so that
  // flag is carried across rather than dropped, or the cashier would be
  // silently redirected with no idea why.
  if (skipsDashboard(role)) {
    redirect(
      '/dashboard/payments/new' + (denied ? '?denied=' + encodeURIComponent(denied) : '')
    )
  }

  const banner = denied ? (
    <AccessDenied permission={denied} role={ROLE_LABELS[role]} />
  ) : null

  // The acting company's own money symbol, for every figure below — the role
  // dashboards included. Resolved after the redirect above so a cashier's
  // bounce costs nothing, and cached per request, so the one read serves the
  // whole page.
  const symbol = await companySymbol(company.id)

  // Roles without KPI access get a task-focused home instead of the full
  // analytics dashboard. Each variant re-checks its own data permissions.
  if (!can(role, 'view_dashboard_kpis')) {
    // The same search as the header box, behind the same gate as /api/search,
    // so a technician finds the same people here as there — and nobody gets a
    // list out of it (lib/search.ts#isSearchQuery).
    const hits = query && can(role, 'view_customer')
      ? await searchCustomers(company.id, query)
      : []

    if (role === 'cashier') {
      const data = await getCashierDashboard(company.id, displayName(profile))
      return (
        <div className="space-y-4">
          {banner}
          <CashierDashboard data={data} query={query} hits={hits} symbol={symbol} />
        </div>
      )
    }

    // A field technician's home is the technician's: their job list, not a
    // till. The money they may now see lives on the customer's own record and
    // on the payment screen, which is where collecting actually happens — so
    // the hits here stay money-free for both, and nothing on this page has to
    // know which of the two roles is reading it.
    if (role === 'technician' || role === 'field_technician') {
      const data = await getTechnicianDashboard(company.id, profile.id)
      return (
        <div className="space-y-4">
          {banner}
          {/* No money in a technician's hits, not just none drawn. */}
          <TechnicianDashboard data={data} query={query} hits={hits.map(toCustomerHit)} symbol={symbol} />
        </div>
      )
    }

    // csr, and any future role that can see customers but not KPIs
    const data = await getCsrDashboard(company.id, profile.id)
    return (
      <div className="space-y-4">
        {banner}
        <CsrDashboard data={data} query={query} hits={hits} symbol={symbol} />
      </div>
    )
  }

  const {
    stats, revenue, statusBreakdown, recentPayments, urgentCustomers, recentTickets, activity,
  } = await getDashboardData(company.id)
  // The network block is for whoever may see the network; failure leaves the
  // billing dashboard exactly as it was.
  const network = can(role, 'view_network_infrastructure')
    ? await getNetworkSummary(company.id).catch(() => null)
    : null
  const NET_ACCENT = { good: 'green', warn: 'amber', bad: 'red', none: 'slate' } as const
  const NET_ICON = [Network, RadioTower, Router]

  return (
    <div className="space-y-5">
      {banner}

      {/* PageHeading in the layout already greets by name, and the header bar
          carries the page title, so only the summary line survives here. */}
      <p className="text-sm text-gray-500">
        Here is what is happening across {company.name} today.
      </p>

      {/* Row 1 — KPIs. Six customer tiles, then three money tiles, which is
          what the xl six-column grid lays out as two rows.

          These are only rendered for view_dashboard_kpis (manager and above);
          every other role was sent to its own home above. That gate is what
          keeps Collected Today — a company-wide figure — off a CSR's or a
          cashier's screen, the same as Revenue This Month beside it. */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        <StatCard label="Total Customers" value={String(stats.totalCustomers)} icon={Users} accent="blue" trend={stats.totalCustomersTrend} />
        <StatCard
          label="Added This Month"
          value={String(stats.addedThisMonth)}
          href={can(role, 'view_customer_list') ? '/dashboard/customers?added=' + stats.thisMonth : undefined}
          icon={UserPlus}
          accent="blue"
          hint={'Last month: ' + stats.addedLastMonth}
        />
        <StatCard
          label="Active Customers"
          value={String(stats.activeCustomers)}
          icon={CheckCircle2}
          accent="green"
          trend={stats.activeCustomersTrend}
          hint={stats.radiusKnown ? 'Currently able to get online' : 'Unable to reach network'}
        />
        {/* The status counts come from the network registry. Disconnected is
            not a tile: it is on the donut below, the status tab on the customer
            list, and the sidebar entry that opens that tab. */}
        <StatCard label="Expired" value={String(stats.expiredCustomers)} icon={XCircle} accent="red" hint="Lapsed within 3 months" />
        <StatCard label="Inactive" value={String(stats.inactiveCustomers)} icon={Clock} accent="orange" hint="Lapsed over 3 months ago" />
        <StatCard label="Not Activated" value={String(stats.unprovisionedCustomers)} icon={WifiOff} accent="amber" hint="Not on the network yet" />
        <StatCard label="Revenue This Month" value={formatCurrency(stats.revenueThisMonth, symbol)} icon={DollarSign} accent="emerald" trend={stats.revenueTrend} />
        <StatCard
          label="Collected Today"
          value={formatCurrency(stats.collectedToday, symbol)}
          icon={Banknote}
          accent="emerald"
          hint={
            stats.paymentsToday === 0
              ? 'No payments yet today'
              : stats.paymentsToday + (stats.paymentsToday === 1 ? ' payment' : ' payments')
          }
        />
        <StatCard label="Outstanding Balance" value={formatCurrency(stats.outstandingBalance, symbol)} icon={AlertCircle} accent="orange" hint={'Across ' + stats.accountsInArrears + ' accounts'} />
        {network?.hasEquipment
          ? network.tiles.map((t, i) => (
              <StatCard key={t.label} label={t.label} value={t.value} icon={NET_ICON[i] ?? Network} accent={NET_ACCENT[t.tone]} hint={t.hint} href={t.href} />
            ))
          : null}
      </div>

      {/* Row 2 — charts. Revenue is gated: it is a reporting view. */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-5">
        {can(role, 'view_revenue_reports') ? (
          <section className="rounded-xl border border-gray-800 bg-gray-900 p-5 lg:col-span-3">
            <div className="mb-3 flex items-baseline justify-between gap-3">
              <h2 className="text-sm font-semibold text-white">Revenue Over Time</h2>
              <div className="flex items-center gap-3 text-[11px] text-gray-500">
                <span className="flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full bg-blue-500" aria-hidden />
                  Recurring Monthly Value
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full bg-green-500" aria-hidden />
                  Total Collected
                </span>
              </div>
            </div>
            <RevenueChart data={revenue} />
          </section>
        ) : null}

        <section
          className={
            'rounded-xl border border-gray-800 bg-gray-900 p-5 ' +
            (can(role, 'view_revenue_reports') ? 'lg:col-span-2' : 'lg:col-span-5')
          }
        >
          <h2 className="text-sm font-semibold text-white">Customer Status</h2>
          <p className="mb-3 mt-0.5 text-xs text-gray-500">
            Live from the network
          </p>
          <CustomerDonut data={statusBreakdown} />
        </section>
      </div>

      {/* Row 3 */}
      <div className={'grid grid-cols-1 gap-4 lg:grid-cols-2' + (network?.hasEquipment ? ' xl:grid-cols-3' : '')}>
        {can(role, 'view_all_payments') ? <RecentPayments payments={recentPayments} symbol={symbol} /> : null}
        <ExpiringCustomers customers={urgentCustomers} />
        {network?.hasEquipment ? <NetworkNow issues={network.issues} /> : null}
      </div>

      {/* Row 4 */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {can(role, 'view_support_tickets') ? <RecentTickets tickets={recentTickets} /> : null}
        <ActivityLog entries={activity} />
      </div>
    </div>
  )
}
