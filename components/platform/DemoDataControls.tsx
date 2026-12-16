'use client'

import { useState, useTransition } from 'react'

import { resetDemoNow, saveDemoNow, type DemoDataResult } from '@/app/actions/demo-access'

const when = (iso: string) =>
  new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/Jamaica' })

/**
 * The demo company's data: put back every night at 3 AM to a saved starting
 * point, with every date moved up to today.
 */
export function DemoDataControls({ name, resetAt, savedAt }: { name: string; resetAt: string | null; savedAt: string | null }) {
  const [pending, start] = useTransition()
  const [msg, setMsg] = useState<DemoDataResult | null>(null)
  const [confirm, setConfirm] = useState<'reset' | 'save' | null>(null)
  const run = (fn: () => Promise<DemoDataResult>) =>
    start(async () => {
      setConfirm(null)
      setMsg(await fn())
    })
  const btn = 'rounded-lg bg-gray-800 px-3 py-1.5 text-xs font-semibold text-gray-200 transition hover:bg-gray-700 disabled:opacity-50'

  return (
    <section className="rounded-xl border border-gray-800 bg-gray-900 p-5">
      <h2 className="text-sm font-semibold text-white">{name}&apos;s data</h2>
      <p className="mt-1 max-w-3xl text-xs text-gray-500">
        Every night at 3 AM, {name} goes back to its starting point, so each person sees it clean. Dates move up to
        the day it is put back, so payments stay recent and the charts end today.
        {savedAt ? ' Starting point saved ' + when(savedAt) + '.' : ' No starting point is saved yet.'}
        {resetAt ? ' Last put back ' + when(resetAt) + '.' : ''}
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {confirm === 'reset' ? (
          <>
            <span className="text-xs text-amber-300">Undo everything done in {name} since the starting point?</span>
            <button type="button" className={btn + ' bg-amber-700 text-white hover:bg-amber-600'} disabled={pending} onClick={() => run(resetDemoNow)}>
              Yes, put it back
            </button>
            <button type="button" className={btn} onClick={() => setConfirm(null)}>Cancel</button>
          </>
        ) : confirm === 'save' ? (
          <>
            <span className="text-xs text-amber-300">Make {name} as it is right now the starting point?</span>
            <button type="button" className={btn + ' bg-amber-700 text-white hover:bg-amber-600'} disabled={pending} onClick={() => run(saveDemoNow)}>
              Yes, save it
            </button>
            <button type="button" className={btn} onClick={() => setConfirm(null)}>Cancel</button>
          </>
        ) : (
          <>
            <button type="button" className={btn} disabled={pending || !savedAt} onClick={() => setConfirm('reset')}>
              Put back now
            </button>
            <button type="button" className={btn} disabled={pending} onClick={() => setConfirm('save')}>
              Save as it is now
            </button>
          </>
        )}
        {pending ? <span className="text-xs text-gray-400">Working…</span> : null}
        {msg ? <span className={'text-xs ' + (msg.ok ? 'text-green-400' : 'text-red-400')}>{msg.ok ? msg.message : msg.error}</span> : null}
      </div>
    </section>
  )
}
