'use client'

import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import { openAccessPoint, saveRadioPicture } from '@/app/actions/radios'
import { DeviceIcon } from '@/components/network/DeviceIcon'
import { Modal, portalTarget } from '@/components/settings/Modal'
import { RadioDetail } from '@/components/network/RadioDetail'
import type { ApView, ConnectedRadio } from '@/lib/network/radio-jobs'

/**
 * An access point with SNMP on, opened from the device list: its own figures
 * and every radio connected to it right now, read live when opened.
 *
 * PICTURES BY MODEL. The company adds one picture per model (click the empty
 * picture), and every radio of that model shows it, here and on later visits.
 */

type View = ApView & { canEdit?: boolean }

function since(s: number | null): string {
  if (s == null) return '—'
  const d = Math.floor(s / 86400)
  const h = Math.floor((s % 86400) / 3600)
  const m = Math.floor((s % 3600) / 60)
  return d ? d + 'd ' + h + 'h' : h ? h + 'h ' + m + 'm' : m + 'm'
}

function signalTone(dbm: number | null): string {
  if (dbm == null) return 'text-gray-500'
  if (dbm >= -65) return 'text-emerald-300'
  if (dbm >= -75) return 'text-amber-300'
  return 'text-red-300'
}

function rate(bps: number | null | undefined): string | null {
  if (bps == null) return null
  return bps >= 1e6 ? (bps / 1e6).toFixed(1) + ' Mbps' : Math.round(bps / 1e3) + ' kbps'
}

/** A picture file made small enough to keep: 320 px on its longest side, as WebP. */
export function shrink(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    const url = URL.createObjectURL(file)
    img.onload = () => {
      const scale = Math.min(1, 320 / Math.max(img.width, img.height))
      const c = document.createElement('canvas')
      c.width = Math.round(img.width * scale)
      c.height = Math.round(img.height * scale)
      const ctx = c.getContext('2d')
      if (!ctx) return reject(new Error('no canvas'))
      ctx.drawImage(img, 0, 0, c.width, c.height)
      URL.revokeObjectURL(url)
      resolve(c.toDataURL('image/webp', 0.85))
    }
    img.onerror = () => reject(new Error('Not a picture'))
    img.src = url
  })
}

export function Picture({
  model, src, kind, canEdit, size, onSaved, emptyText,
}: {
  /** Words instead of the outline drawing while there is no picture. */
  emptyText?: string
  model: string | null
  src: string | undefined
  kind: string
  canEdit: boolean
  size: string
  onSaved: (model: string, image: string) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const editable = canEdit && Boolean(model)

  const pick = async (file: File | undefined) => {
    if (!file || !model) return
    setBusy(true)
    setProblem(null)
    try {
      const image = await shrink(file)
      const res = await saveRadioPicture(model, image)
      if (res.ok) onSaved(model, image)
      else setProblem(res.error)
    } catch {
      setProblem('Could not read that picture.')
    }
    setBusy(false)
  }

  const body = src ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt={model ?? 'Radio'} className="h-full w-full object-contain" />
  ) : emptyText ? (
    <span className="px-2 text-[11px] text-gray-500">{emptyText}</span>
  ) : (
    <DeviceIcon kind={kind} className="h-2/3 w-2/3 text-gray-500" />
  )

  return (
    <span className="flex flex-col items-center">
      {editable ? (
        <button
          type="button"
          onClick={() => input.current?.click()}
          title={src ? 'Change the picture for ' + model : 'Add a picture for ' + model}
          className={size + ' flex items-center justify-center rounded-lg border border-dashed border-gray-700 bg-gray-950 hover:border-blue-500'}
        >
          {busy ? <span className="text-[10px] text-gray-400">Saving…</span> : body}
        </button>
      ) : (
        <span className={size + ' flex items-center justify-center rounded-lg bg-gray-950'}>{body}</span>
      )}
      {editable ? (
        <input
          ref={input}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="hidden"
          onChange={(e) => void pick(e.target.files?.[0])}
        />
      ) : null}
      {problem ? <span className="mt-1 text-[10px] text-red-300">{problem}</span> : null}
    </span>
  )
}

export function AccessPointPopup({ deviceId, name, onClose }: { deviceId: number; name: string; onClose: () => void }) {
  const [view, setView] = useState<View | null>(null)
  const [pictures, setPictures] = useState<Record<string, string>>({})

  const load = () => {
    setView(null)
    openAccessPoint(deviceId)
      .then((v) => {
        setView(v)
        if (v.ok) setPictures(v.pictures)
      })
      .catch(() => setView({ ok: false, error: 'Could not reach ISPMan. Reload the page and try again.' }))
  }
  useEffect(() => {
    openAccessPoint(deviceId)
      .then((v) => {
        setView(v)
        if (v.ok) setPictures(v.pictures)
      })
      .catch(() => setView({ ok: false, error: 'Could not reach ISPMan. Reload the page and try again.' }))
  }, [deviceId])

  const key = (m: string | null) => (m ? m.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 80) : '')
  const saved = (model: string, image: string) => setPictures((p) => ({ ...p, [key(model)]: image }))
  const canEdit = Boolean(view?.ok && view.canEdit)
  const [open, setOpen] = useState<ConnectedRadio | null>(null)

  return createPortal(
    <Modal title={name} onClose={onClose} wide>
      {!view ? <p className="text-sm text-gray-400">Asking the radio who is connected…</p> : null}
      {view && !view.ok ? <p className="text-sm text-red-300">{view.error}</p> : null}

      {view?.ok ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-start gap-4">
            <Picture
              model={view.ap.model}
              src={pictures[key(view.ap.model)]}
              kind="ap"
              canEdit={canEdit}
              size="h-24 w-24"
              onSaved={saved}
            />
            <div className="min-w-0 flex-1 space-y-1 text-xs text-gray-300">
              <p className="text-sm font-semibold text-white">{view.ap.model ?? 'Model not known'}</p>
              <p className="text-gray-400">
                {view.ap.ip}
                {view.ap.reading?.ssid ? ', network ' + view.ap.reading.ssid : ''}
                {view.ap.reading?.frequency ? ', ' + view.ap.reading.frequency + ' MHz' : ''}
              </p>
              {view.savedAt ? (
                <p className="rounded-md bg-red-950/40 px-2 py-1 text-red-200">
                  The access point did not answer. These are the radios connected when ISPMan last read it,{' '}
                  {new Date(view.savedAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}.
                </p>
              ) : null}
              <p>
                {view.radios.length} radio{view.radios.length === 1 ? '' : 's'} {view.savedAt ? 'were connected' : 'connected'}
                {view.ap.reading?.uptimeSeconds != null ? ', up ' + since(view.ap.reading.uptimeSeconds) : ''}
                {view.ap.reading?.load1 != null ? ', load ' + view.ap.reading.load1 : ''}
                {view.ap.reading?.inBps != null
                  ? ', ↓' + rate(view.ap.reading.inBps) + ' ↑' + rate(view.ap.reading.outBps)
                  : ''}
              </p>
              <p className="text-[11px] text-gray-500">
                Click a radio for its details.{canEdit && view.ap.model ? ' Click a picture to add or change the one for that model.' : ''}
              </p>
            </div>
            <button
              type="button"
              onClick={load}
              className="rounded-md bg-gray-800 px-2.5 py-1 text-[11px] font-medium text-gray-200 hover:bg-gray-700"
            >
              Refresh
            </button>
          </div>

          {view.radios.length === 0 ? (
            <p className="rounded-lg border border-gray-800 px-3 py-6 text-center text-sm text-gray-500">
              No radios are connected to this access point right now.
            </p>
          ) : (
            <ul className="divide-y divide-gray-800 rounded-lg border border-gray-800">
              {view.radios.map((r) => (
                <li
                  key={r.mac}
                  role="button"
                  tabIndex={0}
                  title="Show this radio's details"
                  onClick={(e) => {
                    // The picture and the customer link keep their own clicks.
                    if ((e.target as HTMLElement).closest('a, button, input')) return
                    setOpen(r)
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      setOpen(r)
                    }
                  }}
                  className="flex cursor-pointer flex-wrap items-center gap-3 px-3 py-2.5 hover:bg-gray-800/40 focus:bg-gray-800/40 focus:outline-none"
                >
                  <Picture
                    model={r.model}
                    src={pictures[key(r.model)]}
                    kind={r.kind ?? 'cpe'}
                    canEdit={canEdit}
                    size="h-14 w-14"
                    onSaved={saved}
                  />
                  <div className="min-w-0 flex-1 text-xs">
                    <p className="font-semibold text-white">{r.name ?? r.mac}</p>
                    <p className="text-gray-400">
                      {r.model ?? 'Model not known'}
                      {r.ip ? ', ' + r.ip : ''}
                    </p>
                    {r.customer ? (
                      <Link href={'/dashboard/customers/' + r.customer.id} className="text-blue-400 hover:underline">
                        {r.customer.name}
                      </Link>
                    ) : null}
                  </div>
                  <dl className="grid grid-cols-3 gap-x-4 gap-y-0.5 text-[11px] sm:grid-cols-5">
                    <div>
                      <dt className="text-gray-500">Signal</dt>
                      <dd className={signalTone(r.signal) + ' font-semibold'}>{r.signal != null ? r.signal + ' dBm' : '—'}</dd>
                    </div>
                    {r.ccq != null && r.ccq <= 100 ? (
                      <div>
                        <dt className="text-gray-500">CCQ</dt>
                        <dd className="text-gray-200">{r.ccq}%</dd>
                      </div>
                    ) : null}
                    <div>
                      <dt className="text-gray-500">Connected</dt>
                      <dd className="text-gray-200">{since(r.connectedSeconds)}</dd>
                    </div>
                    <div>
                      <dt className="text-gray-500">Distance</dt>
                      <dd className="text-gray-200">{r.distance != null ? (r.distance >= 1000 ? (r.distance / 1000).toFixed(1) + ' km' : r.distance + ' m') : '—'}</dd>
                    </div>
                    <div>
                      <dt className="text-gray-500">Link speed</dt>
                      <dd className="text-gray-200">
                        {r.txRate != null && r.rxRate != null
                          ? Math.round(r.txRate / 1e6) + ' / ' + Math.round(r.rxRate / 1e6) + ' Mbps'
                          : '—'}
                      </dd>
                    </div>
                  </dl>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
      {open ? (
        <RadioDetail radio={open} apName={name} picture={pictures[key(open.model)]} onClose={() => setOpen(null)} />
      ) : null}
    </Modal>,
    portalTarget()
  )
}
