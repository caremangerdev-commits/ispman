import { can, canAny, type Permission, type Role } from '@/lib/permissions'

/**
 * Icon keys rather than component references, because the filtered nav is
 * built on the server and passed to a client component — React can only
 * serialize plain data across that boundary.
 */
export type IconKey =
  | 'dashboard' | 'users' | 'userPlus' | 'calendarX' | 'alertTriangle'
  | 'creditCard' | 'fileText' | 'receipt' | 'network' | 'router'
  | 'lifeBuoy' | 'sliders' | 'settings' | 'usersRound' | 'building'
  | 'globe' | 'shield' | 'messageSquare' | 'upload' | 'mapPin' | 'wifi'

export type NavItem = {
  label: string
  href: string
  icon: IconKey
  permission: Permission
}

export type NavSection = {
  heading: string
  /** Section is hidden unless the role holds at least one of these. */
  requireAny: Permission[]
  items: NavItem[]
}

const SECTIONS: NavSection[] = [
  {
    heading: 'Main',
    requireAny: ['view_dashboard_kpis'],
    items: [
      { label: 'Dashboard', href: '/dashboard', icon: 'dashboard', permission: 'view_dashboard_kpis' },
    ],
  },
  {
    heading: 'Customers',
    requireAny: ['view_customer_list', 'add_customer', 'import_customers'],
    items: [
      { label: 'All Customers', href: '/dashboard/customers', icon: 'users', permission: 'view_customer_list' },
      { label: 'Add Customer', href: '/dashboard/customers/new', icon: 'userPlus', permission: 'add_customer' },
      { label: 'Import Customers', href: '/dashboard/customers/import', icon: 'upload', permission: 'import_customers' },
      { label: 'Expired', href: '/dashboard/customers?filter=expired', icon: 'calendarX', permission: 'view_customer_list' },
      { label: 'Disconnected', href: '/dashboard/customers?filter=disconnected', icon: 'alertTriangle', permission: 'view_customer_list' },
    ],
  },
  {
    heading: 'Billing',
    requireAny: ['view_all_payments', 'record_payment', 'view_checkoff'],
    items: [
      { label: 'Payments', href: '/dashboard/payments', icon: 'creditCard', permission: 'view_all_payments' },
      { label: 'Record Payment', href: '/dashboard/payments/new', icon: 'receipt', permission: 'record_payment' },
      { label: 'Checkoff', href: '/dashboard/checkoff', icon: 'fileText', permission: 'view_checkoff' },
      // The daily billing engine's run log (migration 0024). Same line as the
      // payments book: reading what the company was charged is reading money.
      { label: 'Billing Runs', href: '/dashboard/billing-runs', icon: 'fileText', permission: 'view_all_payments' },
      // Hotspot codes sold over the counter. One item: its pages (plans,
      // online now, router setup) are tabs inside it, shown by permission.
      { label: 'Hotspot', href: '/dashboard/hotspot', icon: 'wifi', permission: 'record_payment' },
    ],
  },
  {
    // SALES, above Customers in a rep's nav because it is the whole of it.
    //
    // Deliberately not an item under Customers: a prospect is not a customer,
    // and the one thing this feature must never do is blur that. A rep holding
    // manage_leads and nothing else sees this section alone.
    heading: 'Sales',
    requireAny: ['manage_leads', 'view_all_leads'],
    items: [
      { label: 'Prospects', href: '/dashboard/leads', icon: 'userPlus', permission: 'manage_leads' },
      { label: 'Add Prospect', href: '/dashboard/leads/new', icon: 'mapPin', permission: 'manage_leads' },
    ],
  },
  {
    // Its own section rather than an item under Customers: this is the only
    // place in the app that speaks to customers directly, and burying it under
    // a list of them would make it easy to open by accident.
    heading: 'Messaging',
    requireAny: ['send_bulk_sms'],
    items: [
      { label: 'Messaging and Notifications', href: '/dashboard/messages', icon: 'messageSquare', permission: 'send_bulk_sms' },
    ],
  },
  {
    // NETWORK, its own section rather than an item under Settings: Router
    // Tunnels is a setup screen an admin visits twice, this is a status screen
    // a technician opens when a customer calls. Same routers, opposite jobs.
    heading: 'Network',
    requireAny: ['view_network_infrastructure'],
    items: [
      { label: 'Sites', href: '/dashboard/network/sites', icon: 'mapPin', permission: 'view_network_infrastructure' },
      { label: 'Routers', href: '/dashboard/network', icon: 'router', permission: 'view_network_infrastructure' },
      { label: 'OLTs', href: '/dashboard/network/olts', icon: 'network', permission: 'view_network_infrastructure' },
      { label: 'Devices', href: '/dashboard/network/devices', icon: 'network', permission: 'view_network_infrastructure' },
    ],
  },
  {
    heading: 'Support',
    requireAny: ['view_support_tickets', 'create_ticket', 'manage_company_settings', 'view_network_infrastructure'],
    items: [
      { label: 'Tickets', href: '/dashboard/tickets', icon: 'lifeBuoy', permission: 'view_support_tickets' },
      { label: 'New Ticket', href: '/dashboard/tickets/new', icon: 'messageSquare', permission: 'create_ticket' },
      // Outage incidents: customers in scope see a portal banner. An admin act
      // (declaring an outage is manage_company_settings), but it lives here
      // beside tickets — both are the customer's experience of the service.
      { label: 'Outages', href: '/dashboard/incidents', icon: 'alertTriangle', permission: 'manage_company_settings' },
      // Step-by-step guides. Each guide is shown to the roles that use its pages.
      { label: 'Help', href: '/dashboard/help', icon: 'lifeBuoy', permission: 'view_network_infrastructure' },
    ],
  },
  {
    heading: 'Admin',
    requireAny: ['manage_users', 'manage_company_settings'],
    items: [
      // Staff accounts live under Settings; there is no separate /dashboard/users.
      { label: 'Users', href: '/dashboard/settings/users', icon: 'usersRound', permission: 'manage_users' },
      { label: 'Settings', href: '/dashboard/settings', icon: 'settings', permission: 'manage_company_settings' },
    ],
  },
  {
    heading: 'Super Admin',
    requireAny: ['view_super_admin_dashboard'],
    items: [
      { label: 'Platform Overview', href: '/superadmin', icon: 'globe', permission: 'view_super_admin_dashboard' },
    ],
  },
]

/**
 * The title shown in the header bar for a route.
 *
 * A static table of section titles, deliberately not record names — a customer
 * page reads "Customer Details" rather than the customer's name. Entries are
 * tried in order, so /dashboard/customers/new is matched before the [id] entry
 * that would otherwise swallow it.
 */
const TITLES: { match: RegExp; title: string }[] = [
  { match: /^\/dashboard\/customers\/new$/, title: 'Add Customer' },
  { match: /^\/dashboard\/customers\/import$/, title: 'Import Customers' },
  { match: /^\/dashboard\/customers\/[^/]+$/, title: 'Customer Details' },
  { match: /^\/dashboard\/customers$/, title: 'Customers' },
  { match: /^\/dashboard\/payments\/new$/, title: 'Record Payment' },
  { match: /^\/dashboard\/payments\/[^/]+$/, title: 'Payment Details' },
  { match: /^\/dashboard\/payments$/, title: 'Payments' },
  { match: /^\/dashboard\/tickets\/new$/, title: 'New Ticket' },
  { match: /^\/dashboard\/tickets\/[^/]+$/, title: 'Ticket Details' },
  { match: /^\/dashboard\/tickets$/, title: 'Tickets' },
  { match: /^\/dashboard\/incidents$/, title: 'Outages' },
  { match: /^\/dashboard\/help(\/[^/]+)?$/, title: 'Help' },
  { match: /^\/dashboard\/network$/, title: 'Network' },
  { match: /^\/dashboard\/network\/devices$/, title: 'Devices' },
  { match: /^\/dashboard\/network\/overview$/, title: 'Network Overview' },
  { match: /^\/dashboard\/network\/sites$/, title: 'Sites' },
  { match: /^\/dashboard\/network\/sites\/\d+$/, title: 'Site' },
  { match: /^\/dashboard\/network\/olts$/, title: 'OLTs' },
  { match: /^\/dashboard\/network\/olts\/\d+$/, title: 'OLT' },
  { match: /^\/dashboard\/leads\/new$/, title: 'Add Prospect' },
  { match: /^\/dashboard\/leads\/[^/]+$/, title: 'Prospect' },
  { match: /^\/dashboard\/leads$/, title: 'Prospects' },
  { match: /^\/dashboard\/checkoff/, title: 'Checkoff' },
  { match: /^\/dashboard\/messages\/[^/]+$/, title: 'Message' },
  { match: /^\/dashboard\/messages$/, title: 'Messaging and Notifications' },
  { match: /^\/dashboard\/billing-runs\/[^/]+$/, title: 'Billing Run' },
  { match: /^\/dashboard\/billing-runs$/, title: 'Billing Runs' },
  // Named individually rather than all reading "Settings". The header bar is
  // the only place a page title appears now, so a settings sub-page has to say
  // which one it is — the left-hand nav shows the active section, but the
  // title above it should not disagree with it.
  { match: /^\/dashboard\/settings\/company$/, title: 'General Settings' },
  { match: /^\/dashboard\/settings\/billing$/, title: 'Billing' },
  { match: /^\/dashboard\/settings\/bill-design$/, title: 'Bill Design' },
  { match: /^\/dashboard\/settings\/service-plans$/, title: 'Service Plans' },
  { match: /^\/dashboard\/settings\/additional-services$/, title: 'Additional Services' },
  { match: /^\/dashboard\/settings\/misc-categories$/, title: 'Misc Categories' },
  { match: /^\/dashboard\/settings\/users$/, title: 'Users' },
  { match: /^\/dashboard\/settings\/tunnels$/, title: 'Router Tunnels' },
  { match: /^\/dashboard\/settings\/activity$/, title: 'Activity Log' },
  { match: /^\/dashboard\/settings/, title: 'Settings' },
  { match: /^\/dashboard$/, title: 'Dashboard' },
]

export function titleForPath(pathname: string): string {
  return TITLES.find((t) => t.match.test(pathname))?.title ?? 'Dashboard'
}

/**
 * The sections and items a role may see.
 *
 * A section survives only if the role holds one of its `requireAny`
 * permissions AND at least one of its items is individually permitted — so a
 * heading never renders above an empty list.
 */
export function visibleNav(role: Role, opts: { networkPreview?: boolean } = {}): NavSection[] {
  // The upgraded Network pages lead with the map (network upgrade phase 4).
  const source = opts.networkPreview
    ? SECTIONS.map((s) =>
        s.items.some((i) => i.href === '/dashboard/network/devices')
          ? { ...s, items: [{ label: 'Overview', href: '/dashboard/network/overview', icon: 'network' as const, permission: 'view_network_infrastructure' as const }, ...s.items] }
          : s
      )
    : SECTIONS
  const sections = source.map((section) => ({
    ...section,
    items: section.items.filter((item) => can(role, item.permission)),
  })).filter((section) => canAny(role, section.requireAny) && section.items.length > 0)

  // A cashier's home is Record Payment (see lib/home.ts), so it leads their
  // nav rather than sitting under the payments history link. They have no
  // Dashboard entry at all — that item needs view_dashboard_kpis, which the
  // role does not hold, so it is already filtered out above.
  if (role === 'cashier') {
    return sections.map((section) =>
      section.heading === 'Billing'
        ? {
            ...section,
            items: [...section.items].sort((a, b) =>
              a.href === '/dashboard/payments/new' ? -1
                : b.href === '/dashboard/payments/new' ? 1
                : 0
            ),
          }
        : section
    )
  }

  return sections
}
