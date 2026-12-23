'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useMemo, useState, useTransition } from 'react'

import {
  assignSites, confirmConnection, discoveryStatus, helpLater, identifyDevices, keepConnection,
  quickAddSite, startDiscovery, stopDiscovery, type DiscoveryResult,
} from '@/app/actions/discovery'
import { Modal } from '@/components/settings/Modal'
import type { DiscoveryJob, HelpItem, HelpProblem, StageKey } from '@/lib/network/discovery-job'

/**
 * DISCOVERY AND "NEEDS YOUR HELP" (network upgrade phase 2). Screens and words
 * as agreed with ChatGPT (docs/network-upgrade.md), with its review of 23 Dec:
 * help items grouped into tasks, bulk site assignment and identification,
 * results folding into a one-line summary, one discovery button.
 */

const STAGES: { key: StageKey; label: string }[] = [
  { key: 'routers', label: 'Reading your routers' },
  { key: 'equipment', label: 'Finding equipment' },
  { key: 'identify', label: 'Identifying equipment models' },
  { key: 'connections', label: 'Mapping connections' },
  { key: 'access', label: 'Checking management access' },
]

const STATUS_TITLE: Record<DiscoveryJob['status'], string> = {
  queued: 'Discovery is waiting to start',
  running: 'Discovering your network',
  completed: 'Discovery complete',
  partial: 'Discovery complete — some equipment could not be reached',
  failed: 'Discovery could not finish',
  cancelled: 'Discovery stopped',
}

/** Tasks, most urgent first. Faults are amber; housekeeping is not. */
const TASKS: { p: HelpProblem; label: string; blurb: string; button: string; fault?: boolean }[] = [
  { p: 'unreachable', label: 'Equipment not answering', blurb: 'Check equipment that cannot be reached.', button: 'Investigate', fault: true },
  { p: 'review_connection', label: 'Connection changes', blurb: 'New information differs from a connection on record.', button: 'Review', fault: true },
  { p: 'duplicate', label: 'Possible duplicates', blurb: 'The same equipment may be listed twice.', button: 'Compare' },
  { p: 'connect_router', label: 'Routers to connect', blurb: 'Routers ISPMan can see but cannot read yet.', button: 'Connect' },
  { p: 'add_login', label: 'Add login details', blurb: 'Equipment ISPMan cannot log in to.', button: 'Add login' },
  { p: 'confirm_connection', label: 'Confirm connections', blurb: 'Verify how equipment is connected.', button: 'Review' },
  { p: 'identify', label: 'Identify equipment', blurb: 'Confirm equipment types and models.', button: 'Identify' },
  { p: 'assign_site', label: 'Assign sites', blurb: 'Equipment without an assigned location.', button: 'Assign sites' },
]

const ago = (iso: string | null) => {
  if (!iso) return ''
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000))
  if (s < 60) return 'just now'
  const m = Math.round(s / 60)
  if (m < 60) return m + (m === 1 ? ' minute ago' : ' minutes ago')
  const h = Math.round(m / 60)
  if (h < 48) return h + (h === 1 ? ' hour ago' : ' hours ago')
  return Math.round(h / 24) + ' days ago'
}
const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : ''

const btn = 'inline-flex items-center rounded-lg px-3 py-1.5 text-xs font-semibold transition disabled:opacity-50'
const primary = btn + ' bg-blue-600 text-white hover:bg-blue-500'
const quiet = btn + ' bg-gray-800 text-gray-200 hover:bg-gray-700'
const field = 'rounded-md border border-gray-700 bg-gray-950 px-2 py-1.5 text-xs text-gray-100'
const done = (j: DiscoveryJob | null) => Boolean(j && !['queued', 'running'].includes(j.status))

export type SiteOption = { id: number; name: string }

const DISMISS_KEY = 'ispman.discovery.dismissed'
const readDismissed = () => {
  try { return Number(localStorage.getItem(DISMISS_KEY)) || 0 } catch { return 0 }
}

export function DiscoveryPanel({
  latest, routers, help, sites, canManage, demo = false, showHelp = true, onReviewHelp, startOpen, onStartOpen, breakdown,
}: {
  latest: DiscoveryJob | null
  routers: { id: number; name: string }[]
  help: HelpItem[]
  sites: SiteOption[]
  canManage: boolean
  demo?: boolean
  /** False when the page shows the help list in its own tab. */
  showHelp?: boolean
  /** "Review network issues" on a page with tabs: switch to the help tab. */
  onReviewHelp?: () => void
  /** When the page has its own Discover devices button in its header. */
  startOpen?: boolean
  onStartOpen?: (open: boolean) => void
  /** Equipment on the list, split, for the one-line summary. */
  breakdown?: { infrastructure: number; customer: number }
}) {
  const router = useRouter()
  const [job, setJob] = useState<DiscoveryJob | null>(latest)
  const [startingOwn, setStartingOwn] = useState(false)
  const controlled = onStartOpen !== undefined
  const starting = controlled ? Boolean(startOpen) : startingOwn
  const setStarting = (v: boolean) => (controlled ? onStartOpen!(v) : setStartingOwn(v))
  const [collapsed, setCollapsed] = useState(false)
  const [dismissed, setDismissed] = useState(0)
  const [msg, setMsg] = useState<string | null>(null)
  const [pending, start] = useTransition()

  useEffect(() => {
    const t = setTimeout(() => setDismissed(readDismissed()), 0)
    return () => clearTimeout(t)
  }, [])
  useEffect(() => {
    if (!job || done(job)) return
    const t = setInterval(async () => {
      const next = await discoveryStatus(job.id)
      if (next) {
        setJob(next)
        if (done(next)) router.refresh()
      }
    }, 2500)
    return () => clearInterval(t)
  }, [job, router])

  const dismiss = () => {
    if (!job) return
    setDismissed(job.id)
    try { localStorage.setItem(DISMISS_KEY, String(job.id)) } catch { /* the summary just stays open */ }
  }
  const running = job && !done(job)
  const showResults = job && done(job) && dismissed !== job.id

  return (
    <section className="space-y-4">
      {running ? (
        <Progress job={job} demo={demo} collapsed={collapsed} onCollapse={() => setCollapsed(!collapsed)} onStop={() => start(async () => { await stopDiscovery(job.id) })} canManage={canManage} pending={pending} />
      ) : showResults ? (
        <Results job={job} demo={demo} openHelp={help.filter((h) => h.status === 'open').length} onDone={dismiss} onReviewHelp={onReviewHelp} breakdown={breakdown} />
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-gray-800 bg-gray-900 px-4 py-3">
          <div className="min-w-0">
            {job ? (
              <>
                <p className="text-sm font-medium text-white">Last discovery {job.status === 'failed' ? 'could not finish' : job.status === 'cancelled' ? 'was stopped' : 'completed'}</p>
                <p className="text-xs text-gray-400">
                  {when(job.finishedAt ?? job.createdAt)} · {job.counts.found ?? 0} devices
                  {breakdown ? ' · ' + breakdown.infrastructure + ' infrastructure · ' + breakdown.customer + ' customer devices' : ''}
                  {' · '}{job.counts.added ? job.counts.added + ' new' : 'No new equipment'}
                  {' · '}
                  <button type="button" className="text-blue-400 hover:underline" onClick={() => { setDismissed(0); try { localStorage.removeItem(DISMISS_KEY) } catch { /* fine */ } }}>View results</button>
                </p>
              </>
            ) : (
              <>
                <p className="text-sm font-medium text-white">Discover your network</p>
                <p className="text-xs text-gray-400">Find equipment, identify models and learn how your network is connected.</p>
              </>
            )}
          </div>
          {canManage && !controlled ? <button type="button" className={primary} onClick={() => setStarting(true)}>Discover devices</button> : null}
        </div>
      )}

      {msg ? <p className="text-xs text-red-400">{msg}</p> : null}

      {showHelp ? <NeedsHelp items={help} sites={sites} canManage={canManage} /> : null}

      {starting ? (
        <StartModal
          routers={routers}
          demo={demo}
          onClose={() => setStarting(false)}
          onStart={(scope, routerId) =>
            start(async () => {
              const res = await startDiscovery(scope, routerId)
              if (!res.ok) return setMsg(res.error)
              setMsg(null)
              setStarting(false)
              setCollapsed(false)
              const first = res.jobId ? await discoveryStatus(res.jobId) : null
              if (first) setJob(first)
            })
          }
          pending={pending}
        />
      ) : null}
    </section>
  )
}

const DEMO_NOTE = 'This demo uses recorded equipment data. Nothing is contacted.'

function StartModal({
  routers, demo, onClose, onStart, pending,
}: {
  routers: { id: number; name: string }[]
  demo: boolean
  onClose: () => void
  onStart: (scope: 'all' | 'router', routerId: number | null) => void
  pending: boolean
}) {
  const [scope, setScope] = useState<'all' | 'router'>('all')
  const [routerId, setRouterId] = useState<number | null>(routers[0]?.id ?? null)
  const one = routers.length === 1
  return (
    <Modal title="Discover your network" onClose={onClose}>
      <div className="space-y-4 text-sm">
        <p className="text-gray-400">Find equipment, identify models and learn how your network is connected.</p>
        <ul className="space-y-1.5 text-xs text-gray-300">
          <li>✓ {one ? 'ISPMan will read ' + routers[0].name : routers.length + ' routers available'}</li>
          <li>✓ No equipment settings will be changed</li>
        </ul>
        {demo ? <p className="rounded-md bg-blue-500/10 px-3 py-2 text-xs text-blue-200">{DEMO_NOTE}</p> : null}
        {one || routers.length === 0 ? null : (
          <fieldset className="space-y-2">
            <legend className="mb-1 text-xs font-medium text-gray-300">Where should ISPMan look?</legend>
            <label className="flex items-center gap-2 text-gray-200">
              <input type="radio" checked={scope === 'all'} onChange={() => setScope('all')} />
              All connected routers (recommended)
            </label>
            <label className="flex items-center gap-2 text-gray-200">
              <input type="radio" checked={scope === 'router'} onChange={() => setScope('router')} />
              A specific router
            </label>
            {scope === 'router' ? (
              <select value={routerId ?? ''} onChange={(e) => setRouterId(Number(e.target.value) || null)} className={'ml-6 ' + field}>
                {routers.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
              </select>
            ) : null}
          </fieldset>
        )}
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" className={quiet} onClick={onClose}>Cancel</button>
          <button type="button" className={primary} disabled={pending || routers.length === 0} onClick={() => onStart(scope, scope === 'router' ? routerId : null)}>
            {pending ? 'Starting…' : 'Start discovery'}
          </button>
        </div>
        {routers.length === 0 ? <p className="text-xs text-amber-300">None of your routers has had its setup command yet.</p> : null}
      </div>
    </Modal>
  )
}

function Count({ n, label }: { n: number | undefined; label: string }) {
  return (
    <div className="rounded-lg bg-gray-950/60 px-3 py-2">
      <div className="text-xl font-semibold tabular-nums text-white">{n ?? 0}</div>
      <div className="text-[11px] text-gray-400">{label}</div>
    </div>
  )
}

function Progress({
  job, demo, collapsed, onCollapse, onStop, canManage, pending,
}: {
  job: DiscoveryJob
  demo: boolean
  collapsed: boolean
  onCollapse: () => void
  onStop: () => void
  canManage: boolean
  pending: boolean
}) {
  const word = { waiting: 'Waiting', running: 'In progress', done: 'Complete' } as const
  return (
    <div className="rounded-xl border border-blue-900/60 bg-gray-900 p-4" aria-live="polite">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-white">{STATUS_TITLE[job.status]}</h2>
          <p className="text-xs text-gray-400">Started {ago(job.startedAt ?? job.createdAt)}{demo ? ' · ' + DEMO_NOTE : ''}</p>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" className="text-xs text-gray-400 hover:text-gray-200" onClick={onCollapse}>
            {collapsed ? 'Show progress' : 'Continue working'}
          </button>
          {canManage ? <button type="button" className={quiet} onClick={onStop} disabled={pending}>Stop discovery</button> : null}
        </div>
      </div>
      {collapsed ? null : (
        <div className="mt-3 grid gap-4 md:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
          <ol className="space-y-1.5">
            {STAGES.map((s) => {
              const st = job.stages[s.key] ?? 'waiting'
              return (
                <li key={s.key} className={'grid grid-cols-[1fr_auto] items-center gap-3 rounded-md px-2 py-1 text-xs ' + (st === 'running' ? 'bg-blue-500/10' : '')}>
                  <span className={st === 'running' ? 'font-semibold text-white' : st === 'done' ? 'text-gray-300' : 'text-gray-500'}>
                    <span className={'mr-2 inline-block h-2 w-2 rounded-full ' + (st === 'done' ? 'bg-emerald-400' : st === 'running' ? 'animate-pulse bg-blue-400' : 'bg-gray-700')} />
                    {s.label}
                  </span>
                  <span className={st === 'done' ? 'text-emerald-400' : st === 'running' ? 'font-semibold text-blue-300' : 'text-gray-500'}>{word[st]}</span>
                </li>
              )
            })}
          </ol>
          <div className="space-y-2">
            <div className="grid grid-cols-3 gap-2">
              <Count n={job.counts.found} label="Devices found" />
              <Count n={job.counts.identified} label="Identified" />
              <Count n={job.counts.connections} label="Connections found" />
            </div>
            <p className="text-xs text-gray-500">You can leave this page. Discovery will continue in the background.</p>
          </div>
        </div>
      )}
    </div>
  )
}

function Results({ job, demo, openHelp, onDone, onReviewHelp, breakdown }: { job: DiscoveryJob; demo: boolean; openHelp: number; onDone: () => void; onReviewHelp?: () => void; breakdown?: { infrastructure: number; customer: number } }) {
  const bad = job.status === 'failed' || job.status === 'cancelled'
  const added = job.counts.added ?? 0
  return (
    <div className={'rounded-xl border bg-gray-900 p-4 ' + (bad ? 'border-amber-900/60' : 'border-gray-800')}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-white">{STATUS_TITLE[job.status]}</h2>
          <p className="text-xs text-gray-400">
            {(job.counts.routers ?? 0) + ((job.counts.routers ?? 0) === 1 ? ' router' : ' routers') + ' checked · Completed ' + ago(job.finishedAt)}
            {demo ? ' · ' + DEMO_NOTE : ''}
          </p>
        </div>
        <button type="button" aria-label="Close the results" className="text-xs text-gray-400 hover:text-gray-200" onClick={onDone}>Close</button>
      </div>
      {job.status === 'failed' && job.error ? <p className="mt-2 text-xs text-amber-300">{job.error}</p> : null}
      {job.failed.length ? <p className="mt-2 text-xs text-amber-300">Could not read: {job.failed.map((f) => f.router).join(', ')}</p> : null}
      {bad && !job.counts.found ? null : (
        <>
          <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Count n={job.counts.found} label="Equipment found" />
            <Count n={added} label="New devices" />
            <Count n={job.counts.known} label="Already known" />
            <Count n={openHelp} label="Need your help" />
          </div>
          <div className="mt-3 text-xs">
            <p className="font-medium text-gray-200">What ISPMan learned</p>
            <ul className="mt-1 space-y-0.5 text-gray-400">
              {breakdown ? <li>{breakdown.infrastructure} infrastructure · {breakdown.customer} customer devices on the list</li> : null}
              <li>{job.counts.identified ?? 0} equipment models identified</li>
              <li>{job.counts.connections ?? 0} network connections found</li>
              {job.counts.review ? <li className="text-amber-300">{job.counts.review} existing connections need review</li> : null}
            </ul>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            {added > 0 ? (
              <a href="#new" className={primary}>Review new equipment</a>
            ) : openHelp > 0 ? (
              onReviewHelp ? (
                <button type="button" className={primary} onClick={onReviewHelp}>Review network issues</button>
              ) : (
                <a href="#help" className={primary}>Review network issues</a>
              )
            ) : (
              <button type="button" className={primary} onClick={onDone}>Done</button>
            )}
          </div>
        </>
      )}
    </div>
  )
}

/* ------------------------------ Needs your help ------------------------------ */

export function NeedsHelp({ items, sites, canManage }: { items: HelpItem[]; sites: SiteOption[]; canManage: boolean }) {
  const [showLater, setShowLater] = useState(false)
  const [task, setTask] = useState<HelpProblem | null>(null)
  const open = items.filter((i) => i.status === 'open')
  const later = items.filter((i) => i.status === 'later')
  const list = showLater ? later : open
  const tasks = TASKS.map((t) => ({ ...t, items: list.filter((i) => i.problem === t.p) })).filter((t) => t.items.length)
  if (items.length === 0) return null
  const active = tasks.find((t) => t.p === task)

  return (
    <div id="help" className="rounded-xl border border-gray-800 bg-gray-900">
      <div className="flex flex-wrap items-start justify-between gap-2 px-4 pt-4">
        <div>
          <h2 className="text-sm font-semibold text-white">{showLater ? 'Set aside for later' : 'Needs your help'}</h2>
          <p className="text-xs text-gray-400">
            {list.length} {list.length === 1 ? 'item' : 'items'} · {tasks.length} {tasks.length === 1 ? 'task' : 'tasks'}
            {showLater ? '' : ' · Help ISPMan better understand your network.'}
          </p>
        </div>
        {later.length || showLater ? (
          <button type="button" className="text-xs text-blue-400 hover:underline" onClick={() => setShowLater(!showLater)}>
            {showLater ? 'Back to the list' : 'View deferred items (' + later.length + ')'}
          </button>
        ) : null}
      </div>
      {tasks.length === 0 ? <p className="px-4 pb-4 pt-2 text-xs text-gray-500">Nothing needs you right now.</p> : null}
      <ul className="mt-2 divide-y divide-gray-800">
        {tasks.map((t) => (
          <li key={t.p} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
            <div className="flex min-w-0 items-center gap-3">
              <span className={'min-w-8 rounded-full px-2 py-0.5 text-center text-xs font-semibold tabular-nums ' + (t.fault ? 'bg-amber-500/20 text-amber-300' : 'bg-gray-800 text-gray-300')}>
                {t.items.length}
              </span>
              <span className="min-w-0">
                <span className="block text-sm text-gray-100">{t.label}</span>
                <span className="block text-xs text-gray-500">{t.items.length === 1 ? t.items[0].title : t.blurb}</span>
              </span>
            </div>
            <button type="button" className={t.fault ? primary : quiet} onClick={() => setTask(t.p)}>{t.button}</button>
          </li>
        ))}
      </ul>

      {active ? (
        active.p === 'assign_site' && canManage ? (
          <BulkAssign items={active.items} sites={sites} onClose={() => setTask(null)} />
        ) : active.p === 'identify' && canManage ? (
          <BulkIdentify items={active.items} onClose={() => setTask(null)} />
        ) : (
          <Modal title={active.label} onClose={() => setTask(null)} wide>
            <ul className="max-h-[65vh] space-y-2 overflow-y-auto">
              {active.items.slice(0, 100).map((i) => <HelpRow key={i.id} item={i} canManage={canManage} />)}
            </ul>
          </Modal>
        )
      ) : null}
    </div>
  )
}

function HelpRow({ item, canManage }: { item: HelpItem; canManage: boolean }) {
  const router = useRouter()
  const [pending, start] = useTransition()
  const [res, setRes] = useState<DiscoveryResult | null>(null)
  const id = Number(item.subject.split(':')[1])
  const run = (fn: () => Promise<DiscoveryResult>) =>
    start(async () => {
      const r = await fn()
      setRes(r)
      if (r.ok) router.refresh()
    })
  const later = () => run(() => helpLater(item.id, item.status !== 'later'))

  return (
    <li className="rounded-lg border border-gray-800 bg-gray-950/40 p-3 text-xs">
      <p className="text-sm text-gray-100">{item.title}</p>
      {item.detail ? <p className="text-gray-500">{item.detail}</p> : null}
      <div className="mt-2 space-y-2 text-gray-300">
        {item.problem === 'review_connection' ? (
          <>
            <p>ISPMan found new information that differs from this connection. Your existing connection has not been changed.</p>
            {canManage ? (
              <div className="flex flex-wrap gap-2">
                <button type="button" className={primary} disabled={pending} onClick={() => run(() => keepConnection(id))}>Keep existing connection</button>
                <Link href="/dashboard/network/sites" className={quiet}>Correct connection manually</Link>
                <button type="button" className={quiet} onClick={later}>Decide later</button>
              </div>
            ) : null}
          </>
        ) : item.problem === 'confirm_connection' && item.subject.startsWith('port:') ? (
          <>
            <p>Use Edit map on the network map to connect each one where it really plugs in.</p>
            <div className="flex flex-wrap gap-2">
              <Link href="/dashboard/network/overview" className={primary}>Open the map</Link>
              {canManage ? <button type="button" className={quiet} onClick={later}>{item.status === 'later' ? 'Bring back' : 'Do this later'}</button> : null}
            </div>
          </>
        ) : item.problem === 'confirm_connection' ? (
          <>
            <p>It may be connected through other equipment. Is this right?</p>
            {canManage ? (
              <div className="flex flex-wrap gap-2">
                <button type="button" className={primary} disabled={pending} onClick={() => run(() => confirmConnection(id))}>Confirm connection</button>
                <Link href="/dashboard/network/overview" className={quiet}>Correct it on the map</Link>
                <button type="button" className={quiet} onClick={later}>{item.status === 'later' ? 'Bring back' : 'Do this later'}</button>
              </div>
            ) : null}
          </>
        ) : item.problem === 'connect_router' ? (
          <>
            <p>Connecting this router lets ISPMan see the equipment behind it and check it is working. It takes one setup command, pasted into the router.</p>
            {canManage ? (
              <div className="flex flex-wrap gap-2">
                <Link href="/dashboard/settings/tunnels" className={primary}>Connect router</Link>
                <button type="button" className={quiet} onClick={later}>{item.status === 'later' ? 'Bring back' : 'Do this later'}</button>
              </div>
            ) : null}
          </>
        ) : item.problem === 'unreachable' ? (
          <>
            <p>ISPMan checks it again by itself every few minutes. If it stays down, check its power and cable, or the link that feeds it.</p>
            {canManage ? <button type="button" className={quiet} onClick={later}>{item.status === 'later' ? 'Bring back' : 'Do this later'}</button> : null}
          </>
        ) : item.problem === 'duplicate' ? (
          <>
            <p>These may be the same equipment listed twice. Remove the one that is wrong from the list below.</p>
            {canManage ? <button type="button" className={quiet} onClick={later}>{item.status === 'later' ? 'Bring back' : 'Do this later'}</button> : null}
          </>
        ) : null}
        {res && !res.ok ? <p className="text-red-400">{res.error}</p> : null}
        {res && res.ok && res.message ? <p className="text-emerald-400">{res.message}</p> : null}
      </div>
    </li>
  )
}

/* ------------------------------ Bulk screens ------------------------------ */

type Row = { item: HelpItem; id: number; name: string; model: string | null; ip: string | null; kind: string; brand: string | null }

const rowsOf = (items: HelpItem[]): Row[] =>
  items.map((i) => ({
    item: i,
    id: Number(i.subject.split(':')[1]),
    name: String(i.data.name ?? i.title.replace(/^(Choose a site for|Identify)\s+/, '')),
    model: (i.data.model as string | null) ?? null,
    ip: (i.data.ip as string | null) ?? null,
    kind: String(i.data.kind ?? 'other'),
    brand: (i.data.brand as string | null) ?? null,
  }))

/** A site whose name shares a word with the device's name ("Hilltop East" → "Hilltop Water Tank"). */
function suggestSite(name: string, sites: SiteOption[]): SiteOption | null {
  const words = name.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 4)
  for (const s of sites) {
    const sw = s.name.toLowerCase().split(/[^a-z0-9]+/)
    if (words.some((w) => sw.includes(w))) return s
  }
  return null
}

function BulkAssign({ items, sites: initialSites, onClose }: { items: HelpItem[]; sites: SiteOption[]; onClose: () => void }) {
  const router = useRouter()
  const [sites, setSites] = useState(initialSites)
  const rows = useMemo(() => rowsOf(items), [items])
  const [left, setLeft] = useState(rows)
  const [picked, setPicked] = useState<Set<number>>(new Set())
  const [site, setSite] = useState<number | ''>('')
  const [newSite, setNewSite] = useState('')
  const [res, setRes] = useState<string | null>(null)
  const [pending, start] = useTransition()

  // Grouped by suggested site, the unsuggested last.
  const groups = useMemo(() => {
    const by = new Map<string, { site: SiteOption | null; rows: Row[] }>()
    for (const r of left) {
      const s = suggestSite(r.name, sites)
      const k = s ? String(s.id) : ''
      if (!by.has(k)) by.set(k, { site: s, rows: [] })
      by.get(k)!.rows.push(r)
    }
    return [...by.values()].sort((a, b) => Number(!a.site) - Number(!b.site))
  }, [left, sites])

  const toggle = (id: number) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const pickGroup = (g: { site: SiteOption | null; rows: Row[] }) => {
    setPicked(new Set(g.rows.map((r) => r.id)))
    if (g.site) setSite(g.site.id)
  }

  return (
    <Modal title="Assign equipment to sites" onClose={onClose} wide>
      <div className="space-y-3 text-xs">
        <p className="text-gray-400">Select equipment that belongs at the same physical location. {left.length} remaining · {picked.size} selected</p>
        <div className="max-h-[50vh] space-y-3 overflow-y-auto">
          {groups.map((g) => (
            <div key={g.site?.id ?? 'none'} className="rounded-lg border border-gray-800">
              <div className="flex items-center justify-between bg-gray-950/50 px-3 py-2">
                <span className="text-gray-300">{g.site ? 'Suggested: ' + g.site.name : 'No suggestion'}</span>
                <button type="button" className="text-blue-400 hover:underline" onClick={() => pickGroup(g)}>Select these</button>
              </div>
              <ul>
                {g.rows.map((r) => (
                  <li key={r.id} className="flex items-center gap-3 border-t border-gray-800 px-3 py-2">
                    <input type="checkbox" checked={picked.has(r.id)} onChange={() => toggle(r.id)} aria-label={'Select ' + r.name} />
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm text-gray-100">{r.name}</span>
                      <span className="block text-gray-500">{[r.model ?? r.kind, r.ip].filter(Boolean).join(' · ')}</span>
                    </span>
                    <button type="button" className="text-gray-500 hover:text-gray-300" onClick={() => { setLeft((l) => l.filter((x) => x.id !== r.id)); setPicked((p) => { const n = new Set(p); n.delete(r.id); return n }) }}>Skip</button>
                  </li>
                ))}
              </ul>
            </div>
          ))}
          {left.length === 0 ? <p className="text-gray-400">All done.</p> : null}
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t border-gray-800 pt-3">
          <span className="text-gray-300">Assign selected equipment to</span>
          <select value={site} onChange={(e) => setSite(Number(e.target.value) || '')} className={field}>
            <option value="">Choose a site</option>
            {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <button
            type="button"
            className={primary}
            disabled={pending || site === '' || picked.size === 0}
            onClick={() =>
              start(async () => {
                const r = await assignSites([...picked], Number(site))
                setRes(r.ok ? r.message ?? 'Saved.' : r.error)
                if (r.ok) {
                  setLeft((l) => l.filter((x) => !picked.has(x.id)))
                  setPicked(new Set())
                  router.refresh()
                }
              })
            }
          >
            {pending ? 'Saving…' : 'Assign ' + picked.size + (picked.size === 1 ? ' device' : ' devices')}
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input value={newSite} onChange={(e) => setNewSite(e.target.value)} placeholder="New site name" className={field} />
          <button
            type="button"
            className={quiet}
            disabled={pending || !newSite.trim()}
            onClick={() =>
              start(async () => {
                const r = await quickAddSite(newSite)
                if (!r.ok) return setRes(r.error)
                setSites((s) => [...s, { id: r.id, name: r.name }])
                setSite(r.id)
                setNewSite('')
                setRes('Site added.')
              })
            }
          >
            Add site
          </button>
          {res ? <span className="text-gray-400">{res}</span> : null}
        </div>
      </div>
    </Modal>
  )
}

const KINDS: [string, string][] = [
  ['router', 'Router'], ['switch', 'Switch'], ['ap', 'Access point'], ['backhaul', 'Backhaul'],
  ['cpe', 'Customer radio'], ['onu', 'ONU'], ['other', 'Something else'],
]

function BulkIdentify({ items, onClose }: { items: HelpItem[]; onClose: () => void }) {
  const router = useRouter()
  const rows = useMemo(() => rowsOf(items), [items])
  const [left, setLeft] = useState(rows)
  const [picked, setPicked] = useState<Set<number>>(new Set())
  const [kind, setKind] = useState('ap')
  const [maker, setMaker] = useState('')
  const [model, setModel] = useState('')
  const [res, setRes] = useState<string | null>(null)
  const [pending, start] = useTransition()

  // Same maker together: usually the same kind of equipment.
  const groups = useMemo(() => {
    const by = new Map<string, Row[]>()
    for (const r of left) by.set(r.brand ?? '', [...(by.get(r.brand ?? '') ?? []), r])
    return [...by.entries()].sort((a, b) => Number(!a[0]) - Number(!b[0]))
  }, [left])
  const toggle = (id: number) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n })

  return (
    <Modal title="Identify equipment" onClose={onClose} wide>
      <div className="space-y-3 text-xs">
        <p className="text-gray-400">Select equipment that is the same type and model, then say what it is. {left.length} remaining · {picked.size} selected</p>
        <div className="max-h-[50vh] space-y-3 overflow-y-auto">
          {groups.map(([brand, list]) => (
            <div key={brand || 'unknown'} className="rounded-lg border border-gray-800">
              <div className="flex items-center justify-between bg-gray-950/50 px-3 py-2">
                <span className="text-gray-300">{brand ? 'Made by ' + brand : 'Maker not known'}</span>
                <button type="button" className="text-blue-400 hover:underline" onClick={() => { setPicked(new Set(list.map((r) => r.id))); if (brand) setMaker(brand) }}>Select these</button>
              </div>
              <ul>
                {list.map((r) => (
                  <li key={r.id} className="flex items-center gap-3 border-t border-gray-800 px-3 py-2">
                    <input type="checkbox" checked={picked.has(r.id)} onChange={() => toggle(r.id)} aria-label={'Select ' + r.name} />
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm text-gray-100">{r.name}</span>
                      <span className="block text-gray-500">{[r.model, r.ip].filter(Boolean).join(' · ') || 'No address'}</span>
                    </span>
                    <button type="button" className="text-gray-500 hover:text-gray-300" onClick={() => { setLeft((l) => l.filter((x) => x.id !== r.id)); setPicked((p) => { const n = new Set(p); n.delete(r.id); return n }) }}>Skip</button>
                  </li>
                ))}
              </ul>
            </div>
          ))}
          {left.length === 0 ? <p className="text-gray-400">All done.</p> : null}
        </div>
        <div className="grid gap-2 border-t border-gray-800 pt-3 sm:grid-cols-[auto_1fr_1fr_auto]">
          <select value={kind} onChange={(e) => setKind(e.target.value)} className={field}>
            {KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
          <input value={maker} onChange={(e) => setMaker(e.target.value)} placeholder="Maker (e.g. Ubiquiti)" className={field} />
          <input value={model} onChange={(e) => setModel(e.target.value)} placeholder="Model (e.g. LiteBeam 5AC)" className={field} />
          <button
            type="button"
            className={primary}
            disabled={pending || picked.size === 0}
            onClick={() =>
              start(async () => {
                const r = await identifyDevices([...picked], kind, maker, model)
                setRes(r.ok ? r.message ?? 'Saved.' : r.error)
                if (r.ok) {
                  setLeft((l) => l.filter((x) => !picked.has(x.id)))
                  setPicked(new Set())
                  router.refresh()
                }
              })
            }
          >
            {pending ? 'Saving…' : 'Confirm ' + picked.size + (picked.size === 1 ? ' device' : ' devices')}
          </button>
        </div>
        {res ? <p className="text-gray-400">{res}</p> : null}
      </div>
    </Modal>
  )
}
