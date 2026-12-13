'use client'

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react'

/**
 * The latest live reading of each router on the Network page, shared so the
 * page can show what no single card knows: the model in each card's header
 * (the router says it in its first reading) and the traffic across every
 * router at once.
 *
 * Only what the cards actually read is here. A router whose card is not
 * reading (tunnel down, no login) adds nothing to the totals.
 */

export type LiveSummary = {
  board: string | null
  version: string | null
  downBps: number | null
  upBps: number | null
  at: number
}

type Store = {
  readings: Record<number, LiveSummary>
  report: (tunnelId: number, summary: LiveSummary) => void
}

const Ctx = createContext<Store | null>(null)

export function NetworkLiveProvider({ children }: { children: ReactNode }) {
  const [readings, setReadings] = useState<Record<number, LiveSummary>>({})
  const report = useCallback((tunnelId: number, summary: LiveSummary) => {
    setReadings((prev) => ({ ...prev, [tunnelId]: summary }))
  }, [])
  const value = useMemo(() => ({ readings, report }), [readings, report])
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

/** For a card's live panel to share its latest reading. A no-op outside the Network page. */
export function useReportLive(): (tunnelId: number, summary: LiveSummary) => void {
  const store = useContext(Ctx)
  const noop = useCallback(() => {}, [])
  return store?.report ?? noop
}

export function useLive(tunnelId: number): LiveSummary | null {
  return useContext(Ctx)?.readings[tunnelId] ?? null
}

/** Traffic summed over every router with a reading, and how many there are. */
export function useLiveTotals(): { downBps: number; upBps: number; routers: number } {
  const readings = useContext(Ctx)?.readings ?? {}
  let downBps = 0
  let upBps = 0
  let routers = 0
  for (const r of Object.values(readings)) {
    if (r.downBps === null && r.upBps === null) continue
    downBps += r.downBps ?? 0
    upBps += r.upBps ?? 0
    routers += 1
  }
  return { downBps, upBps, routers }
}

export function rate(bps: number | null): string {
  if (bps === null) return '—'
  if (bps >= 1e9) return (bps / 1e9).toFixed(2) + ' Gbps'
  if (bps >= 1e6) return (bps / 1e6).toFixed(1) + ' Mbps'
  if (bps >= 1e3) return (bps / 1e3).toFixed(0) + ' kbps'
  return bps.toFixed(0) + ' bps'
}
