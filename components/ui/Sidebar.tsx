'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import {
  AlertTriangle, Building2, CalendarX2, CreditCard, FileText, Globe,
  LayoutDashboard, LifeBuoy, LogOut, MapPin, MessageSquare, Network, Receipt,
  Router, Settings, Shield, Sliders, Upload, UserPlus, Users, UsersRound, Wifi,
  type LucideIcon,
} from 'lucide-react'

import { signOut } from '@/app/actions/auth'
import { useShell } from '@/components/ui/Shell'
import { initials } from '@/lib/format'
import type { IconKey, NavSection } from '@/lib/navigation'
import { SIDEBAR } from '@/lib/shell'

const ICONS: Record<IconKey, LucideIcon> = {
  dashboard: LayoutDashboard,
  users: Users,
  userPlus: UserPlus,
  calendarX: CalendarX2,
  alertTriangle: AlertTriangle,
  creditCard: CreditCard,
  fileText: FileText,
  receipt: Receipt,
  network: Network,
  router: Router,
  lifeBuoy: LifeBuoy,
  messageSquare: MessageSquare,
  sliders: Sliders,
  settings: Settings,
  usersRound: UsersRound,
  building: Building2,
  globe: Globe,
  shield: Shield,
  upload: Upload,
  mapPin: MapPin,
  wifi: Wifi,
}

export type SidebarProps = {
  sections: NavSection[]
  companyName: string
  userName: string
  roleLabel: string
  /** This role's home — not always /dashboard. See lib/home.ts. */
  homeHref: string
  /**
   * Pushes this fixed panel below the super admin "acting as" banner, which is
   * itself fixed to the very top. See components/platform/ActingBanner.tsx.
   */
  topOffset?: boolean
}

export function Sidebar({
  sections, companyName, userName, roleLabel, homeHref, topOffset = false,
}: SidebarProps) {
  const pathname = usePathname()
  const [first, last] = userName.split(' ')
  const { drawerOpen, collapsed } = useShell()

  // Collapse is desktop-only, so every class it turns on is `lg:`-prefixed and
  // the same markup serves both. See lib/shell.ts for why there is no second
  // copy of this nav for mobile.
  const hideOnRail = collapsed ? SIDEBAR.labelHidden : ''
  const railCentre = collapsed ? 'lg:justify-center lg:px-0' : ''

  return (
    <aside
      // z-40, above the backdrop's z-30. Off-canvas below `lg` and slid in by
      // the drawer state; always on screen from `lg` up, at one of two widths.
      className={
        'fixed bottom-0 left-0 z-40 flex flex-col border-r border-gray-800 bg-gray-900 ' +
        'transition-[transform,width] duration-200 lg:translate-x-0 ' +
        (collapsed ? SIDEBAR.panel.collapsed : SIDEBAR.panel.expanded) + ' ' +
        (drawerOpen ? 'translate-x-0' : '-translate-x-full') + ' ' +
        (topOffset ? 'top-11' : 'top-0')
      }
    >
      {/* Logo doubles as the way home for roles whose nav has no Dashboard link. */}
      <Link
        href={homeHref}
        className={
          'flex h-16 shrink-0 items-center gap-2.5 border-b border-gray-800 px-5 transition hover:bg-gray-800/40 ' +
          railCentre
        }
      >
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-blue-600">
          <Wifi className="h-4.5 w-4.5 text-white" aria-hidden />
        </span>
        <span className={'text-lg font-bold tracking-tight text-white ' + hideOnRail}>
          ISP<span className="text-blue-500">Man</span>
        </span>
      </Link>

      <nav className="flex-1 overflow-y-auto px-3 py-3" aria-label="Main">
        {sections.map((section) => (
          // Sections are told apart by a rule and a coloured heading, so a
          // heading never reads as one more link in the list.
          <div key={section.heading} className="mb-2 border-t border-gray-800 pt-3 first:border-t-0 first:pt-0">
            <p
              className={
                'flex items-center gap-2 px-3 pb-1.5 text-[11px] font-bold uppercase tracking-[0.14em] text-sky-400 ' +
                hideOnRail
              }
            >
              <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-sky-400" />
              {section.heading}
            </p>
            <ul className="space-y-0.5">
              {section.items.map((item) => {
                // Compare pathname only: query-string links (Expired, Overdue)
                // share /dashboard/customers and must not all light up at once.
                const [path, qs] = item.href.split('?')
                const active = qs ? false : pathname === path
                return (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      aria-current={active ? 'page' : undefined}
                      // py-2.5 rather than py-1.5: on a phone this list IS the
                      // navigation, and a 26px row between two other 26px rows
                      // is a mis-tap. 44px here costs a desk user nothing.
                      title={collapsed ? item.label : undefined}
                      className={
                        'flex items-center gap-3 rounded-md border-l-2 px-3 py-2.5 text-sm transition lg:py-2 ' +
                        railCentre + ' ' +
                        (active
                          ? 'border-blue-500 bg-blue-500/10 font-medium text-blue-400'
                          : 'border-transparent text-gray-200 hover:bg-gray-800 hover:text-white')
                      }
                    >
                      {(() => {
                        const Icon = ICONS[item.icon]
                        return <Icon className="h-4 w-4 shrink-0" aria-hidden />
                      })()}
                      <span className={hideOnRail}>{item.label}</span>
                    </Link>
                  </li>
                )
              })}
            </ul>
          </div>
        ))}
      </nav>

      <div className="shrink-0 border-t border-gray-800 p-3">
        {/* The company chip and the name block are text with no icon to fall
            back to, so the rail drops them outright rather than clipping them.
            Both are still in the header's user menu. */}
        <div
          className={
            'mb-3 flex items-center gap-2 rounded-md bg-gray-950/60 px-3 py-2 ' + hideOnRail
          }
        >
          <Building2 className="h-4 w-4 shrink-0 text-gray-500" aria-hidden />
          <span className="truncate text-xs font-medium text-gray-300">{companyName}</span>
        </div>

        <div className={'mb-2 flex items-center gap-3 px-1 ' + (collapsed ? 'lg:justify-center lg:px-0' : '')}>
          <span
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-blue-600 text-xs font-semibold text-white"
            title={collapsed ? userName + ' — ' + roleLabel : undefined}
          >
            {initials(first, last)}
          </span>
          <span className={'min-w-0 ' + hideOnRail}>
            <span className="block truncate text-sm font-medium text-gray-200">{userName}</span>
            <span className="block truncate text-xs text-gray-500">{roleLabel}</span>
          </span>
        </div>

        <form action={signOut}>
          <button
            type="submit"
            title={collapsed ? 'Log out' : undefined}
            className={
              'flex w-full items-center gap-3 rounded-md px-3 py-2.5 text-sm text-gray-400 transition hover:bg-gray-800 hover:text-red-400 lg:py-2 ' +
              railCentre
            }
          >
            <LogOut className="h-4 w-4 shrink-0" aria-hidden />
            <span className={hideOnRail}>Log out</span>
          </button>
        </form>
      </div>
    </aside>
  )
}
