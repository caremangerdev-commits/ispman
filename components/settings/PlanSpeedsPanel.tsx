'use client'

import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'

import { applySpeedNow, loadPlanSpeeds, setPlanSpeeds, type SpeedsView } from '@/app/actions/speeds'
import { Modal, portalTarget, settingsInput } from '@/components/settings/Modal'

/**
 * "Plan speeds" for one router, in a pop-up: whether ISPMan sends each
 * customer's plan speed to this router, who that covers, and the switch.
 * See lib/radius/speeds.ts.
 */

const primary = 'rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-60'
const secondary = 'rounded-lg bg-gray-800 px-4 py-2 text-sm font-semibold text-gray-100 hover:bg-gray-700 disabled:opacity-60'

/** "5M/20M" (upload/download) as people say it: "20 down / 5 up Mbps". */
function said(rate: string) {
  const [up, down] = rate.split('/')
  const n = (x: string) => (x.endsWith('k') ? String(Number(x.slice(0, -1)) / 1000) : x.replace(/M$/, ''))
  return n(down) + ' down / ' + n(up) + ' up Mbps'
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

  const applyNow = async (mac: string) => {
    setBusy('apply:' + mac)
    setResult(null)
    try {
      const res = await applySpeedNow({ tunnelId, mac })
      setResult(res.ok ? { ok: true, text: res.message } : { ok: false, text: res.error })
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
            When on, each customer on this router gets the speed of their service plan in ISPMan. Change a plan, or a
            customer&apos;s plan, and the router follows. A customer with no plan keeps the router&apos;s own speed limit.
            A new speed starts when the customer&apos;s device next gets a fresh address; <b className="text-gray-300">Apply now</b> hurries that along.
          </p>

          <div className="grid grid-cols-2 gap-2 text-xs">
            <div className="rounded-lg border border-gray-800 px-3 py-2">
              <p className="text-gray-500">{v.on ? 'Getting their plan speed' : 'Would get their plan speed'}</p>
              <p className="mt-0.5 text-lg font-semibold text-white">{v.sending.length}</p>
            </div>
            <div className="rounded-lg border border-gray-800 px-3 py-2">
              <p className="text-gray-500">No plan (keep the router&apos;s limit)</p>
              <p className="mt-0.5 text-lg font-semibold text-white">{v.noPlan}</p>
            </div>
          </div>

          {v.parentQueue ? (
            <p className="text-[11px] text-gray-500">Customer speeds sit inside this router&apos;s &quot;{v.parentQueue}&quot; total.</p>
          ) : null}

          {v.sending.length ? (
            <div className="max-h-48 overflow-y-auto rounded-lg border border-gray-800">
              <table className="w-full text-xs">
                <tbody>
                  {v.sending.map((s) => (
                    <tr key={s.mac} className="border-b border-gray-800/70 last:border-0">
                      <td className="px-3 py-1.5">
                        <a href={'/dashboard/customers/' + s.customerId} className="font-mono text-blue-300 hover:underline">{s.mac}</a>
                      </td>
                      <td className="px-3 py-1.5 text-gray-300">{said(s.rate)}</td>
                      <td className="px-3 py-1.5 text-right">
                        {v.on ? (
                          <button
                            type="button"
                            disabled={busy !== null}
                            onClick={() => void applyNow(s.mac)}
                            className="rounded bg-gray-800 px-2 py-0.5 text-[11px] font-semibold text-gray-200 hover:bg-gray-700 disabled:opacity-60"
                          >
                            {busy === 'apply:' + s.mac ? 'Applying…' : 'Apply now'}
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="rounded-lg border border-amber-900/60 bg-amber-950/30 px-3 py-2 text-xs text-amber-200">
              No customer on this router has a service plan yet, so there is no speed to send. Add plans under Settings →
              Service Plans and give customers a plan.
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
                <p className="text-[11px] text-gray-500">Only this customer gets their plan speed. Everyone else keeps the router&apos;s limit.</p>
              </>
            ) : (
              <p className="text-[11px] text-gray-500">Every customer on this router with a plan gets their plan speed.</p>
            )}
          </div>

          {result ? (
            <p className={'rounded-lg px-3 py-2 text-xs ' + (result.ok ? 'bg-emerald-950/40 text-emerald-300' : 'bg-red-950/30 text-red-300')}>
              {result.text}
            </p>
          ) : null}

          <div className="flex flex-wrap justify-end gap-2">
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
