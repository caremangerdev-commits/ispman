'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useState, useTransition } from 'react'

import {
  assignDeviceSite, confirmConnection, discoveryStatus, helpLater, identifyDevice, keepConnection,
  startDiscovery, stopDiscovery, type DiscoveryResult,
} from '@/app/actions/discovery'
import { Modal } from '@/components/settings/Modal'
import type { DiscoveryJob, HelpItem, HelpProblem, StageKey } from '@/lib/network/discovery-job'

/**
 * DISCOVERY AND "NEEDS YOUR HELP" (network upgrade phase 2). Screens and words
 * as agreed with ChatGPT (docs/network-upgrade.md): start, progress, results,
 * and the list of things ISPMan needs a person for, each with its fix and
 * "Do this later".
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

const GROUP: Record<HelpProblem, { label: string; button: string }> = {
  connect_router: { label: 'Connect another router', button: 'Connect' },
  add_login: { label: 'Add login details', button: 'Add login' },
  unreachable: { label: 'Equipment not answering', button: 'Check' },
  identify: { label: 'Identify equipment', button: 'Identify' },
  duplicate: { label: 'Possible duplicates', button: 'Compare' },
  review_connection: { label: 'Review a connection change', button: 'Review' },
  confirm_connection: { label: 'Confirm a connection', button: 'Confirm' },
  assign_site: { label: 'Choose a site', button: 'Assign site' },
}
const ORDER: HelpProblem[] = ['review_connection', 'connect_router', 'add_login', 'unreachable', 'identify', 'duplicate', 'confirm_connection', 'assign_site']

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

const btn = 'rounded-lg px-3 py-1.5 text-xs font-semibold transition disabled:opacity-50'
const primary = btn + ' bg-blue-600 text-white hover:bg-blue-500'
const quiet = btn + ' bg-gray-800 text-gray-200 hover:bg-gray-700'
const done = (j: DiscoveryJob | null) => Boolean(j && !['queued', 'running'].includes(j.status))

export type SiteOption = { id: number; name: string }

export function DiscoveryPanel({
  latest,
  routers,
  help,
  sites,
  canManage,
}: {
  latest: DiscoveryJob | null
  routers: { id: number; name: string }[]
  help: HelpItem[]
  sites: SiteOption[]
  canManage: boolean
}) {
  const router = useRouter()
  const [job, setJob] = useState<DiscoveryJob | null>(latest)
  const [starting, setStarting] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const [pending, start] = useTransition()

  // Follow a running scan.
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

  const running = job && !done(job)

  return (
    <section className="space-y-4">
      {running ? (
        <Progress job={job} collapsed={collapsed} onCollapse={() => setCollapsed(!collapsed)} onStop={() => start(async () => { await stopDiscovery(job.id) })} canManage={canManage} pending={pending} />
      ) : job && done(job) && Date.now() - new Date(job.finishedAt ?? job.createdAt).getTime() < 6 * 3600_000 ? (
        <Results job={job} canManage={canManage} onAgain={() => setStarting(true)} />
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-gray-800 bg-gray-900 p-4">
          <div>
            <h2 className="text-sm font-semibold text-white">Discover your network</h2>
            <p className="mt-0.5 text-xs text-gray-400">
              Find equipment, identify models and learn how your network is connected.
              {job ? ' Last scan ' + ago(job.finishedAt ?? job.createdAt) + '.' : ''}
            </p>
          </div>
          {canManage ? <button type="button" className={primary} onClick={() => setStarting(true)}>Discover devices</button> : null}
        </div>
      )}

      {msg ? <p className="text-xs text-red-400">{msg}</p> : null}

      <NeedsHelp items={help} sites={sites} canManage={canManage} />

      {starting ? (
        <StartModal
          routers={routers}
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

function StartModal({
  routers, onClose, onStart, pending,
}: {
  routers: { id: number; name: string }[]
  onClose: () => void
  onStart: (scope: 'all' | 'router', routerId: number | null) => void
  pending: boolean
}) {
  const [scope, setScope] = useState<'all' | 'router'>('all')
  const [routerId, setRouterId] = useState<number | null>(routers[0]?.id ?? null)
  return (
    <Modal title="Discover your network" onClose={onClose}>
      <div className="space-y-4 text-sm">
        <p className="text-gray-400">Find equipment, identify models and learn how your network is connected.</p>
        <ul className="space-y-1.5 text-xs text-gray-300">
          <li>✓ {routers.length} {routers.length === 1 ? 'router' : 'routers'} available</li>
          <li>✓ No equipment settings will be changed</li>
        </ul>
        <fieldset className="space-y-2">
          <legend className="mb-1 text-xs font-medium text-gray-300">Where should ISPMan look?</legend>
          <label className="flex items-center gap-2 text-gray-200">
            <input type="radio" checked={scope === 'all'} onChange={() => setScope('all')} />
            All connected routers (recommended)
          </label>
          <label className="flex items-center gap-2 text-gray-200">
            <input type="radio" checked={scope === 'router'} onChange={() => setScope('router')} disabled={routers.length === 0} />
            A specific router
          </label>
          {scope === 'router' ? (
            <select
              value={routerId ?? ''}
              onChange={(e) => setRouterId(Number(e.target.value) || null)}
              className="ml-6 rounded-md border border-gray-700 bg-gray-950 px-2 py-1.5 text-xs text-gray-100"
            >
              {routers.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
          ) : null}
        </fieldset>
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
  job, collapsed, onCollapse, onStop, canManage, pending,
}: {
  job: DiscoveryJob
  collapsed: boolean
  onCollapse: () => void
  onStop: () => void
  canManage: boolean
  pending: boolean
}) {
  const stateWord = { waiting: 'Waiting', running: 'In progress', done: 'Complete' } as const
  return (
    <div className="rounded-xl border border-blue-900/60 bg-gray-900 p-4" aria-live="polite">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-white">{STATUS_TITLE[job.status]}</h2>
          <p className="text-xs text-gray-400">Started {ago(job.startedAt ?? job.createdAt)}</p>
        </div>
        <button type="button" className="text-xs text-gray-400 hover:text-gray-200" onClick={onCollapse}>
          {collapsed ? 'Show progress' : 'Continue working'}
        </button>
      </div>
      {collapsed ? null : (
        <>
          <div className="mt-3 grid grid-cols-3 gap-2">
            <Count n={job.counts.found} label="Devices found" />
            <Count n={job.counts.identified} label="Identified" />
            <Count n={job.counts.connections} label="Connections found" />
          </div>
          <ol className="mt-3 space-y-1.5">
            {STAGES.map((s) => {
              const st = job.stages[s.key] ?? 'waiting'
              return (
                <li key={s.key} className="flex items-center justify-between text-xs">
                  <span className={st === 'waiting' ? 'text-gray-500' : 'text-gray-200'}>
                    <span className={'mr-2 inline-block h-2 w-2 rounded-full ' + (st === 'done' ? 'bg-emerald-400' : st === 'running' ? 'animate-pulse bg-blue-400' : 'bg-gray-700')} />
                    {s.label}
                  </span>
                  <span className={st === 'done' ? 'text-emerald-400' : st === 'running' ? 'text-blue-300' : 'text-gray-500'}>{stateWord[st]}</span>
                </li>
              )
            })}
          </ol>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-gray-500">You can leave this page. Discovery will continue in the background.</p>
            {canManage ? <button type="button" className={quiet} onClick={onStop} disabled={pending}>Stop discovery</button> : null}
          </div>
        </>
      )}
    </div>
  )
}

function Results({ job, canManage, onAgain }: { job: DiscoveryJob; canManage: boolean; onAgain: () => void }) {
  const bad = job.status === 'failed' || job.status === 'cancelled'
  return (
    <div className={'rounded-xl border bg-gray-900 p-4 ' + (bad ? 'border-amber-900/60' : 'border-emerald-900/50')}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-white">{STATUS_TITLE[job.status]}</h2>
          <p className="text-xs text-gray-400">
            {(job.counts.routers ?? 0) + ((job.counts.routers ?? 0) === 1 ? ' router' : ' routers') + ' checked · Completed ' + ago(job.finishedAt)}
          </p>
        </div>
        {canManage ? <button type="button" className={quiet} onClick={onAgain}>Discover again</button> : null}
      </div>
      {job.status === 'failed' && job.error ? <p className="mt-2 text-xs text-amber-300">{job.error}</p> : null}
      {job.failed.length ? (
        <p className="mt-2 text-xs text-amber-300">Could not read: {job.failed.map((f) => f.router).join(', ')}</p>
      ) : null}
      {bad && !job.counts.found ? null : (
        <>
          <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Count n={job.counts.found} label="Equipment found" />
            <Count n={job.counts.added} label="New devices" />
            <Count n={job.counts.known} label="Already known" />
            <Count n={job.counts.help} label="Need your help" />
          </div>
          <div className="mt-3 text-xs text-gray-300">
            <p className="font-medium text-gray-200">What ISPMan learned</p>
            <ul className="mt-1 space-y-0.5 text-gray-400">
              <li>{job.counts.identified ?? 0} equipment models identified</li>
              <li>{job.counts.connections ?? 0} network connections found</li>
              {job.counts.review ? <li className="text-amber-300">{job.counts.review} existing connections need review</li> : null}
            </ul>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <a href="#new" className={primary}>Review new equipment</a>
            <Link href="/dashboard/network/sites" className={quiet}>View network map</Link>
          </div>
        </>
      )}
    </div>
  )
}

function NeedsHelp({ items, sites, canManage }: { items: HelpItem[]; sites: SiteOption[]; canManage: boolean }) {
  const [showLater, setShowLater] = useState(false)
  const [openGroup, setOpenGroup] = useState<HelpProblem | null>(null)
  const open = items.filter((i) => i.status === 'open')
  const later = items.filter((i) => i.status === 'later')
  const list = showLater ? later : open
  const groups = ORDER.map((p) => ({ p, items: list.filter((i) => i.problem === p) })).filter((g) => g.items.length)
  if (items.length === 0) return null
  return (
    <div className="rounded-xl border border-gray-800 bg-gray-900">
      <div className="flex items-center justify-between px-4 pt-4">
        <h2 className="text-sm font-semibold text-white">
          Needs your help <span className="ml-1 rounded-full bg-amber-500/20 px-2 py-0.5 text-[11px] text-amber-300">{open.length}</span>
        </h2>
        {later.length ? (
          <button type="button" className="text-xs text-gray-400 hover:text-gray-200" onClick={() => setShowLater(!showLater)}>
            {showLater ? 'Back to the list' : later.length + ' set aside for later'}
          </button>
        ) : null}
      </div>
      {groups.length === 0 ? <p className="px-4 pb-4 pt-2 text-xs text-gray-500">Nothing needs you right now.</p> : null}
      <ul className="mt-2 divide-y divide-gray-800">
        {groups.map((g) => (
          <li key={g.p}>
            <button type="button" className="flex w-full items-center justify-between px-4 py-3 text-left hover:bg-gray-800/40" onClick={() => setOpenGroup(openGroup === g.p ? null : g.p)}>
              <span>
                <span className="block text-sm text-gray-100">{GROUP[g.p].label}</span>
                <span className="block text-xs text-gray-500">{g.items.length === 1 ? g.items[0].title : g.items.length + ' items'}</span>
              </span>
              <span className="text-xs text-blue-400">{openGroup === g.p ? 'Hide' : 'Show'}</span>
            </button>
            {openGroup === g.p ? (
              <ul className="space-y-2 px-4 pb-3">
                {g.items.slice(0, 50).map((i) => <HelpRow key={i.id} item={i} sites={sites} canManage={canManage} />)}
                {g.items.length > 50 ? <li className="text-xs text-gray-500">And {g.items.length - 50} more.</li> : null}
              </ul>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  )
}

const KINDS: [string, string][] = [
  ['router', 'Router'], ['switch', 'Switch'], ['ap', 'Access point'], ['backhaul', 'Backhaul'],
  ['cpe', 'Customer radio'], ['onu', 'ONU'], ['other', 'Something else'],
]

function HelpRow({ item, sites, canManage }: { item: HelpItem; sites: SiteOption[]; canManage: boolean }) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [pending, start] = useTransition()
  const [res, setRes] = useState<DiscoveryResult | null>(null)
  const [kind, setKind] = useState('other')
  const [maker, setMaker] = useState('')
  const [model, setModel] = useState('')
  const [site, setSite] = useState<number | ''>('')
  const id = Number(item.subject.split(':')[1])
  const run = (fn: () => Promise<DiscoveryResult>) =>
    start(async () => {
      const r = await fn()
      setRes(r)
      if (r.ok) router.refresh()
    })
  const later = () => run(() => helpLater(item.id, item.status !== 'later'))

  return (
    <li className="rounded-lg border border-gray-800 bg-gray-950/40 p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm text-gray-100">{item.title}</p>
          {item.detail ? <p className="text-xs text-gray-500">{item.detail}</p> : null}
        </div>
        {canManage ? (
          <div className="flex shrink-0 gap-2">
            <button type="button" className={primary} onClick={() => setOpen(!open)}>{GROUP[item.problem].button}</button>
            <button type="button" className={quiet} onClick={later} disabled={pending}>{item.status === 'later' ? 'Bring back' : 'Do this later'}</button>
          </div>
        ) : null}
      </div>

      {open ? (
        <div className="mt-3 space-y-2 border-t border-gray-800 pt-3 text-xs text-gray-300">
          {item.problem === 'review_connection' ? (
            <>
              <p>ISPMan found new information that differs from this connection. {item.detail}</p>
              <p className="text-gray-500">Your existing connection has not been changed.</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" className={primary} disabled={pending} onClick={() => run(() => keepConnection(id))}>Keep existing connection</button>
                <Link href="/dashboard/network/sites" className={quiet}>Correct connection manually</Link>
                <button type="button" className={quiet} onClick={later}>Decide later</button>
              </div>
            </>
          ) : item.problem === 'confirm_connection' ? (
            <>
              <p>{item.detail}. It may be connected through other equipment. Is this right?</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" className={primary} disabled={pending} onClick={() => run(() => confirmConnection(id))}>Confirm connection</button>
                <Link href="/dashboard/network/sites" className={quiet}>Correct it on the map</Link>
              </div>
            </>
          ) : item.problem === 'identify' ? (
            <>
              <div className="grid gap-2 sm:grid-cols-3">
                <select value={kind} onChange={(e) => setKind(e.target.value)} className="rounded-md border border-gray-700 bg-gray-950 px-2 py-1.5 text-gray-100">
                  {KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                </select>
                <input value={maker} onChange={(e) => setMaker(e.target.value)} placeholder="Maker (e.g. Ubiquiti)" className="rounded-md border border-gray-700 bg-gray-950 px-2 py-1.5 text-gray-100" />
                <input value={model} onChange={(e) => setModel(e.target.value)} placeholder="Model (e.g. LiteBeam 5AC)" className="rounded-md border border-gray-700 bg-gray-950 px-2 py-1.5 text-gray-100" />
              </div>
              <button type="button" className={primary} disabled={pending} onClick={() => run(() => identifyDevice(id, kind, maker, model))}>Confirm equipment</button>
            </>
          ) : item.problem === 'assign_site' ? (
            <div className="flex flex-wrap items-center gap-2">
              <select value={site} onChange={(e) => setSite(Number(e.target.value) || '')} className="rounded-md border border-gray-700 bg-gray-950 px-2 py-1.5 text-gray-100">
                <option value="">Choose a site</option>
                {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
              <button type="button" className={primary} disabled={pending || site === ''} onClick={() => run(() => assignDeviceSite(id, site === '' ? null : site))}>Assign site</button>
              <Link href="/dashboard/network/sites" className="text-blue-400 hover:underline">Add a site</Link>
            </div>
          ) : item.problem === 'connect_router' ? (
            <>
              <p>Connecting this router lets ISPMan see the equipment behind it and check it is working. It takes one setup command, pasted into the router.</p>
              <Link href="/dashboard/settings/tunnels" className={primary}>Connect router</Link>
            </>
          ) : item.problem === 'unreachable' ? (
            <p>ISPMan checks it again by itself every few minutes. If it stays down, check its power and cable, or the link that feeds it.</p>
          ) : item.problem === 'duplicate' ? (
            <p>These may be the same equipment listed twice. Open the Devices list below and remove the one that is wrong.</p>
          ) : null}
          {res && !res.ok ? <p className="text-red-400">{res.error}</p> : null}
          {res && res.ok && res.message ? <p className="text-emerald-400">{res.message}</p> : null}
        </div>
      ) : null}
    </li>
  )
}
