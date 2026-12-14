'use client'

import { useSyncExternalStore, type ReactNode } from 'react'

/**
 * The customer page's tabs.
 *
 * THE TAB IS IN THE ADDRESS (?tab=billing), so a link can open a customer on
 * their payments and Back returns to the same tab. It is changed with
 * history.replaceState, not a navigation: switching tabs never asks the server
 * for the page again — everything on it is already loaded.
 *
 * EVERY PANEL STAYS MOUNTED; the ones not chosen are hidden. The edit form
 * spans the Overview, Network and Services cards, so an input on a hidden tab
 * must still be there to be saved.
 */

export type CustomerTab = 'overview' | 'billing' | 'network' | 'services' | 'support' | 'activity'

const TABS: { id: CustomerTab; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'billing', label: 'Billing' },
  { id: 'network', label: 'Network' },
  { id: 'services', label: 'Services' },
  { id: 'support', label: 'Support' },
  { id: 'activity', label: 'Activity' },
]

const EVENT = 'ispman-customer-tab'

function read(): CustomerTab {
  const t = new URLSearchParams(window.location.search).get('tab')
  return TABS.some((x) => x.id === t) ? (t as CustomerTab) : 'overview'
}

function subscribe(onChange: () => void) {
  window.addEventListener(EVENT, onChange)
  window.addEventListener('popstate', onChange)
  return () => {
    window.removeEventListener(EVENT, onChange)
    window.removeEventListener('popstate', onChange)
  }
}

export function useCustomerTab(): CustomerTab {
  return useSyncExternalStore(subscribe, read, () => 'overview')
}

export function setCustomerTab(tab: CustomerTab) {
  const url = new URL(window.location.href)
  if (tab === 'overview') url.searchParams.delete('tab')
  else url.searchParams.set('tab', tab)
  window.history.replaceState(window.history.state, '', url.toString())
  window.dispatchEvent(new Event(EVENT))
}

export function CustomerTabBar({ hide = [], counts = {} }: { hide?: CustomerTab[]; counts?: Partial<Record<CustomerTab, number>> }) {
  const tab = useCustomerTab()
  return (
    <nav aria-label="Customer sections" className="-mx-1 overflow-x-auto">
      <div role="tablist" className="flex min-w-max gap-1 border-b border-gray-800 px-1">
        {TABS.filter((t) => !hide.includes(t.id)).map((t) => {
          const on = t.id === tab
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => setCustomerTab(t.id)}
              className={
                '-mb-px whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-medium transition ' +
                (on ? 'border-blue-500 text-blue-400' : 'border-transparent text-gray-500 hover:text-gray-300')
              }
            >
              {t.label}
              {counts[t.id] ? <span className="ml-1.5 text-xs text-gray-500">{counts[t.id]}</span> : null}
            </button>
          )
        })}
      </div>
    </nav>
  )
}

/** Shown on its tab only; always mounted. */
export function TabPanel({ tab, also, children }: { tab: CustomerTab | CustomerTab[]; also?: boolean; children: ReactNode }) {
  const now = useCustomerTab()
  const on = also || (Array.isArray(tab) ? tab.includes(now) : tab === now)
  return <div className={on ? 'space-y-4' : 'hidden'}>{children}</div>
}

/** A link-styled button that opens another tab. */
export function TabLink({ tab, children, className = '' }: { tab: CustomerTab; children: ReactNode; className?: string }) {
  return (
    <button type="button" onClick={() => setCustomerTab(tab)} className={'text-xs font-medium text-blue-400 hover:text-blue-300 ' + className}>
      {children}
    </button>
  )
}
