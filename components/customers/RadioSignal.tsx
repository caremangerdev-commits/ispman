'use client'

import { useEffect, useState, useTransition } from 'react'
import { RefreshCw } from 'lucide-react'

import { loadCustomerSignal } from '@/app/actions/customer-signal'
import type { CustomerSignal } from '@/lib/network/radio-jobs'

/**
 * The customer's wireless signal, read when the card opens and on Refresh,
 * from the access point their radio is connected to.
 */

/** Good, fair or poor by the usual airMAX signal range. */
function tone(dbm: number): { text: string; word: string } {
  if (dbm >= -65) return { text: 'text-green-400', word: 'Good' }
  if (dbm >= -75) return { text: 'text-amber-300', word: 'Fair' }
  return { text: 'text-red-400', word: 'Poor' }
}

function duration(s: number): string {
  const d = Math.floor(s / 86400)
  const h = Math.floor((s % 86400) / 3600)
  const m = Math.floor((s % 3600) / 60)
  return d ? d + 'd ' + h + 'h' : h ? h + 'h ' + m + 'm' : m + 'm'
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] text-gray-500">{label}</dt>
      <dd className="break-words text-sm font-medium text-gray-100">{children}</dd>
    </div>
  )
}

export function RadioSignal({ customerId, currentIp }: { customerId: number; currentIp?: string | null }) {
  const [res, setRes] = useState<CustomerSignal | null>(null)
  const [at, setAt] = useState<number | null>(null)
  const [pending, start] = useTransition()

  const read = () =>
    start(async () => {
      const r = await loadCustomerSignal(customerId, currentIp ?? null)
      setRes(r)
      setAt(Date.now())
    })

  useEffect(() => {
    read()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerId])

  if (res && !res.ok && res.reason === 'no_radio') return null

  const lo = -95
  const hi = -40
  const pos = (v: number) => ((Math.max(lo, Math.min(hi, v)) - lo) / (hi - lo)) * 100

  return (
    <div className="mt-4">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[11px] text-gray-500">Wireless signal at the access point</p>
        <button
          type="button"
          onClick={read}
          disabled={pending}
          className="inline-flex items-center gap-1 rounded-md bg-gray-800 px-2.5 py-1 text-xs font-semibold text-gray-300 transition hover:bg-gray-700 disabled:opacity-60"
        >
          <RefreshCw className={'h-3.5 w-3.5 ' + (pending ? 'animate-spin' : '')} aria-hidden />
          {pending ? 'Reading…' : 'Refresh'}
        </button>
      </div>

      {!res ? (
        <p className="mt-1 text-sm text-gray-500">Reading the access points…</p>
      ) : !res.ok ? (
        <p className="mt-1 text-sm text-gray-500">
          {res.reason === 'no_snmp'
            ? 'No access point has SNMP on yet. Turn it on under Network → Radios & SNMP to see signal here.'
            : res.reason === 'not_found'
              ? 'Their radio is not connected to any access point ISPMan can read (' + (res.checked ?? 0) +
                ' checked). It may be off, or on an access point without SNMP.'
              : 'Could not read the access points: ' + (res.error ?? 'no answer') + '.'}
        </p>
      ) : (
        <>
          {res.station.signal != null ? (
            <>
              <p className={'mt-1 text-3xl font-semibold tabular-nums ' + tone(res.station.signal).text}>
                {res.station.signal} <span className="text-base font-medium">dBm</span>
                <span className="ml-2 align-middle text-xs font-semibold">{tone(res.station.signal).word}</span>
              </p>
              <div className="relative mt-2 h-2 w-full max-w-sm overflow-hidden rounded-full bg-gray-800">
                <span className="absolute inset-y-0 left-0 bg-red-500/50" style={{ width: pos(-75) + '%' }} />
                <span className="absolute inset-y-0 bg-amber-400/50" style={{ left: pos(-75) + '%', width: pos(-65) - pos(-75) + '%' }} />
                <span className="absolute inset-y-0 right-0 bg-green-500/50" style={{ left: pos(-65) + '%' }} />
              </div>
              <div className="relative h-3 w-full max-w-sm">
                <span
                  aria-hidden
                  className="absolute -top-0.5 h-0 w-0 -translate-x-1/2 border-x-[5px] border-b-[6px] border-x-transparent border-b-gray-200"
                  style={{ left: pos(res.station.signal) + '%' }}
                />
              </div>
              <p className="text-[10px] text-gray-500">Better than -65 dBm is good; below -75 dBm the link struggles.</p>
            </>
          ) : null}
          <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-2 rounded-lg bg-gray-950/60 px-3 py-2.5 sm:grid-cols-3">
            <Fact label="Access point">{res.ap.name}</Fact>
            {res.savedAt ? (
              <Fact label="Read">
                {new Date(res.savedAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
              </Fact>
            ) : null}
            {res.station.noise != null ? <Fact label="Noise">{res.station.noise} dBm</Fact> : null}
            {res.station.signal != null && res.station.noise != null ? (
              <Fact label="Signal above noise">{res.station.signal - res.station.noise} dB</Fact>
            ) : null}
            {res.station.ccq != null && res.station.ccq <= 100 ? <Fact label="Link quality (CCQ)">{res.station.ccq}%</Fact> : null}
            {res.station.txRate != null && res.station.rxRate != null ? (
              <Fact label="Link rate">{Math.round(res.station.txRate / 1e6)} / {Math.round(res.station.rxRate / 1e6)} Mbps</Fact>
            ) : null}
            {res.station.distance != null ? (
              <Fact label="Distance">
                {res.station.distance >= 1000 ? (res.station.distance / 1000).toFixed(1) + ' km' : res.station.distance + ' m'}
              </Fact>
            ) : null}
            {res.station.connectedSeconds != null ? (
              <Fact label="Connected for">{duration(res.station.connectedSeconds)}</Fact>
            ) : null}
          </dl>
          {at ? (
            <p className="mt-1 text-[10px] text-gray-500">
              {res.savedAt
                ? 'Saved when ISPMan last signed in to the access point; it has no SNMP for a live reading.'
                : 'Read just now from the access point.'}
            </p>
          ) : null}
        </>
      )}
    </div>
  )
}
