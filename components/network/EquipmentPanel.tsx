'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'

import { loadEquipment } from '@/app/actions/discovery'
import type { EquipmentDetail } from '@/lib/network/equipment'
import type { RadioReading } from '@/lib/network/radio-snmp'
import { PlainIpLink } from '@/components/ui/PlainIpLink'
import { ApStations } from '@/components/network/ApStations'
import { typeLabel } from '@/lib/network/classify'

/**
 * THE ONE EQUIPMENT PANEL (network upgrade phase 3, ChatGPT's spec). Opens
 * from any page that lists equipment, always the same: a drawer on a desk, the
 * whole screen on a phone. Overview / Connections / Access / History.
 * Connections (what it is plugged into) and Access (how ISPMan reaches it)
 * are kept apart on purpose: they are not the same thing.
 */

const ago = (iso: string | null) => {
  if (!iso) return '—'
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000))
  if (s < 60) return s + ' seconds ago'
  const m = Math.round(s / 60)
  if (m < 60) return m + (m === 1 ? ' minute ago' : ' minutes ago')
  const h = Math.round(m / 60)
  if (h < 48) return h + (h === 1 ? ' hour ago' : ' hours ago')
  return Math.round(h / 24) + ' days ago'
}

const KIND: Record<string, string> = {
  router: 'Router', switch: 'Switch', ap: 'Access point', cpe: 'Station', backhaul: 'Backhaul', olt: 'OLT', onu: 'ONU', other: 'Equipment',
}
const STATE_STYLE: Record<string, string> = {
  confirmed: 'bg-emerald-500/15 text-emerald-300',
  possible: 'bg-blue-500/15 text-blue-300',
  review: 'bg-amber-500/20 text-amber-300',
  unknown: 'bg-gray-700 text-gray-300',
}

type Tab = 'overview' | 'connections' | 'access' | 'history'

const uptime = (s: number | null) => {
  if (s == null) return '—'
  const d = Math.floor(s / 86400)
  const h = Math.floor((s % 86400) / 3600)
  return d ? d + 'd ' + h + 'h' : h + 'h ' + Math.floor((s % 3600) / 60) + 'm'
}
const mbps = (b: number | null) => (b == null ? '—' : (b / 1e6).toFixed(b >= 1e7 ? 0 : 1) + ' Mbps')

export function EquipmentPanel({
  target,
  status,
  metrics,
  onClose,
  onDiscover,
}: {
  target: { type: 'router' | 'olt' | 'device'; id: number } | null
  /** The list's own live status, when it knows better (routers). */
  status?: 'online' | 'offline' | 'unchecked'
  /** A radio's last reading, when ISPMan has one. */
  metrics?: RadioReading | null
  onClose: () => void
  /** "Discover again" from an empty Connections tab. */
  onDiscover?: () => void
}) {
  const [data, setData] = useState<EquipmentDetail | null>(null)
  const [loading, setLoading] = useState(false)
  const [tab, setTab] = useState<Tab>('overview')
  const [showTech, setShowTech] = useState(false)

  useEffect(() => {
    if (!target) return
    let live = true
    const first = setTimeout(() => {
      setLoading(true)
      setTab('overview')
    }, 0)
    loadEquipment(target.type, target.id).then((d) => {
      if (live) {
        setData(d)
        setLoading(false)
      }
    })
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    document.addEventListener('keydown', onKey)
    return () => {
      live = false
      clearTimeout(first)
      document.removeEventListener('keydown', onKey)
    }
  }, [target, onClose])

  if (!target) return null
  const st = status && status !== 'unchecked' ? status : data?.status ?? 'unchecked'
  const stLabel = st === 'online' ? 'Online' : st === 'offline' ? 'Offline' : 'Not checked'
  const stDot = st === 'online' ? 'bg-emerald-400' : st === 'offline' ? 'bg-red-400' : 'bg-gray-500'

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/50" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside role="dialog" aria-modal="true" aria-label={data?.name ?? 'Equipment'} className="flex h-full w-full flex-col overflow-hidden bg-gray-900 shadow-2xl sm:w-[540px]">
        <header className="border-b border-gray-800 p-4">
          <div className="flex items-start justify-between gap-3">
            <p className="text-[11px] font-medium text-gray-500">Network equipment</p>
            <button type="button" onClick={onClose} className="text-sm text-gray-400 hover:text-gray-100" aria-label="Close">✕</button>
          </div>
          {loading || !data ? (
            <p className="mt-2 text-sm text-gray-400">{loading ? 'Loading…' : 'Not found.'}</p>
          ) : (
            <div className="mt-1 flex gap-4">
              <span className="flex h-[88px] w-[104px] shrink-0 items-center justify-center rounded-xl bg-white/90 p-2">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={data.picture.src} alt="" className="max-h-full max-w-full object-contain" />
              </span>
              <div className="min-w-0">
                <h2 className="truncate text-lg font-semibold text-white">{data.name}</h2>
                <p className="truncate text-sm text-gray-300">{[data.maker, data.model].filter(Boolean).join(' ') || 'Model not identified'}</p>
                <p className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-gray-400">
                  <span className="inline-flex items-center gap-1.5"><span className={'h-2 w-2 rounded-full ' + stDot} />{stLabel}</span>
                  <span>·</span><span>{typeLabel(data.kind, data.radioMode)}{data.site ? ' · ' + data.site.name : ''}</span>
                  {data.address ? <><span>·</span><PlainIpLink ip={data.address} click="open" /></> : null}
                </p>
              </div>
            </div>
          )}
          {data ? (
            <div className="mt-3 flex flex-wrap gap-2">
              {data.manageHref ? <Link href={data.manageHref} className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-500">{data.customer ? 'Open customer' : 'Manage device'}</Link> : null}
              <button type="button" className="rounded-lg bg-gray-800 px-3 py-1.5 text-xs font-semibold text-gray-200 hover:bg-gray-700" onClick={() => target && loadEquipment(target.type, target.id).then(setData)}>Refresh</button>
            </div>
          ) : null}
          <nav className="-mb-4 mt-4 flex gap-1 overflow-x-auto" aria-label="Equipment sections">
            {(['overview', 'connections', 'access', 'history'] as Tab[]).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setTab(t)}
                className={'border-b-2 px-3 py-2 text-xs font-medium capitalize ' + (tab === t ? 'border-blue-500 text-white' : 'border-transparent text-gray-400 hover:text-gray-200')}
              >
                {t}
                {t === 'connections' && data?.connections.some((c) => c.state === 'review') ? <span className="ml-1 text-amber-300">•</span> : null}
              </button>
            ))}
          </nav>
        </header>

        <div className="flex-1 overflow-y-auto p-4 text-sm">
          {!data ? null : tab === 'overview' ? (
            <div className="space-y-4">
              {data.kind === 'ap' || data.kind === 'backhaul' || data.kind === 'cpe' ? (
                <div>
                  <div className="grid grid-cols-4 gap-2">
                    {[
                      { l: data.kind === 'ap' ? 'Connected stations' : 'Signal', v: data.kind === 'ap' ? (metrics?.clients ?? '—') : metrics?.signal != null ? metrics.signal + ' dBm' : '—' },
                      { l: 'Uptime', v: uptime(metrics?.uptimeSeconds ?? null) },
                      { l: 'Download', v: mbps(metrics?.outBps ?? null) },
                      { l: 'Upload', v: mbps(metrics?.inBps ?? null) },
                    ].map((m) => (
                      <div key={m.l} className="rounded-lg bg-gray-950/60 px-2 py-2">
                        <div className="text-base font-semibold tabular-nums text-white">{m.v}</div>
                        <div className="text-[11px] text-gray-400">{m.l}</div>
                      </div>
                    ))}
                  </div>
                  {!metrics ? <p className="mt-1 text-[11px] text-gray-500">Live measurements are not available for this equipment yet.</p> : null}
                </div>
              ) : null}
              {(data.kind === 'ap' || (data.kind === 'backhaul' && data.radioMode === 'ap')) && target.type === 'device' ? <ApStations deviceId={target.id} /> : null}
              {data.help.length ? (
                <div className="rounded-lg border border-amber-900/60 bg-amber-500/5 p-3">
                  <p className="text-xs font-semibold text-amber-300">Needs your help</p>
                  <ul className="mt-1 space-y-1 text-xs text-gray-300">
                    {data.help.map((h) => <li key={h.id}>{h.title}</li>)}
                  </ul>
                  <p className="mt-1 text-[11px] text-gray-500">Fix these from Devices → Needs help.</p>
                </div>
              ) : null}
              <dl className="grid grid-cols-[8rem_1fr] gap-x-3 gap-y-2 text-xs">
                <dt className="text-gray-500">Manufacturer</dt><dd className="text-gray-200">{data.maker ?? '—'}</dd>
                <dt className="text-gray-500">Model</dt><dd className="text-gray-200">{data.model ?? '—'}</dd>
                <dt className="text-gray-500">Firmware</dt><dd className="text-gray-200">{data.firmware ?? '—'}</dd>
                <dt className="text-gray-500">Site</dt><dd className="text-gray-200">{data.site?.name ?? 'Not assigned'}</dd>
                {data.customer ? (<><dt className="text-gray-500">Customer</dt><dd><Link className="text-blue-400 hover:underline" href={'/dashboard/customers/' + data.customer.id}>{data.customer.name}</Link></dd></>) : null}
                <dt className="text-gray-500">Status since</dt><dd className="text-gray-200">{ago(data.statusSince)}</dd>
                <dt className="text-gray-500">Identification</dt><dd className="text-gray-200">{data.identification}</dd>
              </dl>
              <button type="button" className="text-xs text-blue-400 hover:underline" onClick={() => setShowTech(!showTech)}>{showTech ? 'Hide technical details' : 'Technical details'}</button>
              {showTech ? (
                <dl className="grid grid-cols-[8rem_1fr] gap-x-3 gap-y-2 text-xs">
                  <dt className="text-gray-500">MAC address</dt><dd className="font-mono text-gray-200">{data.mac ?? '—'}</dd>
                  <dt className="text-gray-500">Serial number</dt><dd className="font-mono text-gray-200">{data.serial ?? '—'}</dd>
                  <dt className="text-gray-500">Address</dt><dd className="font-mono text-gray-200">{data.address ? <PlainIpLink ip={data.address} click="open" /> : '—'}</dd>
                </dl>
              ) : null}
            </div>
          ) : tab === 'connections' ? (
            <div className="space-y-4">
              {data.connections.length === 0 ? (
                <div className="rounded-lg border border-dashed border-gray-700 p-4 text-xs">
                  <p className="font-semibold text-gray-200">Connections not yet known</p>
                  <p className="mt-1 text-gray-400">ISPMan has not confirmed how this equipment is connected to your network. This does not mean it is disconnected.</p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Link href="/dashboard/network/sites" className="rounded-lg bg-blue-600 px-3 py-1.5 font-semibold text-white hover:bg-blue-500">Add connection</Link>
                    {onDiscover ? <button type="button" onClick={onDiscover} className="rounded-lg bg-gray-800 px-3 py-1.5 font-semibold text-gray-200 hover:bg-gray-700">Discover again</button> : null}
                  </div>
                </div>
              ) : null}
              {(['review', 'confirmed', 'possible', 'unknown'] as const).map((group) => {
                const list = data.connections.filter((c) => c.state === group)
                if (!list.length) return null
                return (
                  <section key={group}>
                    <h3 className="mb-2 text-xs font-semibold text-gray-300">
                      {group === 'review' ? 'Needs review' : group === 'confirmed' ? 'Confirmed connections' : group === 'possible' ? 'Possible connections' : 'Not yet known'}
                    </h3>
                    <ul className="space-y-2">
                      {list.map((c) => (
                        <li key={c.linkId} className="rounded-lg border border-gray-800 p-3 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-gray-100">
                              {c.direction === 'upstream' ? 'Connected to ' : 'Feeds '}<b>{c.other.name}</b>
                              {c.otherPort ? <span className="text-gray-400"> · {c.direction === 'upstream' ? 'their port ' : 'on '}{c.otherPort}</span> : null}
                            </span>
                            <span className={'rounded-full px-2 py-0.5 text-[11px] ' + STATE_STYLE[c.state]}>{c.stateLabel}</span>
                          </div>
                          {c.conflictNote ? <p className="mt-1 text-amber-300">{c.conflictNote}. Your existing connection has not been changed.</p> : null}
                          <ul className="mt-1 space-y-0.5 text-gray-400">
                            {c.evidence.map((e, i) => <li key={i}>{e.label} · {ago(e.at)}</li>)}
                          </ul>
                          <p className="mt-1 text-[11px] text-gray-500">{c.medium === 'wireless' ? 'Wireless link' : c.medium === 'fiber' ? 'Fibre' : 'Cable'} · Last checked {ago(c.lastChecked)}</p>
                        </li>
                      ))}
                    </ul>
                  </section>
                )
              })}
            </div>
          ) : tab === 'access' ? (
            <div className="space-y-3">
              <p className="text-xs text-gray-400">How ISPMan reaches this device. This is not always the same path as its physical connection.</p>
              {data.access.length === 0 ? <p className="text-xs text-gray-500">No way in recorded yet.</p> : null}
              <ul className="space-y-2">
                {data.access.map((a, i) => (
                  <li key={i} className="rounded-lg border border-gray-800 p-3 text-xs">
                    <p className="text-gray-100">{a.protocol} to <PlainIpLink ip={a.address} click="open" />{a.via ? ' through ' + a.via : ''}</p>
                    <p className="text-gray-400">{a.login}</p>
                    <p className="text-[11px] text-gray-500">
                      {a.lastSuccess ? 'Last worked ' + ago(a.lastSuccess) : 'Not tried yet'}
                      {a.lastError ? ' · Last problem: ' + a.lastError : ''}
                    </p>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <div className="space-y-3">
              <p className="text-xs text-gray-400">Where this equipment has been seen.</p>
              {data.sightings.length === 0 ? <p className="text-xs text-gray-500">Nothing recorded yet. Sightings build up with each discovery.</p> : null}
              <ul className="space-y-2">
                {data.sightings.map((s, i) => (
                  <li key={i} className="rounded-lg border border-gray-800 p-3 text-xs">
                    <p className="text-gray-100">{s.how} · {s.by}{s.where ? ' ' + s.where : ''}</p>
                    <p className="text-[11px] text-gray-500">First {ago(s.first)} · last {ago(s.last)} · {s.times} {s.times === 1 ? 'time' : 'times'}</p>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </aside>
    </div>
  )
}
