'use client'

import Link from 'next/link'

import { IpLink } from '@/components/ui/IpLink'
import { useEffect, useState } from 'react'
import { Server } from 'lucide-react'

import { TabLink } from '@/components/customers/CustomerTabs'
import { loadOnuDetail } from '@/app/actions/olts'
import { OnuDrops, OnuDropsLine, type OltDrop } from '@/components/customers/OnuDrops'
import { OnuRefresh } from '@/components/customers/OnuRefresh'
import { OnuWifiPassword } from '@/components/customers/OnuWifiPassword'
import { RadioSignal } from '@/components/customers/RadioSignal'
import { SetModel } from '@/components/customers/SetModel'
import { DeviceAvatar } from '@/components/equipment/DeviceAvatar'
import { SignalHistory } from '@/components/network/SignalHistory'
import type { CustomerDevice } from '@/lib/data/customer-devices'
import { equipmentPicture } from '@/lib/equipment/pictures'
import { timeAgo } from '@/lib/format'

/**
 * What is installed at the customer's premises, with its picture.
 *
 * STATUS IS THE DEVICE'S OWN, READ, NOT THE ACCOUNT'S. An ONU's comes from the
 * OLT's last reading (or a Refresh just now); anything else has no reading of
 * its own here and says so, rather than borrowing the customer's RADIUS state.
 *
 * `compact` is the Overview card: picture, model, status and a link to the
 * Network tab. The full version is the Network tab's: the light level on its
 * scale, where the ONU sits on the OLT, its light history, and every other
 * reading ISPMan has for the device.
 */

const KIND: Record<string, string> = { onu: 'ONU', cpe: 'Customer radio', ap: 'Access point', router: 'Router', other: 'Device' }

type Reading = { online: boolean; rx: number | null; at: number; distance?: string | null; onlineFor?: string | null }

/** Good, weak or bad, by the usual GPON receive range. */
function rxTone(dbm: number): { text: string; word: string } {
  if (dbm < -27 || dbm > -8) return { text: 'text-red-400', word: dbm > -8 ? 'Too strong' : 'Poor' }
  if (dbm < -25) return { text: 'text-amber-300', word: 'Weak' }
  return { text: 'text-green-400', word: 'Good' }
}

function Status({ r, kind }: { r: Reading | null; kind: string }) {
  // A radio's state comes from its access point, shown under Wireless signal.
  if (!r) return kind === 'onu' ? <span className="text-xs text-gray-500">No reading from the OLT yet</span> : null
  return (
    <span className="inline-flex items-center gap-1.5 text-xs">
      <span aria-hidden className={'h-2 w-2 rounded-full ' + (r.online ? 'bg-green-500' : 'bg-red-500')} />
      <span className={r.online ? 'font-medium text-green-400' : 'font-medium text-red-400'}>
        {r.online ? 'Online' : 'Offline'}
      </span>
      <span className="text-gray-500">· read {timeAgo(new Date(r.at).toISOString())}</span>
    </span>
  )
}

/** The received light on a scale from -32 to -8 dBm, with the weak and poor zones marked. */
function RxScale({ dbm }: { dbm: number | null }) {
  if (dbm === null) return <p className="text-2xl font-semibold text-gray-500">—</p>
  const lo = -32
  const hi = -8
  const pos = (v: number) => ((Math.max(lo, Math.min(hi, v)) - lo) / (hi - lo)) * 100
  const tone = rxTone(dbm)
  return (
    <div>
      <p className={'text-3xl font-semibold tabular-nums ' + tone.text}>
        {dbm.toFixed(1)} <span className="text-base font-medium">dBm</span>
        <span className="ml-2 align-middle text-xs font-semibold">{tone.word}</span>
      </p>
      <div className="relative mt-2 h-2 w-full max-w-sm overflow-hidden rounded-full bg-gray-800">
        <span className="absolute inset-y-0 left-0 bg-red-500/50" style={{ width: pos(-27) + '%' }} />
        <span className="absolute inset-y-0 bg-amber-400/50" style={{ left: pos(-27) + '%', width: pos(-25) - pos(-27) + '%' }} />
        <span className="absolute inset-y-0 right-0 bg-green-500/50" style={{ left: pos(-25) + '%' }} />
      </div>
      <div className="relative h-3 w-full max-w-sm">
        <span
          aria-hidden
          className="absolute -top-0.5 h-0 w-0 -translate-x-1/2 border-x-[5px] border-b-[6px] border-x-transparent border-b-gray-200"
          style={{ left: pos(dbm) + '%' }}
        />
      </div>
      <p className="relative h-3 max-w-sm text-[10px] text-gray-500">
        <span className="absolute left-0">-32</span>
        <span className="absolute -translate-x-1/2" style={{ left: pos(-27) + '%' }}>-27</span>
        <span className="absolute translate-x-1" style={{ left: pos(-25) + '%' }}>-25</span>
        <span className="absolute right-0">-8 dBm</span>
      </p>
      <p className="mt-1 text-[10px] text-gray-500">Below -27 dBm the connection drops; -25 to -27 is weak.</p>
    </div>
  )
}

/** "gpon-onu_1/1/2:22" → port "1/1/2", ONU 22. */
function splitRef(ref: string | null): { port: string | null; onu: string | null } {
  if (!ref) return { port: null, onu: null }
  const m = /(\d+\/\d+\/\d+):(\d+)/.exec(ref)
  return m ? { port: m[1], onu: m[2] } : { port: ref, onu: null }
}

function Fact({ label, children, mono }: { label: string; children: React.ReactNode; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] text-gray-500">{label}</dt>
      <dd className={'text-sm font-medium text-gray-100 ' + (mono ? 'break-all font-mono text-[13px]' : 'truncate')}>{children}</dd>
    </div>
  )
}

function Item({
  d, compact, oltName, customerId, currentIp,
}: {
  d: CustomerDevice
  compact?: boolean
  oltName?: string
  customerId?: number
  currentIp?: string | null
}) {
  const [fresh, setFresh] = useState<Reading | null>(null)
  const [oltDrops, setOltDrops] = useState<OltDrop[] | null>(null)
  const onuLive = d.kind === 'onu' && !!d.oltId && !!d.onuRef && !compact
  const [readingOlt, setReadingOlt] = useState(onuLive)
  // The Network tab reads the ONU from its OLT straight away: its state now,
  // and the OLT's own list of recent drops with the reason for each.
  useEffect(() => {
    if (!onuLive) return
    let gone = false
    loadOnuDetail(d.oltId as number, d.onuRef as string)
      .then((res) => {
        if (gone || !res.ok) return
        setOltDrops(res.detail.history)
        setFresh({ online: res.detail.online, rx: res.detail.onuRx, at: Date.now(), distance: res.detail.distance, onlineFor: res.detail.onlineFor })
      })
      .catch(() => undefined)
      .finally(() => {
        if (!gone) setReadingOlt(false)
      })
    return () => {
      gone = true
    }
  }, [onuLive, d.oltId, d.onuRef])
  const saved: Reading | null = d.live ? { online: d.live.online, rx: d.live.rx, at: Date.parse(d.live.readAt) } : null
  const r = fresh ?? saved
  const p = equipmentPicture(d)
  // The device's own model when known; the picture's name only when it is not.
  const realModel = d.model && d.model.toUpperCase() !== 'GENERIC' ? d.model : null
  const title = realModel
    ? (d.brand && !realModel.toLowerCase().includes(d.brand.toLowerCase()) && d.kind !== 'onu' ? d.brand + ' ' : '') + realModel.replace(/^ZTE-/i, 'ZTE ')
    : p ? p.label : KIND[d.kind] || 'Device'
  const ref = splitRef(d.onuRef)

  if (compact) {
    return (
      <li className="flex items-center gap-4 px-4 py-3">
        {p ? <DeviceAvatar kind={d.kind} brand={d.brand} model={d.model} serial={d.serial} size="md" /> : null}
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-white">{title}</p>
          <p className="text-xs text-gray-500">{KIND[d.kind] ?? 'Device'}{d.name && d.name !== d.model ? ' · ' + d.name : ''}</p>
          <div className="mt-1.5"><Status r={r} kind={d.kind} /></div>
          {d.kind === 'onu' && r?.online && r.rx !== null ? (
            <p className="mt-1 text-xs text-gray-500">
              Light <span className={'font-semibold tabular-nums ' + rxTone(r.rx).text}>{r.rx.toFixed(1)} dBm</span>
            </p>
          ) : null}
          {d.kind === 'onu' ? <OnuDropsLine stored={d.drops ?? []} /> : null}
        </div>
      </li>
    )
  }

  return (
    <li className="px-4 py-4">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
        {p ? (
          <div className="flex justify-center rounded-lg bg-gray-950 p-3 sm:w-64">
            <DeviceAvatar kind={d.kind} brand={d.brand} model={d.model} serial={d.serial} size="lg" />
          </div>
        ) : null}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="truncate text-base font-semibold text-white">{title}</p>
              <p className="text-xs text-gray-500">{KIND[d.kind] ?? 'Device'}{d.name && d.name !== d.model ? ' · ' + d.name : ''}</p>
              <div className="mt-1.5"><Status r={r} kind={d.kind} /></div>
            </div>
            <div className="flex flex-wrap items-start gap-1.5">
              <SetModel deviceId={d.id} kind={d.kind} current={d.model} />
            {d.kind === 'onu' && d.oltId ? (
              <>
                <Link
                  href={'/dashboard/network/olts/' + d.oltId}
                  className="inline-flex items-center gap-1 rounded-md bg-gray-800 px-2.5 py-1 text-xs font-semibold text-gray-300 transition hover:bg-gray-700"
                >
                  <Server className="h-3.5 w-3.5" aria-hidden />
                  View OLT
                </Link>
                {d.onuRef ? (
                  <OnuRefresh
                    oltId={d.oltId}
                    onuRef={d.onuRef}
                    onReading={(x) => {
                      setFresh({ online: x.online, rx: x.rx, at: x.at, distance: x.distance, onlineFor: x.onlineFor })
                      setOltDrops(x.history)
                    }}
                  />
                ) : null}
                {d.serial ? <OnuWifiPassword serial={d.serial} /> : null}
              </>
            ) : null}
            </div>
          </div>

          {d.kind === 'onu' ? (
            <div className="mt-4">
              <p className="mb-1 text-[11px] text-gray-500">Light level received by the ONU</p>
              <RxScale dbm={r?.online ? r.rx : null} />
            </div>
          ) : null}

          {d.kind === 'onu' ? <OnuDrops stored={d.drops ?? []} olt={oltDrops} reading={readingOlt} /> : null}

          {d.kind === 'cpe' && customerId ? <RadioSignal customerId={customerId} currentIp={currentIp} /> : null}

          {d.kind === 'onu' && d.oltId ? (
            <dl className="mt-4 grid grid-cols-3 gap-x-4 gap-y-2 rounded-lg bg-gray-950/60 px-3 py-2.5">
              <Fact label="Serving OLT">
                <Link href={'/dashboard/network/olts/' + d.oltId} className="text-blue-400 hover:text-blue-300">
                  {oltName ?? 'OLT'}
                </Link>
              </Fact>
              <Fact label="PON port" mono>{ref.port ?? '—'}</Fact>
              <Fact label="ONU number" mono>{ref.onu ?? '—'}</Fact>
            </dl>
          ) : null}

          <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-2 sm:grid-cols-3">
            {d.serial ? <Fact label="Serial" mono>{d.serial}</Fact> : null}
            {d.mac ? <Fact label="MAC" mono>{d.mac}</Fact> : null}
            {d.ip ? <Fact label="Address" mono><IpLink ip={d.ip} equipment={{ type: 'device', id: d.id }} /></Fact> : null}
            {d.live?.phase ? <Fact label="State on the OLT">{d.live.phase}</Fact> : null}
            {fresh?.distance ? <Fact label="Distance">{fresh.distance}</Fact> : null}
            {fresh?.onlineFor ? <Fact label="Online for">{fresh.onlineFor}</Fact> : null}
          </dl>

          {p ? (
            // The picture note, as a hover hint rather than a line on every visit.
            <p
              className="mt-3 inline-block cursor-help text-[11px] text-gray-600"
              title={
                !realModel
                  ? 'The exact model is not known, so this is a typical ' + p.label + '.'
                  : p.label.toLowerCase().replace(/\s/g, '').includes(realModel.replace(/^ZTE-/i, '').toLowerCase().replace(/\s/g, ''))
                    ? 'Picture is an illustration of the model; port positions may differ.'
                    : 'Picture shows a ' + p.label + ', the nearest model ISPMan has a picture of.'
              }
            >
              ⓘ About this picture
            </p>
          ) : null}
        </div>
      </div>
      {d.kind === 'onu' && d.signal ? <SignalHistory days={d.signal} /> : null}
    </li>
  )
}

export function CustomerEquipment({
  devices, compact, oltNames, customerId, currentIp,
}: {
  devices: CustomerDevice[] | null
  /** The address on the customer's page, which finds their radio at its access point. */
  currentIp?: string | null
  /** The customer, for reading their radio's signal on the full card. */
  customerId?: number
  compact?: boolean
  oltNames?: Record<number, string>
}) {
  const list = devices ?? []
  return (
    <section className="rounded-xl border border-gray-800 bg-gray-900">
      <header className="flex items-center justify-between gap-3 border-b border-gray-800 px-4 py-2.5">
        <h2 className="text-sm font-semibold text-white">{compact ? 'Connected equipment' : 'Equipment at the premises'}</h2>
        {compact && list.length ? <TabLink tab="network">Network details</TabLink> : null}
      </header>
      {list.length === 0 ? (
        <div className="px-4 py-4">
          <p className="text-sm text-gray-500">
            No equipment linked to this customer yet. Link their ONU or radio under Connection.
          </p>
          {/* No radio linked, but their address finds it at its access point. */}
          {!compact && customerId && currentIp ? (
            <div className="mt-3">
              <p className="mb-1 text-[11px] text-gray-500">Their radio, found by the address {currentIp}</p>
              <RadioSignal customerId={customerId} currentIp={currentIp} />
            </div>
          ) : null}
        </div>
      ) : (
        <ul className="divide-y divide-gray-800">
          {list.map((d) => (
            <Item key={d.id} d={d} compact={compact} customerId={customerId} currentIp={currentIp} oltName={d.oltId ? oltNames?.[d.oltId] : undefined} />
          ))}
        </ul>
      )}
    </section>
  )
}
