'use client'

import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { useState } from 'react'
import { ChevronRight, Radio } from 'lucide-react'

import { AccessPointPopup } from '@/components/network/AccessPointPopup'
import { DeviceIcon } from '@/components/network/DeviceIcon'
import { DeviceAvatar } from '@/components/equipment/DeviceAvatar'
import { equipmentPicture } from '@/lib/equipment/pictures'

import { addSite, editSite, type SiteActionResult } from '@/app/actions/sites'
import type { InventoryRow } from '@/components/network/DeviceManager'
import { NetworkMap, type MapRouterInfo } from '@/components/network/NetworkMap'
import type { NetworkMap as NetworkMapData } from '@/lib/network/topology'
import type { SiteRadios } from '@/lib/network/site-radios'
import { Modal } from '@/components/settings/Modal'
import { equipmentLabel, kindLabel } from '@/lib/network/classify'
import { SITE_KINDS, siteKindLabel } from '@/lib/network/site-kinds'

/**
 * The places the network is built at, each with what is there and which
 * other sites it links to.
 */

export type SiteView = { id: number; name: string; kind: string; notes: string | null }

const input =
  'w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-sm text-gray-100 ' +
  'placeholder:text-gray-600 focus:border-blue-500 focus:outline-none'
const label = 'mb-1 block text-xs font-medium text-gray-400'
const primary =
  'rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-60'

/** Equipment that belongs at a site: not customer ONUs or radios. */
export const atSiteKind = (kind: string) => kind !== 'onu' && kind !== 'cpe'

/** "2 access points, 1 backhaul link". */
export function summarise(rows: InventoryRow[]): string {
  const counts = new Map<string, number>()
  for (const r of rows) counts.set(r.kind, (counts.get(r.kind) ?? 0) + 1)
  if (counts.size === 0) return 'Nothing here yet'
  return [...counts]
    .map(([k, n]) => n + ' ' + kindLabel(k).replace(' / sector', '').toLowerCase() + (n === 1 ? '' : 's'))
    .join(', ')
}

export function SiteForm({ site, onDone }: { site?: SiteView; onDone: (id?: number) => void }) {
  const [name, setName] = useState(site?.name ?? '')
  const [kind, setKind] = useState(site?.kind ?? 'tower')
  const [notes, setNotes] = useState(site?.notes ?? '')
  const [busy, setBusy] = useState(false)
  const [res, setRes] = useState<SiteActionResult | null>(null)

  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    const r = site ? await editSite(site.id, { name, kind, notes }) : await addSite({ name, kind, notes })
    setBusy(false)
    setRes(r)
    if (r.ok) onDone(r.id)
  }

  return (
    <form onSubmit={(e) => void save(e)} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className={label} htmlFor="site-name">Name</label>
          <input
            id="site-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className={input}
            placeholder="Retrieve tower"
            maxLength={80}
            required
          />
        </div>
        <div>
          <label className={label} htmlFor="site-kind">Kind of site</label>
          <select id="site-kind" value={kind} onChange={(e) => setKind(e.target.value)} className={input}>
            {SITE_KINDS.map((k) => (
              <option key={k.kind} value={k.kind}>{k.label}</option>
            ))}
          </select>
        </div>
      </div>
      <div>
        <label className={label} htmlFor="site-notes">Note</label>
        <textarea
          id="site-notes"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          className={input}
          rows={2}
          maxLength={500}
          placeholder="Where it is, who has the key, power source"
        />
      </div>
      <button type="submit" disabled={busy} className={primary}>
        {busy ? 'Saving…' : site ? 'Save' : 'Add site'}
      </button>
      {res && !res.ok ? <p className="rounded-lg bg-red-950/40 px-3 py-2 text-xs text-red-300">{res.error}</p> : null}
    </form>
  )
}

/** The order equipment is listed in at a site: the core first, the edge last. */
const ORDER = ['router', 'olt', 'switch', 'backhaul', 'ap', 'other']
const rank = (k: string) => {
  const i = ORDER.indexOf(k)
  return i < 0 ? ORDER.length : i
}

const isRadio = (r: InventoryRow) => (r.kind === 'ap' || r.kind === 'backhaul') && r.deviceId != null

/** Customers left without service by the offline access points and links among these rows. */
function affected(rows: InventoryRow[], radios: SiteRadios): number {
  let n = 0
  for (const r of rows) {
    if (r.status === 'down' && r.deviceId != null) n += radios.byDevice[r.deviceId]?.customers ?? 0
  }
  return n
}

/** "5 online / 1 offline", online in green, offline in red even at zero. */
function Counts({ rows }: { rows: InventoryRow[] }) {
  const up = rows.filter((r) => r.status === 'up').length
  const down = rows.filter((r) => r.status === 'down').length
  const unknown = rows.length - up - down
  return (
    <p className="text-xs tabular-nums">
      <span className="font-semibold text-green-400">{up} online</span>
      <span className="mx-1.5 text-gray-600">/</span>
      <span className={'font-semibold ' + (down ? 'text-red-400' : 'text-gray-500')}>{down} offline</span>
      {unknown ? <span className="ml-2 text-gray-500">{unknown} not checked</span> : null}
    </p>
  )
}

function Status({ s }: { s: InventoryRow['status'] }) {
  if (s === 'up') return <span className="inline-flex items-center gap-1.5 text-xs font-medium text-green-400"><span className="h-2 w-2 rounded-full bg-green-500" />Online</span>
  if (s === 'down') return <span className="inline-flex items-center gap-1.5 text-xs font-medium text-red-400"><span className="h-2 w-2 rounded-full bg-red-500" />Offline</span>
  return <span className="inline-flex items-center gap-1.5 text-xs text-gray-500"><span className="h-2 w-2 rounded-full bg-gray-600" />Not checked yet</span>
}

/** The whole network at a glance, above the site cards. */
function Overview({
  sites, gear, radios, onOffline,
}: {
  sites: number
  gear: InventoryRow[]
  radios: SiteRadios
  onOffline: () => void
}) {
  const up = gear.filter((r) => r.status === 'up').length
  const down = gear.filter((r) => r.status === 'down').length
  const unknown = gear.length - up - down
  const hit = affected(gear, radios)
  const cell = 'rounded-xl border border-gray-800 bg-gray-900 px-4 py-3'
  const num = 'text-2xl font-semibold tabular-nums'
  const lbl = 'text-xs text-gray-500'
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      <div className={cell}><p className={num + ' text-white'}>{sites}</p><p className={lbl}>{sites === 1 ? 'Site' : 'Sites'}</p></div>
      <div className={cell}><p className={num + ' text-green-400'}>{up}</p><p className={lbl}>Devices online</p></div>
      {down ? (
        <button
          type="button"
          onClick={onOffline}
          className={cell + ' border-red-900/60 bg-red-950/20 text-left transition hover:border-red-700 hover:bg-red-950/40'}
        >
          <p className={num + ' text-red-400'}>{down}</p>
          <p className={lbl}>
            Devices offline{hit ? <span className="font-semibold text-red-300"> · {hit} {hit === 1 ? 'customer' : 'customers'} affected</span> : null}
            <span className="ml-1 text-red-300/80">· See which</span>
          </p>
        </button>
      ) : (
        <div className={cell}>
          <p className={num + ' text-gray-500'}>0</p>
          <p className={lbl}>Devices offline</p>
        </div>
      )}
      <div className={cell}><p className={num + ' text-gray-400'}>{unknown}</p><p className={lbl}>Not checked yet</p></div>
    </div>
  )
}

/** One site card. */
function SiteTile({
  title, sub, rows, customers, hit, selected, onClick,
}: {
  title: string
  sub: string
  rows: InventoryRow[]
  customers: number
  hit: number
  selected: boolean
  onClick: () => void
}) {
  const down = rows.some((r) => r.status === 'down')
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={selected}
      className={
        'flex flex-col gap-2 rounded-xl border p-4 text-left transition ' +
        (selected
          ? 'border-blue-500 bg-blue-500/10 ring-1 ring-blue-500/40'
          : down
            ? 'border-red-900/70 bg-gray-900 hover:border-red-800'
            : 'border-gray-800 bg-gray-900 hover:border-gray-700')
      }
    >
      <span className="flex items-start justify-between gap-2">
        <span className="min-w-0">
          <span className="block truncate font-semibold text-white">{title}</span>
          <span className="block text-[11px] text-gray-500">{sub}</span>
        </span>
        <span className="shrink-0 rounded-md bg-gray-800 px-2 py-0.5 text-xs font-semibold tabular-nums text-gray-200">
          {rows.length} {rows.length === 1 ? 'device' : 'devices'}
        </span>
      </span>
      <Counts rows={rows} />
      {customers ? <span className="text-[11px] text-gray-500">Serves {customers} {customers === 1 ? 'customer' : 'customers'}</span> : null}
      {hit ? <span className="text-[11px] font-semibold text-red-300">{hit} {hit === 1 ? 'customer' : 'customers'} affected</span> : null}
    </button>
  )
}

/** "Mimosa 10.11.4.15" needs no second 10.11.4.15 under it. */
function subtitle(r: InventoryRow): string {
  const parts = [equipmentLabel(r.kind, r.model, r.radioMode)]
  if (!r.model && r.brand && !r.name.toLowerCase().includes(r.brand.toLowerCase())) parts.push(r.brand)
  if (r.ip && !r.name.includes(r.ip)) parts.push(r.ip)
  return parts.join(' · ')
}

/** The equipment at the chosen site, each opening what it can. */
function DeviceList({
  rows, radios, onAccessPoint,
}: {
  rows: InventoryRow[]
  radios: SiteRadios
  onAccessPoint: (r: InventoryRow) => void
}) {
  if (!rows.length) {
    return <p className="px-4 py-8 text-center text-sm text-gray-500">No equipment here yet.</p>
  }
  return (
    <ul className="divide-y divide-gray-800">
      {rows.map((r) => {
        const pic = equipmentPicture({ kind: r.kind, brand: r.brand, model: r.model, serial: null })
        const info = r.deviceId != null ? radios.byDevice[r.deviceId] : undefined
        const inner = (
          <>
            <span className="flex h-12 w-16 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-white/90">
              {pic ? (
                <DeviceAvatar kind={r.kind} brand={r.brand} model={r.model} size="sm" />
              ) : (
                <DeviceIcon kind={r.kind} className="h-7 w-7 text-gray-500" />
              )}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-semibold text-white">{r.name}</span>
              <span className="block truncate text-xs text-gray-500">{subtitle(r)}</span>
              {r.status === 'down' && info?.customers ? (
                <span className="block text-xs font-semibold text-red-300">
                  {info.customers} {info.customers === 1 ? 'customer' : 'customers'} affected
                </span>
              ) : null}
            </span>
            <span className="hidden shrink-0 sm:block"><Status s={r.status} /></span>
          </>
        )
        if (isRadio(r)) {
          const n = info?.connected ?? 0
          return (
            <li key={r.key}>
              <button
                type="button"
                onClick={() => onAccessPoint(r)}
                className="flex w-full items-center gap-3 px-4 py-3 text-left transition hover:bg-gray-800/50"
              >
                {inner}
                <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-gray-800 px-2 py-1 text-[11px] font-semibold text-gray-300">
                  <Radio className="h-3.5 w-3.5" aria-hidden />
                  {n ? n + (n === 1 ? ' connected radio' : ' connected radios') : 'Connected radios'}
                </span>
              </button>
            </li>
          )
        }
        if (r.href) {
          return (
            <li key={r.key}>
              <Link href={r.href} className="flex items-center gap-3 px-4 py-3 transition hover:bg-gray-800/50">
                {inner}
                <ChevronRight className="h-4 w-4 shrink-0 text-gray-600" aria-hidden />
              </Link>
            </li>
          )
        }
        return (
          <li key={r.key} className="flex items-center gap-3 px-4 py-3">
            {inner}
          </li>
        )
      })}
    </ul>
  )
}

/** The customers on a site's access points. */
function CustomerList({ list }: { list: SiteRadios['bySite'][number] }) {
  if (!list.length) {
    return (
      <p className="px-4 py-8 text-center text-sm text-gray-500">
        No customers found on this site’s access points yet. They show once ISPMan has read each access point’s connected radios.
      </p>
    )
  }
  return (
    <ul className="divide-y divide-gray-800">
      {list.map((c) => (
        <li key={c.customerId}>
          <Link
            href={'/dashboard/customers/' + c.customerId}
            className="flex items-center justify-between gap-3 px-4 py-2.5 transition hover:bg-gray-800/50"
          >
            <span className="min-w-0">
              <span className="block truncate text-sm font-medium text-white">{c.name}</span>
              <span className="block truncate text-xs text-gray-500">On {c.apName}</span>
            </span>
            {c.signal != null ? (
              <span
                className={
                  'shrink-0 text-xs font-semibold tabular-nums ' +
                  (c.signal >= -65 ? 'text-green-400' : c.signal >= -75 ? 'text-amber-300' : 'text-red-400')
                }
              >
                {c.signal} dBm
              </span>
            ) : null}
          </Link>
        </li>
      ))}
    </ul>
  )
}

const since = (iso: string | null | undefined) => {
  if (!iso) return null
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return mins + ' min'
  const h = Math.round(mins / 60)
  if (h < 48) return h + (h === 1 ? ' hour' : ' hours')
  return Math.round(h / 24) + ' days'
}

/** Every offline device, the ones leaving most customers without service first. */
function OfflineList({
  rows, radios, siteName, onAccessPoint, onSite,
}: {
  rows: InventoryRow[]
  radios: SiteRadios
  siteName: (id: number | null) => string
  onAccessPoint: (r: InventoryRow) => void
  onSite: (id: number) => void
}) {
  const hitOf = (r: InventoryRow) => (r.deviceId != null ? radios.byDevice[r.deviceId]?.customers ?? 0 : 0)
  const list = [...rows].sort((a, b) => hitOf(b) - hitOf(a) || rank(a.kind) - rank(b.kind) || a.name.localeCompare(b.name))
  return (
    <ul className="-mx-1 max-h-[65vh] divide-y divide-gray-800 overflow-y-auto">
      {list.map((r) => {
        const hit = hitOf(r)
        const ago = since(r.statusSince)
        return (
          <li key={r.key} className="flex items-center gap-3 px-1 py-3">
            <span className="flex h-11 w-14 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-white/90">
              {equipmentPicture({ kind: r.kind, brand: r.brand, model: r.model, serial: null }) ? (
                <DeviceAvatar kind={r.kind} brand={r.brand} model={r.model} size="sm" />
              ) : (
                <DeviceIcon kind={r.kind} className="h-6 w-6 text-gray-500" />
              )}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-semibold text-white">{r.name}</span>
              <span className="block truncate text-xs text-gray-500">{subtitle(r)}</span>
              <span className="block text-xs">
                {r.siteId != null ? (
                  <button type="button" onClick={() => onSite(r.siteId as number)} className="font-medium text-blue-400 hover:text-blue-300">
                    {siteName(r.siteId)}
                  </button>
                ) : (
                  <span className="text-gray-500">Not at a site</span>
                )}
                {ago ? <span className="text-gray-500"> · offline {ago}</span> : null}
                {hit ? <span className="font-semibold text-red-300"> · {hit} {hit === 1 ? 'customer' : 'customers'} affected</span> : null}
              </span>
            </span>
            {isRadio(r) && hit ? (
              <button
                type="button"
                onClick={() => onAccessPoint(r)}
                className="shrink-0 rounded-md bg-gray-800 px-2 py-1 text-[11px] font-semibold text-gray-300 hover:bg-gray-700"
              >
                Who is affected
              </button>
            ) : r.href ? (
              <Link href={r.href} className="shrink-0 rounded-md bg-gray-800 px-2 py-1 text-[11px] font-semibold text-gray-300 hover:bg-gray-700">
                Open
              </Link>
            ) : null}
          </li>
        )
      })}
    </ul>
  )
}

type Tab = 'devices' | 'customers' | 'ports'

export function SiteManager({
  sites, rows, map, radios, canManage, ready,
}: {
  sites: SiteView[]
  rows: InventoryRow[]
  map: NetworkMapData
  radios: SiteRadios
  canManage: boolean
  ready: boolean
}) {
  const router = useRouter()
  const params = useSearchParams()
  const [adding, setAdding] = useState(false)
  const [ap, setAp] = useState<InventoryRow | null>(null)
  const [tab, setTab] = useState<Tab>('devices')
  const [offlineOpen, setOfflineOpen] = useState(false)
  const name = new Map(sites.map((s) => [s.id, s.name]))
  const gear = rows.filter((r) => atSiteKind(r.kind))
  const loose = gear.filter((r) => r.siteId == null)
  const sorted = (list: InventoryRow[]) =>
    [...list].sort((a, b) => rank(a.kind) - rank(b.kind) || a.name.localeCompare(b.name))
  const atSite = (id: number) => gear.filter((r) => r.siteId === id)
  const allRouters = rows
    .filter((r) => r.place.table === 'router')
    .map((r): MapRouterInfo => ({ tunnelId: r.place.id, name: r.name, siteId: r.siteId }))

  // Sites with something offline first; otherwise as they were added.
  const ordered = [...sites].sort(
    (a, b) => Number(atSite(b.id).some((r) => r.status === 'down')) - Number(atSite(a.id).some((r) => r.status === 'down'))
  )

  // The chosen site lives in the address (?site=3), so a reload or a link
  // keeps it. With nothing chosen, the first site with a problem, or with
  // equipment.
  const first =
    ordered.find((s) => atSite(s.id).some((r) => r.status === 'down'))?.id ??
    ordered.find((s) => atSite(s.id).length)?.id ??
    ordered[0]?.id ??
    null
  const initial = (): number | null => {
    const raw = params.get('site')
    if (raw && sites.some((s) => String(s.id) === raw)) return Number(raw)
    return first
  }
  const [chosen, setChosen] = useState<number | null>(initial)
  const choose = (v: number) => {
    setChosen(v)
    setTab('devices')
    try {
      const u = new URL(window.location.href)
      u.searchParams.set('site', String(v))
      window.history.replaceState(window.history.state, '', u.toString())
    } catch {
      // the address is only a convenience
    }
  }

  if (!ready) {
    return (
      <div className="max-w-2xl rounded-xl border border-amber-900/50 bg-amber-950/30 px-4 py-3">
        <p className="text-sm font-semibold text-amber-300">Migration required</p>
        <p className="mt-1 text-xs text-amber-300/80">Sites need migration 0061.</p>
      </div>
    )
  }

  const site = chosen != null ? sites.find((s) => s.id === chosen) ?? null : null
  const shown = site ? atSite(site.id) : []
  const customers = site ? radios.bySite[site.id] ?? [] : []
  const siteRouters = site ? allRouters.filter((r) => r.siteId === site.id) : []
  const looseRouters = allRouters.filter((r) => r.siteId == null)
  const links = site
    ? [...new Set([
        ...gear.filter((r) => r.siteId === site.id && r.linksToSiteId != null).map((r) => r.linksToSiteId as number),
        ...gear.filter((r) => r.linksToSiteId === site.id && r.siteId != null && r.siteId !== site.id).map((r) => r.siteId as number),
      ])]
    : []
  const downHere = shown.filter((r) => r.status === 'down').length
  const tabBtn = (t: Tab, label: string, count?: number) => (
    <button
      type="button"
      onClick={() => setTab(t)}
      aria-pressed={tab === t}
      className={
        'border-b-2 px-3 py-2 text-xs font-semibold transition ' +
        (tab === t ? 'border-blue-500 text-white' : 'border-transparent text-gray-500 hover:text-gray-300')
      }
    >
      {label}
      {count != null ? <span className="ml-1.5 tabular-nums text-gray-500">{count}</span> : null}
    </button>
  )

  return (
    <div className="max-w-6xl space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-sm text-gray-500">
          Your towers, rooftops and buildings, and the equipment at each. Pick a site to see its equipment;
          pick an access point to see the radios connected to it.
        </p>
        {canManage ? (
          <button type="button" onClick={() => setAdding(true)} className={primary}>
            Add site
          </button>
        ) : null}
      </div>

      {sites.length || gear.length ? (
        <Overview sites={sites.length} gear={gear} radios={radios} onOffline={() => setOfflineOpen(true)} />
      ) : null}

      {sites.length === 0 ? (
        <div className="rounded-xl border border-gray-800 bg-gray-900 px-5 py-10 text-center">
          <p className="text-sm text-gray-300">No sites yet.</p>
          <p className="mt-1 text-xs text-gray-500">
            Add one for each tower or building with equipment on it, starting with the one your main router is at.
          </p>
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {ordered.map((s) => (
            <SiteTile
              key={s.id}
              title={s.name}
              sub={siteKindLabel(s.kind)}
              rows={atSite(s.id)}
              customers={Math.max(map.customersBySite[s.id] ?? 0, radios.bySite[s.id]?.length ?? 0)}
              hit={affected(atSite(s.id), radios)}
              selected={chosen === s.id}
              onClick={() => choose(s.id)}
            />
          ))}
        </div>
      )}

      {site ? (
        <section className="rounded-xl border border-gray-800 bg-gray-900">
          <header className="flex flex-wrap items-center justify-between gap-3 px-4 pt-3">
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-white">{site.name}</h2>
              <p className="text-xs text-gray-500">
                {downHere ? (
                  <span className="font-semibold text-red-400">{downHere} offline · </span>
                ) : shown.length ? (
                  <span className="font-semibold text-green-400">All online · </span>
                ) : null}
                {shown.length ? summarise(shown) : 'Nothing here yet'}
                {links.length ? ' · Links to ' + links.map((id) => name.get(id) ?? 'a removed site').join(', ') : ''}
              </p>
            </div>
            <Link
              href={'/dashboard/network/sites/' + site.id}
              className="rounded-lg bg-gray-800 px-3 py-1.5 text-xs font-semibold text-gray-200 hover:bg-gray-700"
            >
              {canManage ? 'Manage site' : 'Site details'}
            </Link>
          </header>
          <nav className="mt-2 flex gap-1 border-b border-gray-800 px-2" aria-label="Site">
            {tabBtn('devices', 'Devices', shown.length)}
            {tabBtn('customers', 'Customers', customers.length)}
            {tabBtn('ports', 'Ports')}
          </nav>
          {tab === 'devices' ? (
            <DeviceList rows={sorted(shown)} radios={radios} onAccessPoint={setAp} />
          ) : tab === 'customers' ? (
            <CustomerList list={customers} />
          ) : siteRouters.length ? (
            <div className="p-4">
              <NetworkMap
                map={map}
                rows={rows}
                routers={siteRouters}
                sites={sites.map((s) => ({ id: s.id, name: s.name }))}
                canManage={canManage}
              />
            </div>
          ) : (
            <p className="px-4 py-8 text-center text-sm text-gray-500">
              No router at this site. Ports show for a site with a router on it.
            </p>
          )}
        </section>
      ) : null}

      {loose.length ? (
        <details className="group rounded-xl border border-dashed border-gray-700 bg-gray-900/60">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3">
            <div>
              <span className="block text-sm font-semibold text-white">Equipment not at a site ({loose.length})</span>
              <Counts rows={loose} />
            </div>
            <span className="flex items-center gap-3">
              <Link href="/dashboard/network/devices" className="text-xs font-semibold text-blue-400 hover:text-blue-300">
                Place them on the Devices page
              </Link>
              <ChevronRight className="h-4 w-4 text-gray-500 transition group-open:rotate-90" aria-hidden />
            </span>
          </summary>
          <div className="border-t border-gray-800">
            <DeviceList rows={sorted(loose)} radios={radios} onAccessPoint={setAp} />
          </div>
        </details>
      ) : null}

      {looseRouters.length ? (
        <details className="group rounded-xl border border-gray-800 bg-gray-900">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3">
            <span>
              <span className="block text-sm font-semibold text-white">Ports on routers not at a site</span>
              <span className="block text-xs text-gray-500">What is plugged into each port, and what is behind it.</span>
            </span>
            <ChevronRight className="h-4 w-4 text-gray-500 transition group-open:rotate-90" aria-hidden />
          </summary>
          <div className="border-t border-gray-800 p-4">
            <NetworkMap
              map={map}
              rows={rows}
              routers={looseRouters}
              sites={sites.map((s) => ({ id: s.id, name: s.name }))}
              canManage={canManage}
            />
          </div>
        </details>
      ) : null}

      {offlineOpen ? (
        <Modal title={'Offline devices (' + gear.filter((r) => r.status === 'down').length + ')'} onClose={() => setOfflineOpen(false)}>
          <OfflineList
            rows={gear.filter((r) => r.status === 'down')}
            radios={radios}
            siteName={(id) => (id != null ? name.get(id) ?? 'A removed site' : 'Not at a site')}
            onAccessPoint={(r) => {
              setOfflineOpen(false)
              setAp(r)
            }}
            onSite={(id) => {
              setOfflineOpen(false)
              choose(id)
            }}
          />
        </Modal>
      ) : null}

      {ap && ap.deviceId != null ? (
        <AccessPointPopup deviceId={ap.deviceId} name={ap.name} onClose={() => setAp(null)} />
      ) : null}

      {adding ? (
        <Modal title="Add a site" onClose={() => setAdding(false)}>
          <SiteForm
            onDone={(id) => {
              setAdding(false)
              if (id) router.push('/dashboard/network/sites/' + id)
            }}
          />
        </Modal>
      ) : null}
    </div>
  )
}
