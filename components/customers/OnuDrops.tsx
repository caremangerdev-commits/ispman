'use client'

import { dropCause, dropMeaning } from '@/lib/olt/drop-cause'

/**
 * When this ONU went down and why, in plain words.
 *
 * TWO SOURCES, MERGED. The background watch records a drop when it catches an
 * ONU down on one of its passes, a few minutes apart, so short drops between
 * passes are missed. The OLT keeps its own list of the last few drops with the
 * reason for each, read whenever the ONU is read. Both go into one list; a
 * drop both saw is shown once.
 */

export type StoredDrop = { downAt: string; upAt: string | null; cause: string | null; together: number }
export type OltDrop = { up: string; down: string | null; cause: string | null }

type Item = { at: Date; back: Date | null; cause: string; together: number }

/** "2026-12-22 08:26:13", as the OLT prints it, in its own (local) time. */
function oltTime(text: string | null): Date | null {
  if (!text) return null
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(text.trim())
  if (!m) return null
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]))
  return Number.isNaN(d.getTime()) ? null : d
}

function merge(stored: StoredDrop[], olt: OltDrop[] | null): Item[] {
  const out: Item[] = []
  const ups = (olt ?? []).map((h) => oltTime(h.up)).filter((d): d is Date => !!d).sort((a, b) => a.getTime() - b.getTime())
  for (const h of olt ?? []) {
    const at = oltTime(h.down)
    if (!at) continue
    const back = ups.find((u) => u.getTime() > at.getTime()) ?? null
    out.push({ at, back, cause: dropCause(h.cause), together: 0 })
  }
  for (const s of stored) {
    const at = new Date(s.downAt)
    const same = out.find((o) => Math.abs(o.at.getTime() - at.getTime()) < 6 * 60_000)
    if (same) {
      same.together = Math.max(same.together, s.together)
      continue
    }
    out.push({ at, back: s.upAt ? new Date(s.upAt) : null, cause: s.cause || 'Went offline', together: s.together })
  }
  const week = Date.now() - 7 * 86_400_000
  return out.filter((o) => o.at.getTime() >= week).sort((a, b) => b.at.getTime() - a.at.getTime())
}

const clock = (d: Date) => d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
function when(d: Date): string {
  const today = new Date()
  const y = new Date(today)
  y.setDate(today.getDate() - 1)
  if (d.toDateString() === today.toDateString()) return 'Today ' + clock(d)
  if (d.toDateString() === y.toDateString()) return 'Yesterday ' + clock(d)
  return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) + ' ' + clock(d)
}
function gap(a: Date, b: Date | null): string | null {
  if (!b) return null
  const s = Math.round((b.getTime() - a.getTime()) / 1000)
  if (s <= 0) return null
  if (s < 90) return s + ' s'
  if (s < 5400) return Math.round(s / 60) + ' min'
  return Math.round(s / 3600) + ' h'
}

function summary(items: Item[]) {
  const midnight = new Date()
  midnight.setHours(0, 0, 0, 0)
  const today = items.filter((i) => i.at >= midnight)
  const basis = today.length ? today : items
  const counts = new Map<string, number>()
  for (const i of basis) counts.set(i.cause, (counts.get(i.cause) ?? 0) + 1)
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null
  const withOthers = basis.some((i) => i.together > 0)
  return { today: today.length, week: items.length, top, withOthers }
}

/** One line for the Overview card; nothing when there were no drops today. */
export function OnuDropsLine({ stored }: { stored: StoredDrop[] }) {
  const items = merge(stored, null)
  const s = summary(items)
  if (!s.today) return null
  return (
    <p className="mt-1 text-xs text-amber-300">
      Dropped {s.today === 1 ? 'once' : s.today + ' times'} today{s.top ? ' · ' + (s.today > 1 ? 'mostly ' : '') + s.top.toLowerCase() : ''}
    </p>
  )
}

export function OnuDrops({ stored, olt, reading }: { stored: StoredDrop[]; olt: OltDrop[] | null; reading: boolean }) {
  const items = merge(stored, olt)
  const s = summary(items)
  return (
    <section className="mt-4">
      <p className="mb-1.5 text-[11px] text-gray-500">
        Drops in the last 7 days{reading ? ' · reading the OLT…' : olt ? ' · includes the OLT’s own list' : ''}
      </p>
      {items.length === 0 ? (
        <p className="text-sm font-medium text-green-400">No drops in the last 7 days.</p>
      ) : (
        <>
          <div className="rounded-lg border border-amber-900 bg-amber-950 px-3 py-2.5">
            <p className="text-sm font-semibold text-amber-100">
              {s.today ? (s.today === 1 ? 'Dropped once today' : 'Dropped ' + s.today + ' times today') : 'No drops today'}
              <span className="font-normal text-amber-200"> · {s.week} in 7 days</span>
            </p>
            {s.top ? (
              <p className="mt-0.5 text-sm text-amber-200">
                {s.today > 1 || (!s.today && s.week > 1) ? 'Mostly: ' : 'Reason: '}
                <span className="font-semibold">{s.top}</span>. {dropMeaning(s.top, s.withOthers)}
              </p>
            ) : null}
          </div>
          <ul className="mt-2 divide-y divide-gray-800 rounded-lg bg-gray-950/60 text-xs">
            {items.slice(0, 8).map((i) => (
              <li key={i.at.getTime()} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 px-3 py-1.5">
                <span className="tabular-nums text-gray-300">{when(i.at)}</span>
                <span className="text-gray-200">
                  {i.cause}
                  {i.together ? <span className="text-amber-300"> · with {i.together} other{i.together === 1 ? '' : 's'} on the port</span> : null}
                </span>
                <span className="text-gray-500">{gap(i.at, i.back) ? 'back after ' + gap(i.at, i.back) : ''}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  )
}
