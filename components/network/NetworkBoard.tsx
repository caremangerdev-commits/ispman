'use client'

import { ArrowDown, ArrowUp, CheckCircle2, Database, LayoutGrid, List, Plus, RefreshCw, Router, Search, Users, XCircle } from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useMemo, useState, useTransition, type ReactNode } from 'react'

import { NetworkLiveProvider, rate, useLiveTotals } from '@/components/network/NetworkLive'
import { RouterCard } from '@/components/network/RouterCard'
import type { NetworkRouter } from '@/lib/data/network'
import { formatBytes } from '@/lib/radius/format'

/**
 * The Network page's body: the figures across every router, a toolbar to
 * narrow the list, and one card per router.
 *
 * Online and offline here are the tunnel's word: a router answering ISPMan
 * right now, or one with its key in place that is not answering. A router
 * still being set up is in neither.
 */

type Totals = {
  up: number
  down: number
  customersDay: number
  usage: { today: number; month: number } | null
  accounting: boolean
}

type Filter = 'all' | 'online' | 'offline'

const isOffline = (r: NetworkRouter) => r.status === 'down' || r.status === 'never'

function Tile({ icon, name, value, sub, tone }: {
  icon: ReactNode
  name: string
  value: string | number
  sub?: string
  tone?: string
}) {
  return (
    <div className="rounded-xl border border-[#E2E8F0] bg-white px-4 py-3.5 shadow-[0_1px_2px_rgba(15,23,42,0.06)]">
      <div className="flex items-start justify-between gap-2">
        <p className="text-[12px] font-medium text-[#64748B]">{name}</p>
        <span className="rounded-md bg-[#F1F5F9] p-1.5 text-[#475569]" aria-hidden="true">{icon}</span>
      </div>
      <p className={'mt-1 whitespace-nowrap text-xl font-semibold tabular-nums xl:text-2xl ' + (tone ?? 'text-[#0F172A]')}>{value}</p>
      {sub ? <p className="text-[11px] text-[#64748B]">{sub}</p> : null}
    </div>
  )
}

function LiveTiles() {
  const t = useLiveTotals()
  const sub = t.routers ? 'now, across ' + (t.routers === 1 ? '1 router' : t.routers + ' routers') : 'waiting for readings'
  return (
    <>
      <Tile icon={<ArrowDown className="h-4 w-4" />} name="Download" value={t.routers ? rate(t.downBps) : '—'} sub={sub} tone="text-[#2563EB]" />
      <Tile icon={<ArrowUp className="h-4 w-4" />} name="Upload" value={t.routers ? rate(t.upBps) : '—'} sub={sub} tone="text-[#16A34A]" />
    </>
  )
}

export function NetworkBoard({
  routers, totals, checkedAgo, pending,
}: {
  routers: NetworkRouter[]
  totals: Totals
  checkedAgo: string | null
  pending: number
}) {
  const [filter, setFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')
  const [view, setView] = useState<'grid' | 'list'>('grid')
  const [refreshing, startRefresh] = useTransition()
  const nav = useRouter()

  const online = routers.filter((r) => r.status === 'up').length
  const offline = routers.filter(isOffline).length
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return routers.filter((r) => {
      if (filter === 'online' && r.status !== 'up') return false
      if (filter === 'offline' && !isOffline(r)) return false
      return !q || r.name.toLowerCase().includes(q) || r.tunnelIp.includes(q)
    })
  }, [routers, filter, query])
  const shownIds = new Set(shown.map((r) => r.id))

  const chip = (f: Filter, text: string) => (
    <button
      type="button"
      onClick={() => setFilter(f)}
      aria-pressed={filter === f}
      className={
        'rounded-lg px-3 py-1.5 text-[13px] font-medium transition ' +
        (filter === f ? 'bg-[#0F172A] text-[#ffffff]' : 'bg-[#F1F5F9] text-[#334155] hover:bg-[#E2E8F0]')
      }
    >
      {text}
    </button>
  )
  const iconButton =
    'rounded-lg border border-[#E2E8F0] bg-white p-2 text-[#475569] hover:bg-[#F1F5F9] ' +
    'focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#2563EB]'

  return (
    <NetworkLiveProvider>
      <div className="space-y-5">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4 2xl:grid-cols-8">
          <Tile icon={<Router className="h-4 w-4" />} name="Routers" value={routers.length} sub={pending ? pending + ' being set up' : 'on the tunnel'} />
          <Tile
            icon={<CheckCircle2 className="h-4 w-4" />}
            name="Online"
            value={totals.up}
            tone={totals.up ? 'text-[#16A34A]' : undefined}
            sub={routers.length ? Math.round((totals.up / routers.length) * 100) + '% answering' : undefined}
          />
          <Tile
            icon={<XCircle className="h-4 w-4" />}
            name="Offline"
            value={totals.down}
            tone={totals.down ? 'text-[#DC2626]' : undefined}
            sub={totals.down ? 'not answering' : 'none down'}
          />
          <Tile icon={<Users className="h-4 w-4" />} name="Customers" value={totals.customersDay} sub="connected, last 24 h" />
          <LiveTiles />
          <Tile
            icon={<Database className="h-4 w-4" />}
            name="Data today"
            value={totals.usage ? formatBytes(totals.usage.today) : '—'}
            sub="all routers"
          />
          <Tile
            icon={<Database className="h-4 w-4" />}
            name="This month"
            value={totals.usage ? formatBytes(totals.usage.month) : '—'}
            sub="all routers"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[#E2E8F0] bg-white px-3 py-2.5 shadow-[0_1px_2px_rgba(15,23,42,0.06)]">
          {chip('all', 'All routers (' + routers.length + ')')}
          {chip('online', 'Online (' + online + ')')}
          {chip('offline', 'Offline (' + offline + ')')}
          <label className="relative ml-auto min-w-[180px] flex-1 sm:max-w-xs">
            <span className="sr-only">Search routers</span>
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#94A3B8]" aria-hidden="true" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search by name or address"
              className="w-full rounded-lg border border-[#E2E8F0] bg-white py-1.5 pl-8 pr-3 text-[13px] text-[#0F172A] placeholder:text-[#94A3B8] focus:border-[#2563EB] focus:outline-none"
            />
          </label>
          <button
            type="button"
            onClick={() => setView(view === 'grid' ? 'list' : 'grid')}
            className={iconButton}
            aria-label={view === 'grid' ? 'Show one router per row' : 'Show routers side by side'}
            title={view === 'grid' ? 'One per row' : 'Side by side'}
          >
            {view === 'grid' ? <List className="h-4 w-4" /> : <LayoutGrid className="h-4 w-4" />}
          </button>
          <button
            type="button"
            onClick={() => startRefresh(() => nav.refresh())}
            className={iconButton}
            aria-label="Refresh the figures"
            title="Refresh"
          >
            <RefreshCw className={'h-4 w-4 ' + (refreshing ? 'animate-spin' : '')} />
          </button>
          <span className="hidden text-[11px] text-[#64748B] lg:inline">
            {checkedAgo ? 'Tunnels checked ' + checkedAgo : 'Tunnel status not reported'}
          </span>
        </div>

        {!checkedAgo ? (
          // A STALE REPORTING JOB IS NOT AN OUTAGE. Painting every router red
          // instead would send someone up a tower that is perfectly fine.
          <div className="rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-4 py-3">
            <p className="text-sm font-semibold text-[#92400E]">Tunnel status is not being reported</p>
            <p className="mt-1 text-xs leading-relaxed text-[#92400E]/80">
              The routers below may be perfectly fine — we are not being told either way. The figures
              about customers still come from live accounting and are current.
            </p>
          </div>
        ) : null}

        {routers.length === 0 ? (
          <div className="rounded-xl border border-[#E2E8F0] bg-white px-4 py-10 text-center">
            <p className="text-sm text-[#0F172A]">No routers on the tunnel yet.</p>
            <Link
              href="/dashboard/settings/tunnels"
              className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-2 text-sm font-semibold text-[#ffffff] hover:bg-[#1D4ED8]"
            >
              <Plus className="h-4 w-4" /> Add router
            </Link>
          </div>
        ) : (
          <>
            {shown.length === 0 ? (
              <p className="rounded-xl border border-[#E2E8F0] bg-white px-4 py-6 text-center text-sm text-[#64748B]">
                No router matches. Clear the search or pick All routers.
              </p>
            ) : null}
            {/* Every card stays mounted and the ones filtered out are hidden,
                so a router's traffic graph keeps its history while it is out
                of view. */}
            <div className={'grid gap-5 ' + (view === 'grid' ? 'xl:grid-cols-2 min-[1900px]:grid-cols-3' : '')}>
              {routers.map((r) => (
                <div key={r.id} className={shownIds.has(r.id) ? 'min-w-0' : 'hidden'}>
                  <RouterCard router={r} accounting={totals.accounting} />
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </NetworkLiveProvider>
  )
}
