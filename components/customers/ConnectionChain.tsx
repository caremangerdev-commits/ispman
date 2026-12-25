'use client'

import Link from 'next/link'
import { useCallback, useMemo, useState } from 'react'

import { EquipmentPanel } from '@/components/network/EquipmentPanel'
import { IpLink } from '@/components/ui/IpLink'
import type { CustomerDevice } from '@/lib/data/customer-devices'
import { devicePicture, isPanelPicture } from '@/lib/equipment/catalogue'
import type { CustomerAccessPoint } from '@/lib/network/site-radios'

/**
 * HOW THIS CUSTOMER CONNECTS (owner's review of the customer page, 25 Dec
 * 2026, worked out with ChatGPT). The customer hangs directly off one piece of
 * network equipment, so the Network tab starts with that chain:
 *
 *   wireless   Access point  ->  Customer radio  ->  Customer device
 *   fibre      OLT           ->  ONU             ->  Customer device
 *
 * Each box opens that equipment's details; every address in it is clickable.
 * A link ISPMan does not know is drawn as "Not known", never guessed. Stacks
 * on a phone.
 */

type Box = {
  role: string
  name: string
  sub: string | null
  picture: string | null
  ip: string | null
  equipment: { type: 'device' | 'olt'; id: number } | null
  href?: string
  status?: 'online' | 'offline' | null
}

function EquipBox({ box }: { box: Box | null }) {
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  if (!box) {
    return (
      <div className="flex min-h-[92px] flex-1 items-center justify-center rounded-xl border border-dashed border-gray-700 p-3 text-xs text-gray-500">
        Not known
      </div>
    )
  }
  const clickable = !!box.equipment
  return (
    <div className="flex min-w-0 flex-1 gap-3 rounded-xl border border-gray-800 bg-gray-950/60 p-3">
      {box.picture ? (
        <button
          type="button"
          disabled={!clickable}
          onClick={() => setOpen(true)}
          className="flex h-16 w-16 shrink-0 items-center justify-center rounded-lg bg-white/90 p-1.5 disabled:cursor-default"
          aria-label={clickable ? 'Open ' + box.name : undefined}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={box.picture} alt="" className={isPanelPicture(box.picture) ? 'h-full w-full object-cover object-left' : 'max-h-full max-w-full object-contain'} />
        </button>
      ) : null}
      <div className="min-w-0">
        <p className="text-[11px] text-gray-500">
          {box.role}
          {box.status === 'offline' ? <span className="ml-1.5 font-semibold text-red-400">offline</span> : null}
        </p>
        {clickable ? (
          <button type="button" onClick={() => setOpen(true)} className="block max-w-full truncate text-left text-sm font-semibold text-blue-400 hover:text-blue-300" title={box.name}>
            {box.name}
          </button>
        ) : box.href ? (
          <Link href={box.href} className="block truncate text-sm font-semibold text-blue-400 hover:text-blue-300">{box.name}</Link>
        ) : (
          <p className="truncate text-sm font-semibold text-gray-100" title={box.name}>{box.name}</p>
        )}
        {box.sub ? <p className="truncate text-xs text-gray-400" title={box.sub}>{box.sub}</p> : null}
        {box.ip ? <IpLink ip={box.ip} equipment={box.equipment} className="text-xs" /> : null}
      </div>
      {open && box.equipment ? <EquipmentPanel target={box.equipment} onClose={close} /> : null}
    </div>
  )
}

function Hop({ label, detail }: { label: string; detail?: string | null }) {
  return (
    <div className="flex shrink-0 flex-col items-center justify-center px-1 py-1 text-center md:w-28" aria-hidden={!detail}>
      <span className="hidden text-gray-600 md:block">→</span>
      <span className="text-gray-600 md:hidden">↓</span>
      <span className="text-[11px] text-gray-500">{label}</span>
      {detail ? <span className="text-xs font-medium text-gray-200">{detail}</span> : null}
    </div>
  )
}

export function ConnectionChain({
  accessPoint,
  devices,
  oltNames,
  customerMac,
  customerIp,
}: {
  accessPoint: CustomerAccessPoint | null
  devices: CustomerDevice[] | null
  oltNames: Record<number, string>
  customerMac: string | null
  customerIp: string | null
}) {
  const radio = useMemo(() => devices?.find((d) => d.kind === 'cpe') ?? null, [devices])
  const onu = useMemo(() => devices?.find((d) => d.kind === 'onu') ?? null, [devices])
  const fibre = !!onu && !radio

  const upstream: Box | null = fibre
    ? onu?.oltId
      ? { role: 'OLT', name: oltNames[onu.oltId] ?? 'OLT', sub: onu.onuRef ? 'Port ' + onu.onuRef.split(':')[0] : null, picture: devicePicture({ kind: 'olt' }).src, ip: null, equipment: { type: 'olt', id: onu.oltId } }
      : null
    : accessPoint
      ? {
          role: 'Access point',
          name: accessPoint.name,
          sub: [accessPoint.model, accessPoint.site].filter(Boolean).join(', ') || null,
          picture: devicePicture({ kind: 'ap', model: accessPoint.model }).src,
          ip: accessPoint.ip,
          equipment: accessPoint.id > 0 ? { type: 'device', id: accessPoint.id } : null,
          status: accessPoint.status === 'down' ? 'offline' : null,
        }
      : null

  const own = fibre ? onu : radio
  const middle: Box | null = own
    ? {
        role: fibre ? 'ONU' : 'Customer radio',
        name: own.name,
        sub: [own.model, own.mac ? 'MAC ' + own.mac : null].filter(Boolean).join(', ') || null,
        picture: devicePicture({ kind: own.kind, model: own.model, brand: own.brand, serial: own.serial }).src,
        ip: own.ip,
        equipment: { type: 'device', id: own.id },
        status: fibre && own.live ? (own.live.online ? 'online' : 'offline') : null,
      }
    : null

  const device: Box | null = customerMac || customerIp
    ? { role: 'Customer device', name: customerMac ? 'MAC ' + customerMac : 'Their device', sub: 'Seen by the router', picture: null, ip: customerIp, equipment: null }
    : null

  const link = fibre
    ? { label: 'Fibre', detail: onu?.live?.rx != null ? onu.live.rx.toFixed(1) + ' dBm' : null }
    : { label: 'Wireless link', detail: accessPoint?.signal != null ? accessPoint.signal + ' dBm' : null }

  if (!upstream && !middle && !device) return null
  return (
    <section className="rounded-xl border border-gray-800 bg-gray-900 p-4">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold text-white">How this customer connects</h2>
        {accessPoint?.readAt && !fibre ? (
          <p className="text-[11px] text-gray-500">Access point read {new Date(accessPoint.readAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</p>
        ) : null}
      </div>
      <div className="flex flex-col items-stretch md:flex-row md:items-center">
        <EquipBox box={upstream} />
        <Hop label={link.label} detail={link.detail} />
        <EquipBox box={middle} />
        <Hop label="Cable" />
        <EquipBox box={device} />
      </div>
      <p className="mt-2 text-right text-[11px]">
        <Link href="/dashboard/network/overview" className="text-blue-400 hover:text-blue-300">View on network map</Link>
      </p>
    </section>
  )
}
