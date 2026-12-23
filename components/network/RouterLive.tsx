'use client'

import { useEffect, useRef, useState, type ReactNode } from 'react'

import { modelPicture } from '@/app/actions/radios'
import { Picture } from '@/components/network/AccessPointPopup'
import { rate, useReportLive } from '@/components/network/NetworkLive'
import { RouterFrontPanel } from '@/components/network/RouterFrontPanel'
import type { RouterPort } from '@/lib/routeros/api'

/**
 * A router's front panel, its traffic right now and its health, drawn while
 * the page is open.
 *
 * THE GRAPH IS BUILT HERE, NOT LOADED. Each reading is one point; the line is
 * however many readings this tab has taken, up to about six minutes. Nothing
 * is stored on the server, so opening the page starts an empty graph that
 * fills in — the same way the traffic graph in Winbox does.
 *
 * ONE REQUEST AT A TIME. The next reading is scheduled only after the last one
 * came back, so a slow router is asked less often rather than having requests
 * pile up behind each other. A hidden tab asks nothing at all.
 *
 * `children` is the card's own figures (data used, customers), placed between
 * the health tiles and the footer so the card reads top to bottom.
 */

type Reading = {
  ok: true
  at: number
  cpu: number | null
  memory: number | null
  uptime: string | null
  version: string | null
  board: string | null
  voltage: number | null
  temperature: number | null
  uplinks: string[]
  power: { name: string; state: string }[]
  downBps: number | null
  upBps: number | null
  ports?: RouterPort[]
}

type Failure = { ok: false; error: string }

const EVERY_MS = 5000
const KEEP = 72

const label = 'text-[11px] font-medium text-[#64748B]'

/** "3h 13m" from RouterOS's "3h13m42s"; "8w 2d" from "8w2d5h2m8s". Two largest units. */
function shortUptime(raw: string | null): string {
  if (!raw) return '—'
  const parts = raw.match(/\d+[wdhms]/g)
  return parts ? parts.slice(0, 2).join(' ') : raw
}

function Meter({ name, value, unit, warnAt, dangerAt, bar }: {
  name: string
  value: number | null
  unit: string
  warnAt: number
  dangerAt: number
  bar: boolean
}) {
  const tone =
    value === null ? 'bg-[#CBD5E1]' : value >= dangerAt ? 'bg-[#DC2626]' : value >= warnAt ? 'bg-[#F59E0B]' : 'bg-[#16A34A]'
  const text =
    value === null ? 'text-[#94A3B8]' : value >= dangerAt ? 'text-[#DC2626]' : value >= warnAt ? 'text-[#B45309]' : 'text-[#0F172A]'
  return (
    <div className="rounded-lg bg-[#F8FAFC] px-3 py-2.5">
      <dt className={label}>{name}</dt>
      <dd className={'mt-0.5 text-lg font-semibold tabular-nums ' + text}>{value === null ? '—' : value + unit}</dd>
      {bar ? (
        <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-[#E2E8F0]" aria-hidden="true">
          <div className={'h-full rounded-full ' + tone} style={{ width: Math.min(100, Math.max(2, value ?? 0)) + '%' }} />
        </div>
      ) : null}
    </div>
  )
}

function Plain({ name, value, sub, warn }: { name: string; value: string; sub?: string; warn?: boolean }) {
  return (
    <div className="rounded-lg bg-[#F8FAFC] px-3 py-2.5">
      <dt className={label}>{name}</dt>
      <dd className={'mt-0.5 truncate text-lg font-semibold tabular-nums ' + (warn ? 'text-[#B45309]' : 'text-[#0F172A]')}>
        {value}
      </dd>
      {sub ? <dd className="text-[11px] text-[#64748B]">{sub}</dd> : null}
    </div>
  )
}

/** One line's points and the shaded area under it, scaled to the tallest reading on show. */
function path(values: number[], max: number, width: number, height: number): { line: string; area: string } {
  if (values.length === 0) return { line: '', area: '' }
  // Always drawn across the full KEEP slots, so the line grows from the right
  // edge instead of stretching two readings across the whole width.
  const step = width / (KEEP - 1)
  const offset = KEEP - values.length
  const pts = values.map((v, i) => [(offset + i) * step, height - (v / max) * (height - 4) - 2] as const)
  const line = pts.map(([x, y]) => x.toFixed(1) + ',' + y.toFixed(1)).join(' ')
  const area =
    'M' + pts[0][0].toFixed(1) + ',' + height + ' L' + line.replace(/ /g, ' L') + ' L' + pts[pts.length - 1][0].toFixed(1) + ',' + height + ' Z'
  return { line, area }
}

export function RouterLive({ tunnelId, children }: { tunnelId: number; children?: ReactNode }) {
  const [samples, setSamples] = useState<Reading[]>([])
  const [problem, setProblem] = useState<string | null>(null)
  const [now, setNow] = useState(0)
  const uplinks = useRef<string[]>([])
  const report = useReportLive()

  useEffect(() => {
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined

    const read = async () => {
      if (stopped) return
      if (document.hidden) {
        timer = setTimeout(read, EVERY_MS)
        return
      }
      try {
        const query = uplinks.current.length
          ? '?uplinks=' + encodeURIComponent(uplinks.current.join(','))
          : ''
        const res = await fetch('/api/network/routers/' + tunnelId + '/live' + query, {
          cache: 'no-store',
        })
        const body = (await res.json()) as Reading | Failure
        if (stopped) return
        if (body.ok) {
          uplinks.current = body.uplinks
          setProblem(null)
          setSamples((prev) => [...prev, body].slice(-KEEP))
          report(tunnelId, { board: body.board, version: body.version, downBps: body.downBps, upBps: body.upBps, at: Date.now() })
        } else {
          setProblem(body.error)
        }
      } catch {
        if (!stopped) setProblem('Could not reach ISPMan.')
      }
      if (!stopped) timer = setTimeout(read, EVERY_MS)
    }

    read()
    return () => {
      stopped = true
      if (timer) clearTimeout(timer)
    }
  }, [tunnelId, report])

  // A clock for "updated 4s ago", ticking once a second.
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])

  const last = samples[samples.length - 1]
  const board = last?.board ?? null
  const [photo, setPhoto] = useState<{ board: string; image: string | null; canEdit: boolean } | null>(null)
  const [readAt, setReadAt] = useState<number>(0)
  useEffect(() => {
    if (last) {
      const t = setTimeout(() => setReadAt(Date.now()), 0)
      return () => clearTimeout(t)
    }
  }, [last])
  useEffect(() => {
    if (!board) return
    let gone = false
    modelPicture(board)
      .then((r) => { if (!gone) setPhoto({ board, ...r }) })
      .catch(() => {})
    return () => { gone = true }
  }, [board])

  const down = samples.map((s) => s.downBps ?? 0)
  const up = samples.map((s) => s.upBps ?? 0)
  const max = Math.max(...down, ...up, 1)
  const W = 600
  const H = 90

  if (!last) {
    return (
      <>
        <div className="mt-4 flex h-24 items-center justify-center rounded-lg bg-[#F8FAFC] text-[12px] text-[#64748B]">
          {problem ?? 'Reading the router…'}
        </div>
        {children}
      </>
    )
  }

  const d = path(down, max, W, H)
  const u = path(up, max, W, H)
  const agoS = readAt && now ? Math.max(0, Math.round((now - readAt) / 1000)) : 0
  const stale = agoS > 30

  return (
    <>
      {last.ports?.length ? (
        <div className="mt-4 space-y-2">
          <RouterFrontPanel board={last.board} ports={last.ports} uplinks={last.uplinks} />
          {photo?.image ? (
            <Picture
              model={photo.board}
              src={photo.image ?? undefined}
              kind="router"
              canEdit={photo.canEdit}
              size="h-36 w-full"
              emptyText={'Add your own photo of the ' + photo.board}
              onSaved={(_m, image) => setPhoto({ ...photo, image })}
            />
          ) : null}
        </div>
      ) : null}

      <div className="mt-5">
        <div className="flex flex-wrap items-end gap-x-8 gap-y-2">
          <div>
            <p className={label}>Download</p>
            <p className="text-2xl font-semibold tabular-nums text-[#2563EB]">↓ {rate(last.downBps)}</p>
          </div>
          <div>
            <p className={label}>Upload</p>
            <p className="text-2xl font-semibold tabular-nums text-[#16A34A]">↑ {rate(last.upBps)}</p>
          </div>
          {last.uplinks.length ? (
            <p className="ml-auto text-[11px] text-[#64748B]">Internet port: {last.uplinks.join(' + ')}</p>
          ) : null}
        </div>
        {last.uplinks.length ? (
          <div className="mt-2">
            <div className="relative">
              <svg
                viewBox={'0 0 ' + W + ' ' + H}
                preserveAspectRatio="none"
                className="h-24 w-full rounded-lg border border-[#E2E8F0] bg-white"
                role="img"
                aria-label={'Traffic over the last few minutes. Now ' + rate(last.downBps) + ' down, ' + rate(last.upBps) + ' up.'}
              >
                {[0.25, 0.5, 0.75].map((f) => (
                  <line key={f} x1="0" x2={W} y1={H * f} y2={H * f} stroke="#F1F5F9" strokeWidth="1" vectorEffect="non-scaling-stroke" />
                ))}
                <path d={d.area} fill="#2563EB" fillOpacity="0.10" />
                <path d={u.area} fill="#16A34A" fillOpacity="0.10" />
                <polyline points={d.line} fill="none" stroke="#2563EB" strokeWidth="1.75" vectorEffect="non-scaling-stroke" />
                <polyline points={u.line} fill="none" stroke="#16A34A" strokeWidth="1.75" vectorEffect="non-scaling-stroke" />
              </svg>
              <span className="pointer-events-none absolute left-2 top-1 text-[10px] tabular-nums text-[#64748B]">{rate(max)}</span>
            </div>
            <div className="mt-1 flex justify-between text-[10px] text-[#94A3B8]">
              <span>{samples.length > 1 ? Math.round(((samples.length - 1) * EVERY_MS) / 60000 * 10) / 10 + ' min ago' : 'just started'}</span>
              <span>Peak on screen {rate(max)}</span>
              <span>now</span>
            </div>
          </div>
        ) : (
          <p className="mt-1.5 text-[11px] text-[#64748B]">
            Could not tell which port this router reaches the internet through.
          </p>
        )}
      </div>

      <dl className="mt-5 grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-5">
        <Meter name="CPU" value={last.cpu} unit="%" warnAt={70} dangerAt={85} bar />
        <Meter name="Memory" value={last.memory} unit="%" warnAt={80} dangerAt={90} bar />
        <Meter name="Temperature" value={last.temperature} unit="°C" warnAt={60} dangerAt={70} bar={false} />
        {/* A board with two power supplies reports their state, not a voltage.
            Show whichever this router actually has. */}
        {last.voltage === null && last.power.length ? (
          // Many ISPs plug in only one of the two supplies (owner, 23 Dec 2026:
          // "those come with two, and I just use one"). The router cannot tell
          // an unplugged supply from a dead one, so one working supply is shown
          // plainly as "1 of 2 in use", not as a fault. Only no working supply
          // reported at all is a warning.
          <Plain
            name="Power"
            value={
              last.power.every((p) => p.state === 'ok')
                ? 'All OK'
                : last.power.some((p) => p.state === 'ok')
                  ? last.power.filter((p) => p.state === 'ok').length + ' of ' + last.power.length + ' in use'
                  : 'Check power'
            }
            sub={last.power.map((p) => p.name + (p.state === 'ok' ? ' on' : ' off')).join(' · ')}
            warn={!last.power.some((p) => p.state === 'ok')}
          />
        ) : (
          <Plain name="Voltage" value={last.voltage === null ? '—' : last.voltage + ' V'} />
        )}
        <Plain name="Uptime" value={shortUptime(last.uptime)} sub="since restart" />
      </dl>

      {children}

      <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-[#E2E8F0] pt-3 text-[11px] text-[#64748B]">
        <span className="flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className={'h-1.5 w-1.5 rounded-full ' + (problem || stale ? 'bg-[#F59E0B]' : 'bg-[#16A34A]')}
          />
          {problem ? 'Last reading failed: ' + problem : 'Updated ' + (agoS <= 1 ? 'just now' : agoS + 's ago')}
        </span>
        <span>{last.version ? 'RouterOS ' + last.version : ''}</span>
      </div>
    </>
  )
}
