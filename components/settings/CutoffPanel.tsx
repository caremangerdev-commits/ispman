'use client'

import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'

import { loadCutoff, setCutoff, type CutoffView } from '@/app/actions/cutoff'
import { Modal, portalTarget, settingsInput } from '@/components/settings/Modal'

/**
 * "Show page to disconnected customers" for one router, in a pop-up: what is
 * on the router now, and the switch. Everything is done by ISPMan over the
 * router login; see lib/network/cutoff.ts.
 */

const STATE: Record<string, { text: string; cls: string }> = {
  off: { text: 'Off', cls: 'bg-gray-800 text-gray-300' },
  on: { text: 'On', cls: 'bg-emerald-500/15 text-emerald-300' },
  test: { text: 'Test: one device', cls: 'bg-blue-500/15 text-blue-300' },
  partial: { text: 'Needs attention', cls: 'bg-amber-500/15 text-amber-300' },
}

const primary = 'rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-60'
const secondary = 'rounded-lg bg-gray-800 px-4 py-2 text-sm font-semibold text-gray-100 hover:bg-gray-700 disabled:opacity-60'

export function CutoffPanel({ tunnelId, name, onClose }: { tunnelId: number; name: string; onClose: () => void }) {
  const [view, setView] = useState<CutoffView | null>(null)
  const [bridge, setBridge] = useState('')
  const [testMode, setTestMode] = useState(false)
  const [test, setTest] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)

  const apply = (v: CutoffView) => {
    setView(v)
    if (v.ok) {
      const macs = v.state.radius?.onlyMacs ?? []
      setTestMode(v.state.state === 'off' ? true : macs.length > 0)
      setTest(macs[0] ?? '')
      setBridge(v.state.bridge ?? (v.state.bridges.length === 1 ? v.state.bridges[0] : ''))
    }
  }

  useEffect(() => {
    loadCutoff(tunnelId)
      .then(apply)
      .catch(() => setView({ ok: false, error: 'Could not reach ISPMan. Reload the page and try again.' }))
  }, [tunnelId])

  const run = async (on: boolean, label: string) => {
    setBusy(label)
    setResult(null)
    try {
      const res = await setCutoff({ tunnelId, on, bridge: bridge || null, testIdentity: on && testMode ? test : null })
      setResult(res.ok ? { ok: true, text: res.message } : { ok: false, text: res.error })
      if (res.ok) apply({ ok: true, name, state: res.state })
    } catch {
      setResult({ ok: false, text: 'Could not reach ISPMan. Reload the page and try again.' })
    }
    setBusy(null)
  }

  const s = view?.ok ? view.state : null
  const live = s && s.state !== 'off'

  return createPortal(
    <Modal title={'Page for disconnected customers: ' + name} onClose={onClose}>
      {!view ? <p className="text-sm text-gray-400">Reading the router…</p> : null}
      {view && !view.ok ? <p className="text-sm text-red-300">{view.error}</p> : null}

      {s ? (
        <div className="space-y-4 text-sm">
          <div className="flex items-center justify-between gap-2">
            <span className="text-gray-300">Status</span>
            <span className={'rounded px-2 py-0.5 text-xs font-semibold ' + STATE[s.state].cls}>{STATE[s.state].text}</span>
          </div>

          <p className="text-xs text-gray-400">
            When on, a customer whose service runs out on this router gets a page saying their internet is suspended,
            instead of nothing. They can still reach ISPMan{s.paymentHosts.length ? ' and ' + s.paymentHosts[0] : ''}, and
            nothing else. Their range is {s.prefix ? s.prefix + '.0/24' : 'not set'}.
          </p>

          {s.missing.length ? (
            <ul className="list-disc space-y-0.5 rounded-lg border border-amber-900/60 bg-amber-950/30 py-2 pl-7 pr-3 text-xs text-amber-200">
              {s.missing.map((m) => <li key={m}>{m}</li>)}
            </ul>
          ) : null}

          {s.bridges.length > 1 ? (
            <div>
              <label htmlFor="cutoff-bridge" className="mb-1 block text-xs font-medium text-gray-400">Customer network</label>
              <select id="cutoff-bridge" value={bridge} onChange={(e) => setBridge(e.target.value)} className={settingsInput}>
                <option value="">Pick one</option>
                {s.bridges.map((b) => <option key={b} value={b}>{b}</option>)}
              </select>
            </div>
          ) : null}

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
                <p className="text-[11px] text-gray-500">
                  Only this customer is shown the page when cut off. Everyone else is turned away as today.
                </p>
              </>
            ) : (
              <p className="text-[11px] text-gray-500">Every customer on this router who is cut off gets the page.</p>
            )}
          </div>

          {result ? (
            <p className={'rounded-lg px-3 py-2 text-xs ' + (result.ok ? 'bg-emerald-950/40 text-emerald-300' : 'bg-red-950/30 text-red-300')}>
              {result.text}
            </p>
          ) : null}

          <div className="flex flex-wrap justify-end gap-2">
            {live ? (
              <button type="button" disabled={busy !== null} onClick={() => void run(false, 'off')} className={secondary}>
                {busy === 'off' ? 'Turning off…' : 'Turn off'}
              </button>
            ) : null}
            {s.state === 'partial' ? (
              <button type="button" disabled={busy !== null || (testMode && !test.trim())} onClick={() => void run(true, 'repair')} className={secondary}>
                {busy === 'repair' ? 'Repairing…' : 'Repair'}
              </button>
            ) : null}
            <button
              type="button"
              disabled={busy !== null || (testMode && !test.trim()) || (s.bridges.length > 1 && !bridge)}
              onClick={() => void run(true, 'on')}
              className={primary}
            >
              {busy === 'on' ? 'Setting up the router…' : live ? 'Save' : 'Turn on'}
            </button>
          </div>
        </div>
      ) : null}
    </Modal>,
    portalTarget()
  )
}
