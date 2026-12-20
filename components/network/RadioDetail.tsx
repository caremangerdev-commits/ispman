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

type Level = 'good' | 'fair' | 'poor' | null

const TONE: Record<string, string> = {
  good: 'text-emerald-400',
  fair: 'text-amber-400',
  poor: 'text-red-400',
  none: 'text-gray-500',
}
const WORD: Record<string, string> = { good: 'Good', fair: 'Fair', poor: 'Poor', none: 'Health unknown' }

function bySignal(dbm: number | null | undefined): Level {
  if (dbm == null) return null
  return dbm >= -65 ? 'good' : dbm >= -75 ? 'fair' : 'poor'
}
function byQuality(pct: number | null): Level {
  if (pct == null) return null
  return pct >= 90 ? 'good' : pct >= 75 ? 'fair' : 'poor'
}
function bySnr(db: number | null): Level {
  if (db == null) return null
  return db >= 25 ? 'good' : db >= 15 ? 'fair' : 'poor'
}
function byChains(diff: number | null): Level {
  if (diff == null) return null
  return diff <= 3 ? 'good' : diff <= 5 ? 'fair' : 'poor'
}
/** The worst reading decides; readings not reported do not count against it. */
function worst(levels: Level[]): Level {
  const got = levels.filter(Boolean) as Exclude<Level, null>[]
  if (!got.length) return null
  return got.includes('poor') ? 'poor' : got.includes('fair') ? 'fair' : 'good'
}

/** Kept for the list: the signal's colour on its own. */
export function signalHealth(dbm: number | null | undefined): { label: string; tone: string } {
  const l = bySignal(dbm)
  return { label: WORD[l ?? 'none'], tone: TONE[l ?? 'none'] }
}

const mbps = (bps: number | null | undefined) => (bps == null ? null : Math.round(bps / 1e6) + ' Mbps')

function Tile({ label, value, level }: { label: string; value: string | null; level?: Level }) {
  return (
    <div className="rounded-lg border border-gray-800 bg-gray-950/50 px-3 py-2.5">
      <p className="text-[11px] text-gray-400">{label}</p>
      <p className={'mt-0.5 text-lg font-semibold ' + (value ? TONE[level ?? ''] ?? 'text-gray-100' : 'text-gray-600')}>
        {value ?? '—'}
      </p>
    </div>
  )
}

function Field({ label, value, mono, copy }: { label: string; value: string | null | undefined; mono?: boolean; copy?: boolean }) {
  const [done, setDone] = useState(false)
  return (
    <div className="flex items-baseline justify-between gap-3 py-2">
      <dt className="text-xs text-gray-400">{label}</dt>
      <dd className={'flex items-center gap-1.5 text-right text-sm ' + (value ? 'text-gray-100' : 'text-gray-600') + (mono ? ' font-mono' : '')}>
        {value || '—'}
        {copy && value ? (
          <button
            type="button"
            aria-label={'Copy ' + label}
            title={'Copy ' + label}
            className="rounded p-1 text-gray-500 hover:bg-gray-800 hover:text-gray-200"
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

function Section({ title, children, open = true }: { title: string; children: React.ReactNode; open?: boolean }) {
  return (
    <details open={open} className="group rounded-lg border border-gray-800 bg-gray-950/40 px-4">
      <summary className="flex cursor-pointer list-none items-center justify-between py-2.5 text-xs font-semibold text-gray-200">
        {title}
        <span className="text-gray-500 transition group-open:rotate-180">⌄</span>
      </summary>
      <dl className="divide-y divide-gray-800/70 pb-1">{children}</dl>
    </details>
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

  const quality = radio.ccq != null && radio.ccq <= 100 ? radio.ccq : null
  const snr = radio.signal != null && radio.noise != null ? radio.signal - radio.noise : null
  const chains = radio.chains?.length ? radio.chains : null
  const chainDiff = chains && chains.length > 1 ? Math.max(...chains) - Math.min(...chains) : null
  const overall = worst([bySignal(radio.signal), bySignal(radio.remoteSignal), byQuality(quality), bySnr(snr), byChains(chainDiff)])
  const distance = radio.distance != null ? (radio.distance >= 1000 ? (radio.distance / 1000).toFixed(1) + ' km' : radio.distance + ' m') : null
  const role = radio.netRole ? radio.netRole.charAt(0).toUpperCase() + radio.netRole.slice(1) : null
  const lan = radio.lan === 'unplugged' ? 'Unplugged' : radio.lan ? radio.lan.replace(' full', ' · Full duplex').replace(' half', ' · Half duplex') : null

  // Only what is actually wrong. A reading not reported raises nothing.
  const warnings: string[] = []
  if (bySignal(radio.signal) === 'poor' || bySignal(radio.remoteSignal) === 'poor') warnings.push('Weak wireless signal')
  if ((radio.signal ?? -99) > -40 || (radio.remoteSignal ?? -99) > -40) warnings.push('Signal too strong. Check transmit power')
  if (byQuality(quality) === 'poor') warnings.push('Poor connection quality')
  if (byChains(chainDiff) === 'poor') warnings.push('Antenna chains unbalanced')
  if (bySnr(snr) === 'poor') warnings.push('Possible wireless interference')
  if (radio.signal != null && radio.remoteSignal != null && Math.abs(radio.signal - radio.remoteSignal) > 6) warnings.push('Unbalanced wireless link')
  if (radio.lan === 'unplugged') warnings.push('Ethernet cable disconnected')
  else if (radio.lan?.startsWith('10 ')) warnings.push('Low Ethernet link speed')
  if ((radio.cpu ?? 0) >= 85) warnings.push('High device CPU usage')

  return (
    <div
      className="fixed inset-0 z-[60] flex items-stretch justify-center bg-black/60 sm:items-center sm:p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Connected radio details"
        className="flex h-full w-full flex-col border-gray-800 bg-gray-900 shadow-2xl sm:h-auto sm:max-h-[90vh] sm:max-w-[820px] sm:rounded-2xl sm:border"
      >
        <header className="flex items-start gap-4 border-b border-gray-800 px-5 py-4">
          <span className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-gray-950">
            {picture ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={picture} alt={radio.model ?? 'Radio'} className="h-full w-full object-contain" />
            ) : (
              <span className="px-1 text-center text-[10px] text-gray-600">{radio.model ?? 'Unknown device'}</span>
            )}
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-[11px] text-gray-500">Connected radio details</p>
            <h2 className="truncate text-lg font-semibold text-white">{radio.name ?? radio.mac}</h2>
            <p className="text-sm text-gray-400">
              {[radio.model ?? 'Unknown device', radio.firmware].filter(Boolean).join(' · ')}
            </p>
            <p className="mt-1.5 flex flex-wrap gap-1.5 text-[11px]">
              <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 font-medium text-emerald-300">● Connected</span>
              {!radio.deviceId ? <span className="rounded-full bg-gray-800 px-2 py-0.5 text-gray-400">Not in device list</span> : null}
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded p-1.5 text-gray-500 hover:bg-gray-800 hover:text-gray-300">
            <X className="h-4 w-4" aria-hidden />
          </button>
        </header>

        <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-gray-800 bg-gray-950/40 px-4 py-3">
            {radio.customer ? (
              <>
                <span className="text-sm text-gray-200">{radio.customer.name}</span>
                <Link
                  href={'/dashboard/customers/' + radio.customer.id}
                  className="min-h-9 rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-500"
                >
                  Open customer
                </Link>
              </>
            ) : (
              <span className="text-sm text-gray-400">No customer linked</span>
            )}
          </div>

          {warnings.length ? (
            <ul className="space-y-1 rounded-lg border border-red-900/50 bg-red-950/30 px-4 py-2.5 text-sm text-red-200">
              {warnings.map((w) => <li key={w}>⚠ {w}</li>)}
            </ul>
          ) : null}

          <section className="rounded-lg border border-gray-800 bg-gray-950/40 px-4 py-3">
            <div className="mb-3 flex items-baseline justify-between">
              <h3 className="text-xs font-semibold text-gray-200">Connection health</h3>
              <span className={'text-sm font-semibold ' + TONE[overall ?? 'none']}>{WORD[overall ?? 'none']}</span>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Tile label="Signal at AP" value={radio.signal != null ? radio.signal + ' dBm' : null} level={bySignal(radio.signal)} />
              <Tile label="Signal at radio" value={radio.remoteSignal != null ? radio.remoteSignal + ' dBm' : null} level={bySignal(radio.remoteSignal)} />
              <Tile label="CCQ" value={quality != null ? quality + '%' : null} level={byQuality(quality)} />
              <Tile label="Noise floor" value={radio.noise != null ? radio.noise + ' dBm' : null} />
            </div>
            <dl className="mt-2 divide-y divide-gray-800/70">
              <Field label="Antenna chains — at AP" value={chains ? chains.map((c, i) => 'Chain ' + i + ': ' + c + ' dBm').join(' · ') : null} />
              <Field label="Chain difference" value={chainDiff != null ? chainDiff + ' dB' : null} />
              <Field label="Signal-to-noise" value={snr != null ? snr + ' dB' : null} />
              <Field label="Download link rate" value={mbps(radio.txRate)} />
              <Field label="Upload link rate" value={mbps(radio.rxRate)} />
            </dl>
            <p className="pt-2 text-[11px] text-gray-500">Signal is good at −65 dBm or stronger, fair to −75, poor below that.</p>
          </section>

          <Section title="Connection details">
            <Field label="Distance" value={distance} />
            <Field label="Connected for" value={since(radio.connectedSeconds)} />
            <Field label="TX power" value={radio.txPower != null ? radio.txPower + ' dBm' : null} />
          </Section>

          <Section title="Device information">
            <Field label="IP address" value={radio.ip} mono copy />
            <Field label="MAC address" value={radio.mac} mono copy />
            <Field label="Device uptime" value={since(radio.radioUptime)} />
            <Field label="Network mode" value={role} />
            <Field label="CPU load" value={radio.cpu != null ? radio.cpu + '%' : null} />
            <Field label="Ethernet port" value={lan} />
          </Section>
        </div>

        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-gray-800 px-5 py-3">
          <span className="text-[11px] text-gray-500">Read from AP {apName}</span>
          <button type="button" onClick={onClose} className="min-h-9 rounded-lg bg-gray-800 px-3 py-2 text-sm font-semibold text-gray-200 hover:bg-gray-700">
            Close
          </button>
        </footer>
      </div>
    </div>
  )
}
