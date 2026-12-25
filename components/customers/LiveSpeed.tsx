'use client'

import { useEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Gauge, Pause, Play } from 'lucide-react'

import { customerLiveSpeed, type SpeedSample } from '@/app/actions/live-speed'

/**
 * The customer's download and upload right now, from their queue on the router.
 *
 * Reads while the Network tab is open, for two minutes at a time, then waits
 * for "Keep watching" — a page left open all day should not keep logging in to
 * the router.
 */

const WINDOW = 60
const ROUNDS = 12

function mbps(bits: number): string {
  const m = bits / 1_000_000
  if (m >= 100) return m.toFixed(0)
  if (m >= 10) return m.toFixed(1)
  if (m >= 0.01) return m.toFixed(2)
  return '0'
}

function Line({ samples, limit, field, cls }: { samples: SpeedSample[]; limit: number; field: 'down' | 'up'; cls: string }) {
  const W = 300
  const H = 60
  if (samples.length < 2) return null
  const x = (i: number) => (i / (WINDOW - 1)) * W
  const offset = WINDOW - samples.length
  const y = (v: number) => H - Math.min(1, v / limit) * H
  const d = samples.map((s, i) => (i ? 'L' : 'M') + x(i + offset).toFixed(1) + ' ' + y(s[field]).toFixed(1)).join(' ')
  return <path d={d} className={'fill-none ' + cls} strokeWidth="1.75" vectorEffect="non-scaling-stroke" />
}

export function LiveSpeed({ customerId, planDown, planUp }: { customerId: number; planDown?: number | null; planUp?: number | null }) {
  const [samples, setSamples] = useState<SpeedSample[]>([])
  const [limits, setLimits] = useState<{ down: number | null; up: number | null }>({ down: null, up: null })
  const [state, setState] = useState<'loading' | 'live' | 'paused' | 'none' | 'error'>('loading')
  const [error, setError] = useState<string | null>(null)
  const [run, setRun] = useState(0)
  const box = useRef<HTMLElement>(null)

  useEffect(() => {
    let stop = false
    let rounds = 0
    async function loop() {
      while (!stop && rounds < ROUNDS) {
        // Only while it can be seen: a hidden tab or a closed panel reads nothing.
        const el = box.current
        if (document.hidden || !el || el.offsetParent === null) {
          await new Promise((r) => setTimeout(r, 1500))
          continue
        }
        rounds += 1
        const res = await customerLiveSpeed(customerId)
        if (stop) return
        if (!res.ok) {
          setState(res.reason === 'none' ? 'none' : 'error')
          setError(res.error ?? null)
          return
        }
        setLimits({ down: res.limitDown, up: res.limitUp })
        setSamples((prev) => [...prev, ...res.samples].slice(-WINDOW))
        setState('live')
      }
      if (!stop) setState('paused')
    }
    void loop()
    return () => {
      stop = true
    }
  }, [customerId, run])

  if (state === 'none') return null

  const last = samples[samples.length - 1]
  const scale = Math.max(limits.down ?? 0, limits.up ?? 0, ...samples.map((s) => Math.max(s.down, s.up)), 1_000_000)

  return (
    <section ref={box} className="rounded-xl border border-gray-800 bg-gray-900">
      <header className="flex items-center justify-between gap-3 border-b border-gray-800 px-4 py-2.5">
        <span className="flex items-center gap-2">
          <Gauge className="h-4 w-4 text-gray-500" aria-hidden />
          <h2 className="text-sm font-semibold text-white">Speed right now</h2>
          {state === 'live' ? (
            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-green-400">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-green-500" aria-hidden />
              Live
            </span>
          ) : null}
        </span>
        {state === 'paused' ? (
          <button
            type="button"
            onClick={() => {
              setState('loading')
              setRun((n) => n + 1)
            }}
            className="inline-flex items-center gap-1 rounded-md bg-gray-800 px-2 py-1 text-[11px] font-semibold text-gray-300 hover:bg-gray-700"
          >
            <Play className="h-3 w-3" aria-hidden />
            Keep watching
          </button>
        ) : state === 'live' ? (
          <Pause className="h-3.5 w-3.5 text-gray-600" aria-hidden />
        ) : null}
      </header>
      <div className="p-4">
        {state === 'error' ? (
          <p className="text-sm text-gray-500">Could not read the router: {error ?? 'no answer'}.</p>
        ) : !last ? (
          <p className="text-sm text-gray-500">Reading the router…</p>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <p className="flex items-center gap-1 text-xs text-gray-500">
                  <ArrowDown className="h-3.5 w-3.5 text-blue-500" aria-hidden /> Download
                </p>
                <p className="text-2xl font-semibold tabular-nums text-white">
                  {mbps(last.down)} <span className="text-sm font-medium text-gray-500">Mbps</span>
                </p>
                {limits.down ? <p className="text-[11px] text-gray-500">of {mbps(limits.down)} Mbps limit</p> : null}
              </div>
              <div>
                <p className="flex items-center gap-1 text-xs text-gray-500">
                  <ArrowUp className="h-3.5 w-3.5 text-emerald-500" aria-hidden /> Upload
                </p>
                <p className="text-2xl font-semibold tabular-nums text-white">
                  {mbps(last.up)} <span className="text-sm font-medium text-gray-500">Mbps</span>
                </p>
                {limits.up ? <p className="text-[11px] text-gray-500">of {mbps(limits.up)} Mbps limit</p> : null}
              </div>
            </div>
            <svg viewBox="0 0 300 60" preserveAspectRatio="none" className="mt-3 h-16 w-full" role="img" aria-label="Speed over the last minute and a half">
              {limits.down ? (
                <line x1="0" x2="300" y1={60 - (limits.down / scale) * 60} y2={60 - (limits.down / scale) * 60} className="stroke-gray-600" strokeDasharray="3 3" strokeWidth="1" vectorEffect="non-scaling-stroke" />
              ) : null}
              <Line samples={samples} limit={scale} field="down" cls="stroke-blue-500" />
              <Line samples={samples} limit={scale} field="up" cls="stroke-emerald-500" />
            </svg>
            {(() => {
              // The plan says one speed; the router may enforce another.
              const off = (set: number | null, plan?: number | null) => !!set && !!plan && Math.abs(set / 1e6 - plan) > Math.max(0.5, plan * 0.05)
              if (!off(limits.down, planDown) && !off(limits.up, planUp)) return null
              return (
                <p className="mt-2 rounded-md bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-300">
                  Speed on the router ({limits.down ? mbps(limits.down) : '?'} / {limits.up ? mbps(limits.up) : '?'} Mbps) does not match their plan ({planDown ?? '?'} / {planUp ?? '?'} Mbps).
                </p>
              )
            })()}
            <p className="text-[11px] text-gray-500">
              Last minute and a half. {limits.down ? 'The dashed line is the limit set on the router.' : ''}
              {state === 'paused' ? ' Paused.' : ''}
            </p>
          </>
        )}
      </div>
    </section>
  )
}
