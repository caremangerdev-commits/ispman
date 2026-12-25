'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'

import { openAccessPoint } from '@/app/actions/radios'
import { PlainIpLink } from '@/components/ui/PlainIpLink'
import { devicePicture } from '@/lib/equipment/catalogue'
import type { ApView } from '@/lib/network/radio-jobs'

/**
 * THE RADIOS ON AN ACCESS POINT, inside its equipment panel (owner, 25 Dec
 * 2026: "if it's an access point it should be showing the stations
 * connected"). Read when the panel opens: from SNMP when it is on, otherwise by
 * signing in to the radio, otherwise the list saved at its last answer.
 */

const signalTone = (dbm: number | null) =>
  dbm == null ? 'text-gray-500' : dbm >= -65 ? 'text-emerald-300' : dbm >= -75 ? 'text-amber-300' : 'text-red-300'

const since = (s: number | null) => {
  if (s == null) return null
  const d = Math.floor(s / 86400)
  const h = Math.floor((s % 86400) / 3600)
  return d ? d + 'd ' + h + 'h' : h + 'h ' + Math.floor((s % 3600) / 60) + 'm'
}

export function ApStations({ deviceId }: { deviceId: number }) {
  const [view, setView] = useState<ApView | null>(null)

  useEffect(() => {
    let live = true
    openAccessPoint(deviceId)
      .then((v) => live && setView(v))
      .catch(() => live && setView({ ok: false, error: 'Could not read this access point.' }))
    return () => {
      live = false
    }
  }, [deviceId])

  return (
    <section className="rounded-lg border border-gray-800 p-3">
      <h3 className="text-xs font-semibold text-gray-200">
        Customer radios on this access point{view?.ok ? ' (' + view.radios.length + ')' : ''}
      </h3>
      {!view ? (
        <p className="mt-2 text-xs text-gray-400">Reading the access point…</p>
      ) : !view.ok ? (
        <p className="mt-2 text-xs text-amber-300">{view.error}</p>
      ) : view.radios.length === 0 ? (
        <p className="mt-2 text-xs text-gray-400">No radios are connected right now.</p>
      ) : (
        <>
          {view.savedAt ? (
            <p className="mt-1 text-[11px] text-amber-300">The access point did not answer. This is the list from the last time it did.</p>
          ) : null}
          <ul className="mt-2 divide-y divide-gray-800">
            {[...view.radios]
              .sort((a, b) => (a.signal ?? -999) - (b.signal ?? -999))
              .map((r) => {
                const pic = devicePicture({ kind: 'cpe', model: r.model, brand: 'Ubiquiti' })
                const title = r.customer?.name ?? r.name ?? r.mac
                return (
                  <li key={r.mac} className="flex items-center gap-3 py-2 text-xs">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={pic.src} alt="" className="h-8 w-8 shrink-0 rounded bg-white/90 object-contain p-0.5" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-gray-100">
                        {r.customer ? (
                          <Link href={'/dashboard/customers/' + r.customer.id} className="text-blue-400 hover:underline">{title}</Link>
                        ) : (
                          title
                        )}
                      </p>
                      <p className="truncate text-[11px] text-gray-500">
                        {[r.model, r.customer && r.name ? r.name : null, since(r.connectedSeconds) ? 'connected ' + since(r.connectedSeconds) : null].filter(Boolean).join(' · ') || 'Model not known'}
                      </p>
                    </div>
                    <div className="shrink-0 text-right">
                      <p className={'font-semibold tabular-nums ' + signalTone(r.signal)}>{r.signal != null ? r.signal + ' dBm' : '—'}</p>
                      {r.ip ? <PlainIpLink ip={r.ip} click="open" className="text-[11px]" /> : null}
                    </div>
                  </li>
                )
              })}
          </ul>
        </>
      )}
    </section>
  )
}
