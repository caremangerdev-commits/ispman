import Link from 'next/link'
import { AlertTriangle, CheckCircle2, WifiOff } from 'lucide-react'

import { EmptyState, Panel } from '@/components/dashboard/Panel'
import type { NetIssue } from '@/lib/data/dashboard-network'

/**
 * What is wrong on the network right now, most urgent first (see
 * lib/data/dashboard-network.ts). Five rows at most; the rest are on the Sites
 * page.
 */
export function NetworkNow({ issues }: { issues: NetIssue[] }) {
  const shown = issues.slice(0, 5)
  return (
    <Panel
      title="Network Now"
      badge={
        issues.some((i) => i.tone === 'bad') ? (
          <span className="rounded-full bg-red-500/15 px-1.5 py-0.5 text-[11px] font-semibold text-red-400">
            {issues.filter((i) => i.tone === 'bad').length}
          </span>
        ) : null
      }
      subtitle="Problems on your equipment"
      href="/dashboard/network/sites"
      linkLabel="View all"
    >
      {shown.length === 0 ? (
        <div className="flex flex-col items-center gap-2 px-5 py-10 text-center">
          <CheckCircle2 className="h-6 w-6 text-green-500" aria-hidden />
          <EmptyState message="No network issues detected." />
        </div>
      ) : (
        <ul className="divide-y divide-gray-800">
          {shown.map((i, n) => (
            <li key={n}>
              <Link href={i.href} className="flex items-center gap-3 px-5 py-2.5 transition hover:bg-gray-800/50">
                <span
                  className={
                    'flex h-7 w-7 shrink-0 items-center justify-center rounded-md ' +
                    (i.tone === 'bad' ? 'bg-red-500/10 text-red-400' : 'bg-amber-500/10 text-amber-400')
                  }
                >
                  {i.tone === 'bad' ? <WifiOff className="h-3.5 w-3.5" aria-hidden /> : <AlertTriangle className="h-3.5 w-3.5" aria-hidden />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-gray-200">{i.title}</span>
                  <span className="block truncate text-xs text-gray-500">{i.detail}</span>
                </span>
              </Link>
            </li>
          ))}
          {issues.length > 5 ? (
            <li className="px-5 py-2 text-xs text-gray-500">{issues.length - 5} more on the Sites page</li>
          ) : null}
        </ul>
      )}
    </Panel>
  )
}
