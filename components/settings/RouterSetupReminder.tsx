'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useState, useSyncExternalStore } from 'react'

import type { RouterNeedingSetup } from '@/lib/data/router-readiness'

/**
 * A reminder at the top of every page for people who set up routers, while
 * any router is not connected or has no ISPMan login. "Later" hides it until
 * the next time they sign in (this browser tab's session).
 */
const KEY = 'ispman-router-reminder-hidden'

export function RouterSetupReminder({ routers }: { routers: RouterNeedingSetup[] }) {
  const pathname = usePathname()
  // Hidden on the server and until the browser says otherwise, so it never
  // flashes up for someone who already pressed "Later".
  const storedHidden = useSyncExternalStore(
    () => () => {},
    () => {
      try {
        return sessionStorage.getItem(KEY) === '1'
      } catch {
        return false
      }
    },
    () => true
  )
  const [justHidden, setJustHidden] = useState(false)
  const hidden = storedHidden || justHidden

  if (hidden || routers.length === 0 || pathname.startsWith('/dashboard/settings/tunnels')) return null

  const hide = () => {
    try {
      sessionStorage.setItem(KEY, '1')
    } catch {
      // Private mode: it just shows again on the next page.
    }
    setJustHidden(true)
  }

  const what = (r: RouterNeedingSetup) =>
    !r.connected && !r.hasLogin ? 'not connected' : !r.connected ? 'not connected' : 'no ISPMan login'

  return (
    <div className="mb-4 rounded-xl border border-amber-800/60 bg-amber-950/30 px-4 py-3" role="status">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-amber-200">
            {routers.length === 1 ? 'One router needs its setup command' : routers.length + ' routers need their setup command'}
          </p>
          <ul className="mt-1 text-xs text-amber-100/80">
            {routers.map((r) => (
              <li key={r.id}>
                <b className="font-semibold text-amber-100">{r.name}</b>: {what(r)}
              </li>
            ))}
          </ul>
          <ol className="mt-2 list-decimal space-y-0.5 pl-4 text-xs text-amber-100/80">
            <li>
              Open{' '}
              <Link href="/dashboard/settings/tunnels" className="font-semibold text-amber-100 underline">
                Settings → Router tunnels
              </Link>{' '}
              and click <b className="font-semibold text-amber-100">Get setup command</b> on the router.
            </li>
            <li>In Winbox, open <b className="font-semibold text-amber-100">New Terminal</b>, paste the command and press Enter straight away.</li>
            <li>Wait until the router shows <b className="font-semibold text-amber-100">Up</b> and <b className="font-semibold text-amber-100">ISPMan login set</b>.</li>
          </ol>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Link
            href="/dashboard/settings/tunnels"
            className="rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-gray-950 hover:bg-amber-400"
          >
            Set up now
          </Link>
          <button type="button" onClick={hide} className="rounded-lg px-2 py-1.5 text-xs font-medium text-amber-200 hover:bg-amber-900/40">
            Later
          </button>
        </div>
      </div>
    </div>
  )
}
