'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'

export function HotspotTabs({ tabs }: { tabs: { href: string; label: string }[] }) {
  const path = usePathname()
  const active = (href: string) =>
    href === '/dashboard/hotspot' ? path === href || path.startsWith('/dashboard/hotspot/batches') : path.startsWith(href)
  return (
    <nav className="flex gap-1 overflow-x-auto border-b border-gray-800">
      {tabs.map((t) => (
        <Link
          key={t.href}
          href={t.href}
          className={'whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium transition ' +
            (active(t.href) ? 'border-amber-500 text-white' : 'border-transparent text-gray-400 hover:text-gray-200')}
        >
          {t.label}
        </Link>
      ))}
    </nav>
  )
}
