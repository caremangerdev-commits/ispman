'use client'

import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'

import { applyPlanSpeedsNow, loadPlanSpeeds, setPlanSpeeds, type SpeedsView } from '@/app/actions/speeds'
import { Modal, portalTarget, settingsInput } from '@/components/settings/Modal'

/**
 * "Plan speeds" for one router, in a pop-up: whether ISPMan sets each
 * customer's queue to their plan speed, which queues that changes, and the
 * switch. See lib/network/queue-speeds.ts.
 */

const primary = 'rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-60'
const secondary = 'rounded-lg bg-gray-800 px-4 py-2 text-sm font-semibold text-gray-100 hover:bg-gray-700 disabled:opacity-60'

/** "15000000/25000000" (upload/download bits) as people say it: "25 down / 15 up". */
function said(raw: string | null) {
  if (!raw) return 'no queue yet'
  const [u, d] = raw.split('/')
  const n = (x: string) => {
    const m = /^([\d.]+)([kKmMgG]?)$/.exec((x ?? '').trim())
    if (!m) return x
    const mult = { '': 1, k: 1e3, K: 1e3, m: 1e6, M: 1e6, g: 1e9, G: 1e9 }[m[2]] ?? 1
    const v = (Number(m[1]) * mult) / 1e6
    return Number.isInteger(v) ? String(v) : v.toFixed(1)
  }
  return n(d) + ' down / ' + n(u) + ' up'
}

export function PlanSpeedsPanel({ tunnelId, name, onClose }: { tunnelId: number; name: string; onClose: () => void }) {
  const [view, setView] = useState<SpeedsView | null>(null)
  const [testMode, setTestMode] = useState(true)
  const [test, setTest] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)

  const load = () =>
    loadPlanSpeeds(tunnelId)
      .then((v) => {
        setView(v)
        if (v.ok) {
          setTestMode(v.on ? v.only.length > 0 : true)
          setTest(v.only[0] ?? '')
        }
      })
      .catch(() => setView({ ok: false, error: 'Could not reach ISPMan. Reload the page and try again.' }))

  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tunnelId])

  const run = async (on: boolean, label: string) => {
    setBusy(label)
    setResult(null)
    try {
      const res = await setPlanSpeeds({ tunnelId, on, testMac: on && testMode ? test : null })
      setResult(res.ok ? { ok: true, text: res.message } : { ok: false, text: res.error })
      if (res.ok) await load()
    } catch {
      setResult({ ok: false, text: 'Could not reach ISPMan. Reload the page and try again.' })
    }
    setBusy(null)
  }

  const applyNow = async () => {
    setBusy('apply')
    setResult(null)
    try {
      const res = await applyPlanSpeedsNow(tunnelId)
      setResult(res.ok ? { ok: true, text: res.message } : { ok: false, text: res.error })
      if (res.ok) await load()
    } catch {
      setResult({ ok: false, text: 'Could not reach ISPMan. Reload the page and try again.' })
    }
    setBusy(null)
  }

  const v = view?.ok ? view : null

  return createPortal(
    <Modal title={'Plan speeds: ' + name} onClose={onClose}>
      {!view ? <p className="text-sm text-gray-400">Reading the router…</p> : null}
      {view && !view.ok ? <p className="text-sm text-red-300">{view.error}</p> : null}

      {v ? (
        <div className="space-y-4 text-sm">
          <div className="flex items-center justify-between gap-2">
            <span className="text-gray-300">Status</span>
            <span
              className={
                'rounded px-2 py-0.5 text-xs font-semibold ' +
                (!v.on ? 'bg-gray-800 text-gray-300' : v.only.length ? 'bg-blue-500/15 text-blue-300' : 'bg-emerald-500/15 text-emerald-300')
              }
            >
              {!v.on ? 'Off' : v.only.length ? 'Test: one device' : 'On'}
            </span>
          </div>

          <p className="text-xs text-gray-400">
            When on, each customer&apos;s queue on this router is set to the speed of their service plan in ISPMan, and
            changes as soon as their plan does. A customer with no plan keeps the speed their queue has now.
          </p>

          <div className="grid grid-cols-3 gap-2 text-xs">
            <div className="rounded-lg border border-gray-800 px-3 py-2">
              <p className="text-gray-500">{v.on ? 'To change' : 'Would change'}</p>
              <p className="mt-0.5 text-lg font-semibold text-white">{v.changes.length}</p>
            </div>
            <div className="rounded-lg border border-gray-800 px-3 py-2">
              <p className="text-gray-500">Already at plan speed</p>
              <p className="mt-0.5 text-lg font-semibold text-white">{v.same}</p>
            </div>
            <div className="rounded-lg border border-gray-800 px-3 py-2">
              <p className="text-gray-500">No plan (left as is)</p>
              <p className="mt-0.5 text-lg font-semibold text-white">{v.noPlan}</p>
            </div>
          </div>

          {v.changes.length ? (
            <div className="max-h-56 overflow-y-auto rounded-lg border border-gray-800">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-gray-900 text-left text-[11px] text-gray-500">
                  <tr>
                    <th className="px-3 py-1.5 font-medium">Customer</th>
                    <th className="px-3 py-1.5 font-medium">Address</th>
                    <th className="px-3 py-1.5 font-medium">Now</th>
                    <th className="px-3 py-1.5 font-medium">Plan speed</th>
                  </tr>
                </thead>
                <tbody>
                  {v.changes.map((c) => (
                    <tr key={c.mac} className="border-t border-gray-800/70">
                      <td className="px-3 py-1.5">
                        <a href={'/dashboard/customers/' + c.customerId} className="text-blue-300 hover:underline">{c.name}</a>
                      </td>
                      <td className="px-3 py-1.5 font-mono text-gray-400">{c.address}</td>
                      <td className="px-3 py-1.5 text-gray-400">{said(c.now)}</td>
                      <td className="px-3 py-1.5 font-semibold text-gray-100">{c.downMbps} down / {c.upMbps} up</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="rounded-lg border border-gray-800 px-3 py-2 text-xs text-gray-400">
              {v.same ? 'Every customer here with a plan is already at their plan speed.' : 'No customer on this router has a plan with a speed yet. Give customers a plan under their details.'}
            </p>
          )}

          <div className="space-y-2 rounded-lg border border-gray-800 p-3">
            <label className="flex items-center gap-2 text-sm text-gray-200">
              <input type="checkbox" checked={testMode} onChange={(e) => setTestMode(e.target.checked)} />
              Test on one device first
            </label>
            {testMode ? (
              <>
                <input
                  aria-label="Test device"
                  value={test}
                  onChange={(e) => setTest(e.target.value)}
                  placeholder="MAC address, e.g. AA:BB:CC:DD:EE:FF"
                  className={settingsInput + ' font-mono'}
                />
                <p className="text-[11px] text-gray-500">Only this customer&apos;s queue is changed. Everyone else keeps the speed they have.</p>
              </>
            ) : (
              <p className="text-[11px] text-gray-500">Every customer on this router with a plan is set to their plan speed, including the ones listed above.</p>
            )}
          </div>

          {result ? (
            <p className={'rounded-lg px-3 py-2 text-xs ' + (result.ok ? 'bg-emerald-950/40 text-emerald-300' : 'bg-red-950/30 text-red-300')}>
              {result.text}
            </p>
          ) : null}

          <div className="flex flex-wrap justify-end gap-2">
            {v.on && v.changes.length ? (
              <button type="button" disabled={busy !== null} onClick={() => void applyNow()} className={secondary}>
                {busy === 'apply' ? 'Setting…' : 'Set speeds now'}
              </button>
            ) : null}
            {v.on ? (
              <button type="button" disabled={busy !== null} onClick={() => void run(false, 'off')} className={secondary}>
                {busy === 'off' ? 'Turning off…' : 'Turn off'}
              </button>
            ) : null}
            <button
              type="button"
              disabled={busy !== null || (testMode && !test.trim())}
              onClick={() => void run(true, 'on')}
              className={primary}
            >
              {busy === 'on' ? 'Saving…' : v.on ? 'Save' : 'Turn on'}
            </button>
          </div>
        </div>
      ) : null}
    </Modal>,
    portalTarget()
  )
}
