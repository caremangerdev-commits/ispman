'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { Check, Copy, X } from 'lucide-react'

import type { ConnectedRadio } from '@/lib/network/radio-jobs'

/**
 * One radio connected to an access point, as the access point reports it.
 * Works for any radio on the list, whether or not it is on the company's
 * device list or linked to a customer: everything here comes from the access
 * point, so the radio itself is never signed in to.
 */

function since(s: number | null | undefined): string | null {
  if (s == null) return null
  const d = Math.floor(s / 86400)
  const h = Math.floor((s % 86400) / 3600)
  const m = Math.floor((s % 3600) / 60)
  return d ? d + 'd ' + h + 'h' : h ? h + 'h ' + m + 'm' : m + 'm'
}

export function signalHealth(dbm: number | null | undefined): { label: string; tone: string; bar: string } {
  if (dbm == null) return { label: 'Not known', tone: 'text-gray-400', bar: 'bg-gray-700' }
  if (dbm >= -65) return { label: 'Good', tone: 'text-emerald-300', bar: 'bg-emerald-400' }
  if (dbm >= -75) return { label: 'Fair', tone: 'text-amber-300', bar: 'bg-amber-400' }
  return { label: 'Poor', tone: 'text-red-300', bar: 'bg-red-400' }
}

const mbps = (bps: number | null | undefined) => (bps == null ? null : Math.round(bps / 1e6) + ' Mbps')

function Field({ label, value, mono, copy }: { label: string; value: string | null | undefined; mono?: boolean; copy?: boolean }) {
  const [done, setDone] = useState(false)
  return (
    <div className="flex items-baseline justify-between gap-3 py-1.5">
      <dt className="text-xs text-gray-400">{label}</dt>
      <dd className={'flex items-center gap-1.5 text-right text-sm ' + (value ? 'text-gray-100' : 'text-gray-600') + (mono ? ' font-mono' : '')}>
        {value || 'Not reported'}
        {copy && value ? (
          <button
            type="button"
            aria-label={'Copy ' + label}
            title={'Copy ' + label}
            className="rounded p-0.5 text-gray-500 hover:bg-gray-800 hover:text-gray-200"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(value)
                setDone(true)
                setTimeout(() => setDone(false), 1500)
              } catch {
                /* clipboard not allowed: the value is on screen to select */
              }
            }}
          >
            {done ? <Check className="h-3.5 w-3.5 text-emerald-400" aria-hidden /> : <Copy className="h-3.5 w-3.5" aria-hidden />}
          </button>
        ) : null}
      </dd>
    </div>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-lg border border-gray-800 bg-gray-950/40 px-4 py-2">
      <h3 className="pt-1.5 text-xs font-semibold text-gray-300">{title}</h3>
      <dl className="divide-y divide-gray-800/70">{children}</dl>
    </section>
  )
}

export function RadioDetail({
  radio, apName, picture, onClose,
}: {
  radio: ConnectedRadio
  apName: string
  picture?: string
  onClose: () => void
}) {
  // Escape closes this, not the access point behind it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  const health = signalHealth(radio.signal)
  const snr = radio.signal != null && radio.noise != null ? radio.signal - radio.noise : null
  // -95 dBm reads as an empty bar, -45 as a full one.
  const fill = radio.signal == null ? 0 : Math.max(4, Math.min(100, ((radio.signal + 95) / 50) * 100))
  const ccq = radio.ccq != null && radio.ccq <= 100 ? radio.ccq + '%' : null
  const distance = radio.distance != null ? (radio.distance >= 1000 ? (radio.distance / 1000).toFixed(1) + ' km' : radio.distance + ' m') : null
  const role = radio.netRole ? radio.netRole.charAt(0).toUpperCase() + radio.netRole.slice(1) : null

  return (
    <div
      className="fixed inset-0 z-[60] flex items-end justify-center bg-black/60 sm:items-center sm:p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={radio.name ?? radio.mac}
        className="flex max-h-[92vh] w-full max-w-xl flex-col rounded-t-2xl border border-gray-800 bg-gray-900 shadow-2xl sm:rounded-2xl"
      >
        <header className="flex items-start gap-4 border-b border-gray-800 px-5 py-4">
          <span className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-gray-950">
            {picture ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={picture} alt={radio.model ?? 'Radio'} className="h-full w-full object-contain" />
            ) : (
              <span className="px-1 text-center text-[10px] text-gray-600">{radio.model ?? 'Radio'}</span>
            )}
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-base font-semibold text-white">{radio.name ?? radio.mac}</h2>
            <p className="text-sm text-gray-400">
              {[radio.model, radio.firmware].filter(Boolean).join(' · ') || 'Model not reported'}
            </p>
            <p className="mt-1.5 flex flex-wrap gap-1.5 text-[11px]">
              {radio.customer ? (
                <Link
                  href={'/dashboard/customers/' + radio.customer.id}
                  className="rounded-full bg-blue-500/15 px-2 py-0.5 font-medium text-blue-300 hover:bg-blue-500/25"
                >
                  {radio.customer.name}
                </Link>
              ) : (
                <span className="rounded-full bg-gray-800 px-2 py-0.5 text-gray-400">Not linked to a customer</span>
              )}
              <span className="rounded-full bg-gray-800 px-2 py-0.5 text-gray-400">
                {radio.deviceId ? 'On your device list' : 'Not on your device list'}
              </span>
              <span className="rounded-full bg-gray-800 px-2 py-0.5 text-gray-400">On {apName}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded p-1 text-gray-500 hover:bg-gray-800 hover:text-gray-300"
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        </header>

        <div className="space-y-3 overflow-y-auto px-5 py-4">
          <div className="rounded-lg border border-gray-800 bg-gray-950/40 px-4 py-3">
            <div className="flex items-baseline justify-between">
              <span className="text-xs text-gray-400">Signal at the access point</span>
              <span className={'text-xs font-semibold ' + health.tone}>{health.label}</span>
            </div>
            <p className={'mt-1 text-3xl font-semibold ' + health.tone}>
              {radio.signal != null ? radio.signal + ' dBm' : '—'}
            </p>
            <div className="mt-2 h-1.5 w-full rounded-full bg-gray-800">
              <div className={'h-1.5 rounded-full ' + health.bar} style={{ width: fill + '%' }} />
            </div>
            <p className="mt-2 text-[11px] text-gray-500">Good is −65 dBm or stronger, fair to −75, poor below that.</p>
          </div>

          <Section title="Signal">
            <Field label="Heard by this radio" value={radio.remoteSignal != null ? radio.remoteSignal + ' dBm' : null} />
            <Field label="Each antenna" value={radio.chains?.length ? radio.chains.map((c) => c + ' dBm').join(' / ') : null} />
            <Field label="Noise" value={radio.noise != null ? radio.noise + ' dBm' : null} />
            <Field label="Signal above noise" value={snr != null ? snr + ' dB' : null} />
            <Field label="Link quality" value={ccq} />
          </Section>

          <Section title="Link">
            <Field label="Speed to the radio" value={mbps(radio.txRate)} />
            <Field label="Speed from the radio" value={mbps(radio.rxRate)} />
            <Field label="Distance" value={distance} />
            <Field label="Connected for" value={since(radio.connectedSeconds)} />
          </Section>

          <Section title="Device">
            <Field label="MAC address" value={radio.mac} mono copy />
            <Field label="IP address" value={radio.ip} mono copy />
            <Field label="Works as" value={role} />
            <Field label="Cable port" value={radio.lan ? (radio.lan === 'unplugged' ? 'Unplugged' : radio.lan) : null} />
            <Field label="Transmit power" value={radio.txPower != null ? radio.txPower + ' dBm' : null} />
            <Field label="Processor load" value={radio.cpu != null ? radio.cpu + '%' : null} />
            <Field label="Running for" value={since(radio.radioUptime)} />
          </Section>
        </div>

        <footer className="flex flex-wrap gap-2 border-t border-gray-800 px-5 py-3">
          {radio.customer ? (
            <Link
              href={'/dashboard/customers/' + radio.customer.id}
              className="rounded-lg bg-blue-600 px-3 py-2 text-sm font-semibold text-white hover:bg-blue-500"
            >
              Open customer
            </Link>
          ) : null}
          <button type="button" onClick={onClose} className="rounded-lg bg-gray-800 px-3 py-2 text-sm font-semibold text-gray-200 hover:bg-gray-700">
            Close
          </button>
        </footer>
      </div>
    </div>
  )
}
