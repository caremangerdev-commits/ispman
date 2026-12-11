'use client'

import { useEffect, useState } from 'react'

import { applyOltPlanSpeeds, loadOltPlanSpeeds, type OltPlanSpeedsView } from '@/app/actions/olts'

/**
 * "Plan speeds" at the top of an OLT's Speeds tab: every customer linked to an
 * ONU here, the speed their plan says, and a button that puts their ONUs on it.
 * See lib/olt/plan-speed.ts.
 */
export function OltPlanSpeeds({ oltId, canManage }: { oltId: number; canManage: boolean }) {
  const [view, setView] = useState<OltPlanSpeedsView | null>(null)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<Record<string, { ok: boolean; error?: string }>>({})
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    loadOltPlanSpeeds(oltId)
      .then(setView)
      .catch(() => setView({ ok: false, error: 'Could not reach ISPMan. Reload the page and try again.' }))
  }, [oltId])

  if (!view) return <p className="text-sm text-gray-500">Reading plan speeds…</p>
  if (!view.ok) return <p className="text-sm text-red-300">{view.error}</p>

  const apply = async (ids: number[]) => {
    setBusy(true)
    setMsg(null)
    const results: Record<string, { ok: boolean; error?: string }> = {}
    // Ten at a time, as the OLT is changed one ONU after another.
    for (let i = 0; i < ids.length; i += 10) {
      try {
        const r = await applyOltPlanSpeeds(oltId, ids.slice(i, i + 10))
        if (!r.ok) { setMsg({ ok: false, text: r.error }); break }
        for (const x of r.results) results[x.onuId] = { ok: x.ok, error: x.error }
        setDone({ ...results })
      } catch {
        setMsg({ ok: false, text: 'Could not reach ISPMan. Reload the page and try again.' })
        break
      }
    }
    const good = Object.values(results).filter((x) => x.ok).length
    const bad = Object.values(results).length - good
    if (good || bad) setMsg({ ok: bad === 0, text: good + ' ONU' + (good === 1 ? '' : 's') + ' on their plan speed' + (bad ? ', ' + bad + ' refused (see below)' : '') + '.' })
    setBusy(false)
  }

  return (
    <section className="mb-6 rounded-xl border border-gray-800 bg-gray-900 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-white">Plan speeds</h3>
          <p className="mt-1 max-w-2xl text-xs text-gray-400">
            Customers linked to an ONU on this OLT, and the speed their service plan says. Applying puts each ONU on a
            matching speed profile, creating it on the OLT if it is not there yet. It takes effect straight away.
          </p>
        </div>
        {view.perOnu && canManage && view.rows.length ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => void apply(view.rows.map((r) => r.customerId))}
            className="rounded-lg bg-blue-600 px-3.5 py-2 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-60"
          >
            {busy ? 'Applying…' : 'Apply to all ' + view.rows.length}
          </button>
        ) : null}
      </div>

      {!view.perOnu ? (
        <p className="mt-3 rounded-lg border border-amber-900/60 bg-amber-950/30 px-3 py-2 text-xs text-amber-200">
          {view.note} Until then, turn on Plan speeds for the router this OLT sits behind (Settings → Router tunnels):
          it limits these customers whatever make of OLT they are on.
        </p>
      ) : null}

      {view.missing.length && view.perOnu ? (
        <p className="mt-3 text-[11px] text-gray-500">
          Will be created on the OLT: {view.missing.map((m) => m.name + ' (' + (m.direction === 'up' ? 'upload ' : 'download ') + m.mbps + ' Mbps)').join(', ')}.
        </p>
      ) : null}

      {msg ? (
        <p className={'mt-3 rounded-lg px-3 py-2 text-xs ' + (msg.ok ? 'bg-emerald-950/40 text-emerald-300' : 'bg-red-950/30 text-red-300')}>{msg.text}</p>
      ) : null}

      {view.rows.length ? (
        <div className="mt-3 max-h-80 overflow-y-auto rounded-lg border border-gray-800">
          <table className="w-full text-xs">
            <thead className="bg-gray-950/40 text-left text-gray-500">
              <tr>
                <th className="px-3 py-2 font-medium">Customer</th>
                <th className="px-3 py-2 font-medium">ONU</th>
                <th className="px-3 py-2 font-medium">Plan</th>
                <th className="px-3 py-2 font-medium">Speed</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {view.rows.map((r) => {
                const d = done[r.onuId]
                return (
                  <tr key={r.onuId} className="border-t border-gray-800/70">
                    <td className="px-3 py-1.5">
                      <a href={'/dashboard/customers/' + r.customerId} className="text-blue-300 hover:underline">{r.name}</a>
                    </td>
                    <td className="px-3 py-1.5 font-mono text-gray-400">{r.onuId}</td>
                    <td className="px-3 py-1.5 text-gray-300">{r.plan}</td>
                    <td className="px-3 py-1.5 text-gray-300">{r.downMbps} down / {r.upMbps} up</td>
                    <td className="px-3 py-1.5 text-right">
                      {d ? (
                        <span className={d.ok ? 'text-emerald-400' : 'text-red-300'} title={d.error}>{d.ok ? 'Done' : 'Refused'}</span>
                      ) : view.perOnu && canManage ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void apply([r.customerId])}
                          className="rounded bg-gray-800 px-2 py-0.5 text-[11px] font-semibold text-gray-200 hover:bg-gray-700 disabled:opacity-60"
                        >
                          Apply
                        </button>
                      ) : null}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="mt-3 text-xs text-gray-500">
          No customer linked to an ONU here has a service plan{view.noPlan ? ' (' + view.noPlan + ' linked without one)' : ''}. Give
          customers a plan under their record, or add plans under Settings → Service Plans.
        </p>
      )}
    </section>
  )
}
