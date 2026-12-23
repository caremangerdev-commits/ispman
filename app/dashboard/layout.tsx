import { cookies } from 'next/headers'
import { Suspense, type ReactNode } from 'react'

import { NavTracker } from '@/components/ui/BackLink'

import { ActingBanner, ACTING_BANNER_OFFSET } from '@/components/platform/ActingBanner'
import { DemoBanner } from '@/components/platform/DemoBanner'
import { CurrencyProvider } from '@/components/money/Currency'
import { companySymbol } from '@/lib/data/currency'
import { MobileTabBar, type TabBarItem } from '@/components/ui/MobileTabBar'
import { Navbar } from '@/components/ui/Navbar'
import { PageHeading } from '@/components/ui/PageHeading'
import { getGeneralSettings } from '@/lib/data/company'
import { DrawerBackdrop, ShellMain, ShellProvider } from '@/components/ui/Shell'
import { Sidebar } from '@/components/ui/Sidebar'
import { Toast } from '@/components/ui/Toast'
import { getNotifications } from '@/lib/data/dashboard'
import { homePathFor } from '@/lib/home'
import { visibleNav } from '@/lib/navigation'
import { networkPreview } from '@/lib/network/preview'
import { can, ROLE_LABELS } from '@/lib/permissions'
import { displayName, getSession } from '@/lib/session'
import { routersNeedingSetup } from '@/lib/data/router-readiness'
import { RouterSetupReminder } from '@/components/settings/RouterSetupReminder'
import { collapsedFromCookie, SIDEBAR_COOKIE } from '@/lib/shell'

export default async function DashboardLayout({ children }: { children: ReactNode }) {
  // proxy.ts already performed an optimistic redirect; this is the real
  // authorization boundary. It resolves both the tenant that scopes every
  // query below and the role that decides what navigation renders.
  //
  // `company` is the ACTING company: for a verified super admin who has entered
  // a tenant it is that tenant, and everything below — nav, notifications,
  // settings, every page — follows it. `profile` is untouched by the switch, so
  // the operator is still themselves, with their own role and their own user id.
  const { profile, company, authUser, actingAs, demo } = await getSession()
  const [{ items, unread }, settings, symbol, cookieStore, needSetup, netPreview] = await Promise.all([
    // No online-payment alerts for a role that may not see a customer's money.
    getNotifications(company.id, { money: can(profile.role, 'view_customer_billing_history') }),
    getGeneralSettings(company.id),
    // The ACTING company's money symbol, read once here and given to every
    // client component below through CurrencyProvider. Resolved from the same
    // settings its bills use, so the screen and the invoice always agree.
    companySymbol(company.id),
    // Read here rather than in the client so the first paint is already at the
    // right width — see lib/shell.ts. The layout was already dynamic; the
    // Supabase server client reads cookies to resolve the session above.
    cookies(),
    // Routers still waiting for their setup command, for people who run it.
    can(profile.role, 'manage_router_tunnels') ? routersNeedingSetup(company.id) : Promise.resolve([]),
    networkPreview(company.id).catch(() => false),
  ])

  const name = displayName(profile)
  const acting = actingAs !== null
  const collapsed = collapsedFromCookie(cookieStore.get(SIDEBAR_COOKIE)?.value)

  // The gate-side shortcuts, gated on the same permissions as the nav entries
  // they duplicate — a manager who cannot take money does not get a Payment tab.
  const tabs: TabBarItem[] = [
    ...(can(profile.role, 'view_customer_list')
      ? [{ href: '/dashboard/customers', label: 'Customers', icon: 'customers' as const }]
      : []),
    ...(can(profile.role, 'record_payment')
      ? [{ href: '/dashboard/payments/new', label: 'Payment', icon: 'payment' as const }]
      : []),
    // A rep works entirely from a phone at a gate, so this is their only tab —
    // and the reason the tab bar exists for them at all.
    ...(can(profile.role, 'manage_leads')
      ? [{ href: '/dashboard/leads/new', label: 'Prospect', icon: 'customers' as const }]
      : []),
  ]

  return (
    <CurrencyProvider symbol={symbol}>
    <ShellProvider defaultCollapsed={collapsed}>
    <div className="min-h-screen bg-gray-950">
      {/* In the layout, so it is on every dashboard page rather than only the
          one the operator entered on. */}
      {actingAs ? <ActingBanner company={actingAs} /> : null}

      <DrawerBackdrop />

      <Sidebar
        sections={visibleNav(profile.role, { networkPreview: netPreview })}
        companyName={company.name}
        userName={name}
        roleLabel={ROLE_LABELS[profile.role]}
        // While switched, home is the tenant — otherwise the logo would throw
        // a super admin straight back out to /superadmin. See lib/home.ts.
        homeHref={homePathFor(profile, acting)}
        topOffset={acting}
      />

      <Navbar
        userName={name}
        userEmail={authUser.email ?? profile.email}
        userRole={ROLE_LABELS[profile.role]}
        notifications={items}
        unreadCount={unread}
        topOffset={acting}
      />

      <ShellMain topPadding={acting ? ACTING_BANNER_OFFSET.navbarAndBanner : 'pt-16'}>
        {/* Same heading on every page: company + department large, who is
            signed in beneath it. */}
        <PageHeading
          companyName={company.name}
          userName={name}
          roleLabel={ROLE_LABELS[profile.role]}
          timezone={settings.timezone}
        />
        {demo ? <DemoBanner name={demo.name} expiresAt={demo.expiresAt} /> : null}
        <RouterSetupReminder routers={needSetup} />
        {children}
      </ShellMain>

      <MobileTabBar items={tabs} />

      {/* Counts pages in this tab so "Back to …" links can step back. */}
      <Suspense fallback={null}>
        <NavTracker />
      </Suspense>
      {/* Reads ?toast= from the URL, so it needs a Suspense boundary. */}
      <Suspense fallback={null}>
        <Toast />
      </Suspense>
    </div>
    </ShellProvider>
    </CurrencyProvider>
  )
}
