'use client'

import { MoreHorizontal } from 'lucide-react'
import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'

import { useLive } from '@/components/network/NetworkLive'
import { RouterLive } from '@/components/network/RouterLive'
import { SetupLine } from '@/components/settings/RouterTunnelsManager'
import type { NetworkRouter } from '@/lib/data/network'
import { formatBytes } from '@/lib/radius/format'

/**
 * One router on the Network page, top to bottom: who it is, its front panel,
 * its traffic, its health, what it carried and who connected through it.
 *
 * THE STATUS PILL IS THE TUNNEL AND NOTHING ELSE. It says whether the router
 * is answering us right now. What it has been doing for customers is reported
 * separately below, because the two can disagree and the disagreement is the
 * interesting part — a router holding its tunnel with no customer connecting
 * for six hours is a tower down behind a healthy router.
 */

const PILL: Record<NetworkRouter['status'], { dot: string; text: string; bg: string }> = {
  up: { dot: 'bg-[#16A34A]', text: 'text-[#15803D]', bg: 'bg-[#DCFCE7]' },
  down: { dot: 'bg-[#DC2626]', text: 'text-[#B91C1C]', bg: 'bg-[#FEE2E2]' },
  never: { dot: 'bg-[#DC2626]', text: 'text-[#B91C1C]', bg: 'bg-[#FEE2E2]' },
  waiting: { dot: 'bg-[#94A3B8]', text: 'text-[#475569]', bg: 'bg-[#F1F5F9]' },
  not_on_server: { dot: 'bg-[#F59E0B]', text: 'text-[#B45309]', bg: 'bg-[#FEF3C7]' },
  unknown: { dot: 'bg-[#94A3B8]', text: 'text-[#475569]', bg: 'bg-[#F1F5F9]' },
}

const WORD: Record<NetworkRouter['status'], string> = {
  up: 'Online',
  down: 'Offline',
  never: 'Never connected',
  waiting: 'Setting up',
  not_on_server: 'Needs attention',
  unknown: 'Status unknown',
}

const label = 'text-[11px] font-medium text-[#64748B]'

/** Oldest hour on the left, the hour we are in on the right. */
function HourBar({ hours }: { hours: boolean[] }) {
  return (
    <div className="flex gap-[2px]" aria-hidden="true">
      {hours.map((on, i) => (
        <span key={i} className={'h-4 flex-1 rounded-[2px] ' + (on ? 'bg-[#2563EB]/70' : 'bg-[#E2E8F0]')} />
      ))}
    </div>
  )
}

function Menu({ router }: { router: NetworkRouter }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [open])
  const item = 'block px-3 py-2 text-[13px] text-[#0F172A] hover:bg-[#F1F5F9]'
  return (
    <div ref={box} className="relative">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-label={'Actions for ' + router.name}
        aria-expanded={open}
        className="rounded-md p-1 text-[#64748B] hover:bg-[#F1F5F9] hover:text-[#0F172A] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#2563EB]"
      >
        <MoreHorizontal className="h-4 w-4" />
      </button>
      {open ? (
        <div className="absolute right-0 z-20 mt-1 w-52 overflow-hidden rounded-lg border border-[#E2E8F0] bg-white py-1 shadow-lg">
          <Link href="/dashboard/settings/tunnels" className={item}>Router setup and speeds</Link>
          <Link href="/dashboard/network/olts" className={item}>OLTs</Link>
          <Link href="/dashboard/network/devices" className={item}>Radios and devices</Link>
        </div>
      ) : null}
    </div>
  )
}

function Figure({ name, value, sub }: { name: string; value: string | number; sub?: string }) {
  return (
    <div>
      <dt className={label}>{name}</dt>
      <dd className="mt-0.5 text-base font-semibold tabular-nums text-[#0F172A]">{value}</dd>
      {sub ? <dd className="text-[11px] tabular-nums text-[#64748B]">{sub}</dd> : null}
    </div>
  )
}

export function RouterCard({ router, accounting }: { router: NetworkRouter; accounting: boolean }) {
  const a = router.activity
  const live = useLive(router.id)
  const pill = PILL[router.status]

  const figures = (
    <>
      <dl className="mt-5 grid grid-cols-2 gap-4 border-t border-[#E2E8F0] pt-4 sm:grid-cols-3">
        {router.usage ? (
          <>
            <Figure
              name="Data today"
              value={formatBytes(router.usage.todayDown + router.usage.todayUp)}
              sub={formatBytes(router.usage.todayDown) + ' down · ' + formatBytes(router.usage.todayUp) + ' up'}
            />
            <Figure
              name="This month"
              value={formatBytes(router.usage.monthDown + router.usage.monthUp)}
              sub={router.usage.customers + ' customers measured'}
            />
          </>
        ) : router.hasLogin ? (
          <div className="col-span-2 text-[12px] text-[#64748B]">
            No data usage recorded yet. The first figures appear about ten minutes after setup.
          </div>
        ) : null}
        {accounting ? <Figure name="Customers, 24 h" value={a.customersDay} /> : null}
        {accounting ? <Figure name="New, last hour" value={a.sessionsHour} /> : null}
        {accounting ? <Figure name="Last connection" value={router.lastConnectionAgo ?? '—'} /> : null}
      </dl>

      {accounting ? (
        <div className="mt-4">
          <p className={label + ' mb-1.5'}>Customers connecting, last 24 hours</p>
          <HourBar hours={a.hours} />
          <div className="mt-1 flex justify-between text-[10px] text-[#94A3B8]">
            <span>24 h ago</span>
            <span>now</span>
          </div>
          {router.silent ? (
            <p className="mt-2 text-[12px] text-[#B45309]">No customer has connected through this router in 24 hours.</p>
          ) : null}
          {!a.interim && !router.silent ? (
            <p className="mt-2 text-[11px] text-[#64748B]">
              A live count of who is online needs Interim Update switched on in this router&apos;s RADIUS
              accounting. Until then these figures count connections over the last day.
            </p>
          ) : null}
        </div>
      ) : null}
    </>
  )

  return (
    <section
      className={
        'min-w-0 rounded-xl border border-[#E2E8F0] bg-white p-5 shadow-[0_1px_2px_rgba(15,23,42,0.06)] ' +
        (router.revoked ? 'opacity-60' : '')
      }
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="truncate text-lg font-semibold text-[#0F172A]">{router.name}</h3>
          <p className="mt-0.5 truncate text-[13px] text-[#64748B]">
            {live?.board ? live.board + ' · ' : ''}
            <span className="font-mono">{router.tunnelIp}</span>
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <span
            title={router.statusText}
            className={'flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] font-semibold ' + pill.bg + ' ' + pill.text}
          >
            <span className={'h-2 w-2 rounded-full ' + pill.dot} aria-hidden="true" />
            {router.revoked ? 'Revoked' : WORD[router.status]}
          </span>
          <Menu router={router} />
        </div>
      </div>

      {!router.revoked && router.hasLogin && router.status === 'up' ? (
        // Only asked while its tunnel is up: a router that is down cannot
        // answer, and asking it every five seconds would just time out.
        <RouterLive tunnelId={router.id}>{figures}</RouterLive>
      ) : (
        <>
          {!router.revoked && !router.hasLogin ? (
            // The setup command right here, not under Settings (owner's
            // review of network setup with ChatGPT, 25 Dec 2026).
            <div className="mt-4 space-y-2">
              <SetupLine tunnelId={router.id} />
              <p className="text-[11px] text-gray-500">
                {router.status === 'up' ? 'Connected. Waiting for the router to finish setting up…' : 'Waiting for this router to connect. This page updates by itself; you can leave it.'}
              </p>
            </div>
          ) : !router.revoked ? (
            <p className="mt-4 rounded-lg bg-[#F8FAFC] px-3 py-3 text-[12px] text-[#64748B]">{router.statusText}</p>
          ) : null}
          {!router.revoked ? figures : null}
        </>
      )}
    </section>
  )
}
