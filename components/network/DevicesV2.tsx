'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useMemo, useState, useTransition } from 'react'

import {
  assignSites, identifyDevices, ignoreDevices, listIgnored, markReviewed, restoreIgnored, type DiscoveryResult,
} from '@/app/actions/discovery'
import { DiscoveryPanel, NeedsHelp } from '@/components/network/DiscoveryPanel'
import type { InventoryRow } from '@/components/network/DeviceManager'
import { typeLabel } from '@/lib/network/classify'
import { EquipmentPanel } from '@/components/network/EquipmentPanel'
import { RadioSnmpPanel } from '@/components/network/RadioSnmp'
import { devicePicture, isPanelPicture } from '@/lib/equipment/catalogue'
import type { DiscoveryJob, HelpItem } from '@/lib/network/discovery-job'

/**
 * THE DEVICES PAGE (network upgrade phase 3, ChatGPT's spec): one inventory
 * of all equipment, full width, with tabs Inventory / Newly discovered /
 * Needs help / Discovery history / Ignored. Rows are clean; editing happens
 * in bulk or in the one equipment panel that opens from anywhere.
 */

type Tab = 'inventory' | 'new' | 'help' | 'history' | 'ignored'
type SiteOption = { id: number; name: string }

const KIND: Record<string, string> = {
  router: 'Router', switch: 'Switch', ap: 'Access point', cpe: 'Station', backhaul: 'Backhaul', olt: 'OLT', onu: 'ONU', other: 'Unknown',
}
const KINDS: [string, string][] = [
  ['router', 'Router'], ['switch', 'Switch'], ['ap', 'Access point'], ['backhaul', 'Backhaul'], ['cpe', 'Station'], ['onu', 'ONU'], ['other', 'Something else'],
]
const STATUS_TITLE: Record<DiscoveryJob['status'], string> = {
  queued: 'Waiting to start', running: 'Running', completed: 'Complete', partial: 'Complete — some equipment could not be reached', failed: 'Could not finish', cancelled: 'Stopped',
}

const ago = (iso: string | null | undefined) => {
  if (!iso) return '—'
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000))
  if (s < 60) return 'just now'
  const m = Math.round(s / 60)
  if (m < 60) return m + ' min ago'
  const h = Math.round(m / 60)
  if (h < 48) return h + ' h ago'
  return Math.round(h / 24) + ' days ago'
}
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—')

const btn = 'inline-flex items-center rounded-lg px-3 py-1.5 text-xs font-semibold transition disabled:opacity-50'
const primary = btn + ' bg-blue-600 text-white hover:bg-blue-500'
const quiet = btn + ' bg-gray-800 text-gray-200 hover:bg-gray-700'
const field = 'rounded-lg border border-gray-700 bg-gray-950 px-2.5 py-1.5 text-xs text-gray-100'

function statusOf(r: InventoryRow): { label: string; dot: string } {
  if (r.neverSeen) return { label: 'Setup required', dot: 'bg-amber-400' }
  if (r.status === 'up') return { label: 'Online', dot: 'bg-emerald-400' }
  if (r.status === 'down') return { label: 'Offline', dot: 'bg-red-400' }
  return { label: 'Not checked', dot: 'bg-gray-500' }
}

export function DevicesV2({
  rows, sites, canManage, latest, jobs, help, routers, demo, initialTab,
}: {
  rows: InventoryRow[]
  sites: SiteOption[]
  canManage: boolean
  latest: DiscoveryJob | null
  jobs: DiscoveryJob[]
  help: HelpItem[]
  routers: { id: number; name: string }[]
  demo: boolean
  initialTab?: string
}) {
  const router = useRouter()
  const [tab, setTab] = useState<Tab>(['inventory', 'new', 'help', 'history', 'ignored'].includes(initialTab ?? '') ? (initialTab as Tab) : 'inventory')
  const [scope, setScope] = useState<'infrastructure' | 'customer'>('infrastructure')
  const [q, setQ] = useState('')
  const [kind, setKind] = useState('')
  const [site, setSite] = useState('')
  const [status, setStatus] = useState('')
  const [picked, setPicked] = useState<Set<string>>(new Set())
  // The radios' login (Radios & SNMP), restored on the new page: without it
  // access points are never read and customer radios never get a model.
  const [radiosOpen, setRadiosOpen] = useState(initialTab === 'radios')
  const [open, setOpen] = useState<InventoryRow | null>(null)
  const [startOpen, setStartOpen] = useState(false)
  const [msg, setMsg] = useState<DiscoveryResult | null>(null)
  const [pending, start] = useTransition()

  const siteName = useMemo(() => new Map(sites.map((s) => [s.id, s.name])), [sites])
  const isCustomer = (r: InventoryRow) => Boolean(r.customer)
  const newRows = rows.filter((r) => r.reviewed === false && !isCustomer(r))
  const openHelp = help.filter((h) => h.status === 'open').length
  const online = rows.filter((r) => !isCustomer(r) && r.status === 'up').length
  const offline = rows.filter((r) => !isCustomer(r) && r.status === 'down').length
  const infra = rows.filter((r) => !isCustomer(r)).length
  const customerCount = rows.length - infra
  const unchecked = infra - online - offline

  const shown = (tab === 'new' ? newRows : rows.filter((r) => (scope === 'customer' ? isCustomer(r) : !isCustomer(r)))).filter((r) => {
    if (kind && r.kind !== kind) return false
    if (site === 'none' ? r.siteId != null : site && String(r.siteId) !== site) return false
    if (status && statusOf(r).label !== status) return false
    if (q) {
      const hay = [r.name, r.brand, r.model, r.ip, r.mac, r.customer?.name].filter(Boolean).join(' ').toLowerCase()
      if (!hay.includes(q.toLowerCase())) return false
    }
    return true
  })

  const pickedRows = shown.filter((r) => picked.has(r.key))
  const pickedDeviceIds = pickedRows.map((r) => r.deviceId).filter((x): x is number => x != null)
  const toggle = (k: string) => setPicked((p) => { const n = new Set(p); if (n.has(k)) n.delete(k); else n.add(k); return n })
  const allPicked = shown.length > 0 && shown.every((r) => picked.has(r.key))
  const run = (fn: () => Promise<DiscoveryResult>) =>
    start(async () => {
      const r = await fn()
      setMsg(r)
      if (r.ok) {
        setPicked(new Set())
        router.refresh()
      }
    })

  const tabs: { t: Tab; label: string; n?: number }[] = [
    { t: 'inventory', label: 'Inventory' },
    { t: 'new', label: 'Newly discovered', n: newRows.length },
    { t: 'help', label: 'Needs help', n: openHelp },
    { t: 'history', label: 'Discovery history' },
    { t: 'ignored', label: 'Ignored' },
  ]

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-white">Devices</h1>
          <p className="text-sm text-gray-400">Manage equipment across your network.</p>
        </div>
        {canManage ? (
          <div className="flex flex-wrap gap-2">
            <button type="button" className="rounded-lg bg-gray-800 px-4 py-2 text-sm font-semibold text-gray-100 hover:bg-gray-700" onClick={() => setRadiosOpen(true)}>
              Saved logins
            </button>
            <button type="button" className={primary + ' px-4 py-2 text-sm'} onClick={() => setStartOpen(true)}>Discover devices</button>
          </div>
        ) : null}
      </header>
      {radiosOpen && canManage ? <RadioSnmpPanel rows={rows} sites={sites} onClose={() => setRadiosOpen(false)} /> : null}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        {[
          { n: infra, l: 'Infrastructure', c: '', go: () => { setTab('inventory'); setScope('infrastructure'); setStatus('') } },
          { n: online, l: 'Online', c: 'text-emerald-300', go: () => { setTab('inventory'); setScope('infrastructure'); setStatus('Online') } },
          { n: offline, l: 'Offline', c: offline ? 'text-red-300' : '', go: () => { setTab('inventory'); setScope('infrastructure'); setStatus('Offline') } },
          { n: unchecked, l: 'Not checked', c: '', go: () => { setTab('inventory'); setScope('infrastructure'); setStatus('Not checked') } },
          { n: openHelp, l: 'Needs help', c: openHelp ? 'text-amber-300' : '', go: () => setTab('help') },
        ].map((x) => (
          <button key={x.l} type="button" onClick={() => { x.go(); setPicked(new Set()) }} className="rounded-xl border border-gray-800 bg-gray-900 px-4 py-3 text-left transition hover:border-gray-600">
            <div className={'text-2xl font-semibold tabular-nums text-white ' + x.c}>{x.n}</div>
            <div className="text-xs text-gray-400">{x.l}</div>
          </button>
        ))}
      </div>

      <DiscoveryPanel
        latest={latest} routers={routers} help={help} sites={sites} canManage={canManage} demo={demo} showHelp={false}
        onReviewHelp={() => { setTab('help'); setPicked(new Set()) }}
        startOpen={startOpen} onStartOpen={setStartOpen}
        breakdown={{ infrastructure: infra, customer: customerCount }}
      />

      <nav className="flex gap-1 overflow-x-auto border-b border-gray-800" aria-label="Device lists">
        {tabs.map((x) => (
          <button
            key={x.t}
            type="button"
            onClick={() => { setTab(x.t); setPicked(new Set()) }}
            className={'whitespace-nowrap border-b-2 px-3 py-2 text-sm ' + (tab === x.t ? 'border-blue-500 font-semibold text-white' : 'border-transparent text-gray-400 hover:text-gray-200')}
          >
            {x.label}
            {x.n ? <span className={'ml-1.5 rounded-full px-1.5 py-0.5 text-[11px] ' + (x.t === 'help' ? 'bg-amber-500/20 text-amber-300' : 'bg-gray-800 text-gray-300')}>{x.n}</span> : null}
          </button>
        ))}
      </nav>

      {tab === 'help' ? (
        <NeedsHelp items={help} sites={sites} canManage={canManage} />
      ) : tab === 'history' ? (
        <History jobs={jobs} />
      ) : tab === 'ignored' ? (
        <Ignored canManage={canManage} />
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, model, IP or MAC" className={field + ' min-w-56 flex-1'} aria-label="Search equipment" />
            {tab === 'inventory' ? (
              <div className="flex rounded-lg border border-gray-700 p-0.5 text-xs" role="group" aria-label="Which equipment">
                {(['infrastructure', 'customer'] as const).map((s) => (
                  <button key={s} type="button" onClick={() => { setScope(s); setPicked(new Set()) }} className={'rounded-md px-2.5 py-1 ' + (scope === s ? 'bg-gray-700 text-white' : 'text-gray-400')}>
                    {s === 'infrastructure' ? 'Infrastructure' : 'At customers'}
                  </button>
                ))}
              </div>
            ) : null}
            <select value={kind} onChange={(e) => setKind(e.target.value)} className={field} aria-label="Type">
              <option value="">All types</option>
              {Object.entries(KIND).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
            <select value={site} onChange={(e) => setSite(e.target.value)} className={field} aria-label="Site">
              <option value="">All sites</option>
              <option value="none">No site</option>
              {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
            <select value={status} onChange={(e) => setStatus(e.target.value)} className={field} aria-label="Status">
              <option value="">All statuses</option>
              {['Online', 'Offline', 'Not checked', 'Setup required'].map((s) => <option key={s}>{s}</option>)}
            </select>
          </div>

          {canManage && pickedRows.length ? (
            <BulkBar
              count={pickedRows.length}
              deviceCount={pickedDeviceIds.length}
              sites={sites}
              isNew={tab === 'new'}
              pending={pending}
              onSite={(id) => run(() => assignSites(pickedDeviceIds, id))}
              onType={(k) => run(() => identifyDevices(pickedDeviceIds, k, '', ''))}
              onReviewed={() => run(() => markReviewed(pickedDeviceIds))}
              onIgnore={() => run(() => ignoreDevices(pickedDeviceIds))}
              onClear={() => setPicked(new Set())}
            />
          ) : null}
          {msg ? <p className={'text-xs ' + (msg.ok ? 'text-emerald-400' : 'text-red-400')}>{msg.ok ? msg.message : msg.error}</p> : null}

          {tab === 'new' && newRows.length === 0 ? (
            <p className="rounded-xl border border-gray-800 bg-gray-900 p-6 text-center text-sm text-gray-400">Nothing new. Equipment discovery finds appears here until you review it.</p>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-gray-800 bg-gray-900">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-gray-800 text-xs text-gray-500">
                  <tr>
                    {canManage ? (
                      <th className="w-10 px-3 py-2"><input type="checkbox" aria-label="Select all" checked={allPicked} onChange={() => setPicked(allPicked ? new Set() : new Set(shown.map((r) => r.key)))} /></th>
                    ) : null}
                    <th className="px-3 py-2 font-medium">Device</th>
                    <th className="px-3 py-2 font-medium">Type</th>
                    <th className="px-3 py-2 font-medium">{scope === 'customer' && tab === 'inventory' ? 'Customer' : 'Site'}</th>
                    <th className="px-3 py-2 font-medium">Address</th>
                    <th className="px-3 py-2 font-medium">Status</th>
                    <th className="px-3 py-2 font-medium">Status since</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-800">
                  {shown.slice(0, 500).map((r) => {
                    const st = statusOf(r)
                    const pic = devicePicture({ kind: r.kind, model: r.model, brand: r.brand })
                    return (
                      <tr key={r.key} className="cursor-pointer hover:bg-gray-800/40" onClick={() => setOpen(r)}>
                        {canManage ? (
                          <td className="px-3 py-2" onClick={(e) => e.stopPropagation()}>
                            <input type="checkbox" aria-label={'Select ' + r.name} checked={picked.has(r.key)} onChange={() => toggle(r.key)} disabled={r.deviceId == null} />
                          </td>
                        ) : null}
                        <td className="px-3 py-2">
                          <div className="flex items-center gap-3">
                            <span className="flex h-10 w-12 shrink-0 items-center justify-center rounded-md bg-white/90 p-1">
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img src={pic.src} alt="" className={isPanelPicture(pic.src) ? 'h-full w-full object-cover object-left' : 'max-h-full max-w-full object-contain'} loading="lazy" />
                            </span>
                            <div className="min-w-0">
                              <p className="truncate font-medium text-gray-100">{r.name}</p>
                              <p className="truncate text-xs text-gray-500">{[r.brand, r.model].filter(Boolean).join(' ') || 'Model not identified'}</p>
                            </div>
                          </div>
                        </td>
                        <td className="px-3 py-2 text-xs text-gray-300">{typeLabel(r.kind, r.radioMode)}</td>
                        <td className="px-3 py-2 text-xs text-gray-300">
                          {scope === 'customer' && tab === 'inventory' ? r.customer?.name ?? '—' : r.siteId != null ? siteName.get(r.siteId) ?? 'Site' : <span className="text-gray-500">Not assigned</span>}
                        </td>
                        <td className="px-3 py-2 font-mono text-xs text-gray-300">{r.ip ?? '—'}</td>
                        <td className="px-3 py-2 text-xs"><span className="inline-flex items-center gap-1.5 text-gray-200"><span className={'h-2 w-2 rounded-full ' + st.dot} />{st.label}</span></td>
                        <td className="px-3 py-2 text-xs text-gray-400">{ago(r.statusSince)}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
              {shown.length === 0 ? <p className="p-6 text-center text-sm text-gray-400">No equipment matches.</p> : null}
              {shown.length > 500 ? <p className="p-3 text-center text-xs text-gray-500">Showing 500 of {shown.length}. Search or filter to find the rest.</p> : null}
            </div>
          )}
        </div>
      )}

      <EquipmentPanel
        target={open ? { type: open.place.table, id: open.place.id } : null}
        status={open ? (open.status === 'up' ? 'online' : open.status === 'down' ? 'offline' : 'unchecked') : undefined}
        metrics={open?.snmp?.reading ?? null}
        onClose={() => setOpen(null)}
        onDiscover={canManage ? () => { setOpen(null); setStartOpen(true) } : undefined}
      />
    </div>
  )
}

function BulkBar({
  count, deviceCount, sites, isNew, pending, onSite, onType, onReviewed, onIgnore, onClear,
}: {
  count: number
  deviceCount: number
  sites: SiteOption[]
  isNew: boolean
  pending: boolean
  onSite: (id: number) => void
  onType: (kind: string) => void
  onReviewed: () => void
  onIgnore: () => void
  onClear: () => void
}) {
  const [site, setSite] = useState('')
  const [kind, setKind] = useState('')
  const [sure, setSure] = useState(false)
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-blue-900/60 bg-blue-500/5 px-3 py-2 text-xs">
      <span className="font-semibold text-gray-100">{count} selected</span>
      {deviceCount < count ? <span className="text-gray-500">(routers and OLTs are changed on their own pages)</span> : null}
      <span className="mx-1 h-4 w-px bg-gray-700" />
      <select value={site} onChange={(e) => setSite(e.target.value)} className={field} aria-label="Site for selected">
        <option value="">Assign site…</option>
        {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
      </select>
      <button type="button" className={quiet} disabled={!site || pending || !deviceCount} onClick={() => onSite(Number(site))}>Assign</button>
      <select value={kind} onChange={(e) => setKind(e.target.value)} className={field} aria-label="Type for selected">
        <option value="">Set type…</option>
        {KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
      </select>
      <button type="button" className={quiet} disabled={!kind || pending || !deviceCount} onClick={() => onType(kind)}>Set</button>
      {isNew ? <button type="button" className={primary} disabled={pending || !deviceCount} onClick={onReviewed}>Approve</button> : null}
      {sure ? (
        <>
          <span className="text-amber-300">Ignore {deviceCount}? Discovery will not add them back.</span>
          <button type="button" className={btn + ' bg-amber-600 text-white hover:bg-amber-500'} disabled={pending} onClick={() => { setSure(false); onIgnore() }}>Yes, ignore</button>
          <button type="button" className={quiet} onClick={() => setSure(false)}>Cancel</button>
        </>
      ) : (
        <button type="button" className={quiet} disabled={pending || !deviceCount} onClick={() => setSure(true)}>Ignore</button>
      )}
      <button type="button" className="ml-auto text-gray-400 hover:text-gray-200" onClick={onClear}>Clear</button>
    </div>
  )
}

function History({ jobs }: { jobs: DiscoveryJob[] }) {
  if (jobs.length === 0) return <p className="rounded-xl border border-gray-800 bg-gray-900 p-6 text-center text-sm text-gray-400">No discoveries yet.</p>
  return (
    <div className="overflow-x-auto rounded-xl border border-gray-800 bg-gray-900">
      <table className="w-full text-left text-sm">
        <thead className="border-b border-gray-800 text-xs text-gray-500">
          <tr>
            <th className="px-3 py-2 font-medium">Started</th>
            <th className="px-3 py-2 font-medium">Result</th>
            <th className="px-3 py-2 font-medium">Routers</th>
            <th className="px-3 py-2 font-medium">Equipment</th>
            <th className="px-3 py-2 font-medium">New</th>
            <th className="px-3 py-2 font-medium">Connections</th>
            <th className="px-3 py-2 font-medium">Need help</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-800 text-xs text-gray-300">
          {jobs.map((j) => (
            <tr key={j.id}>
              <td className="px-3 py-2">{when(j.startedAt ?? j.createdAt)}</td>
              <td className={'px-3 py-2 ' + (j.status === 'failed' ? 'text-red-300' : j.status === 'partial' || j.status === 'cancelled' ? 'text-amber-300' : 'text-gray-200')}>
                {STATUS_TITLE[j.status]}{j.failed.length ? ' (' + j.failed.map((f) => f.router).join(', ') + ')' : ''}
              </td>
              <td className="px-3 py-2 tabular-nums">{j.counts.routers ?? '—'}</td>
              <td className="px-3 py-2 tabular-nums">{j.counts.found ?? '—'}</td>
              <td className="px-3 py-2 tabular-nums">{j.counts.added ?? '—'}</td>
              <td className="px-3 py-2 tabular-nums">{j.counts.connections ?? '—'}</td>
              <td className="px-3 py-2 tabular-nums">{j.counts.help ?? '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function Ignored({ canManage }: { canManage: boolean }) {
  const [rows, setRows] = useState<{ mac: string; since: string; seen: string | null }[] | null>(null)
  const [pending, start] = useTransition()
  useEffect(() => { listIgnored().then(setRows) }, [])
  if (!rows) return <p className="text-sm text-gray-400">Loading…</p>
  if (rows.length === 0) return <p className="rounded-xl border border-gray-800 bg-gray-900 p-6 text-center text-sm text-gray-400">Nothing ignored. Equipment you ignore stays off the list and discovery does not add it back.</p>
  return (
    <ul className="divide-y divide-gray-800 rounded-xl border border-gray-800 bg-gray-900">
      {rows.map((r) => (
        <li key={r.mac} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-sm">
          <span>
            <span className="block text-gray-100">{r.seen ?? 'Equipment'}</span>
            <span className="block font-mono text-xs text-gray-500">{r.mac} · ignored {ago(r.since)}</span>
          </span>
          {canManage ? (
            <button type="button" className={quiet} disabled={pending} onClick={() => start(async () => { await restoreIgnored(r.mac); setRows((x) => (x ?? []).filter((y) => y.mac !== r.mac)) })}>Bring back</button>
          ) : null}
        </li>
      ))}
    </ul>
  )
}
