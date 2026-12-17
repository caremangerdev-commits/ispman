'use client'

import { useState, useTransition } from 'react'
import { Eye, EyeOff, Wifi } from 'lucide-react'

import { connectOnuToAcs, onuWifiState, setOnuWifiPassword } from '@/app/actions/olts'
import { Modal } from '@/components/settings/Modal'

type State = Awaited<ReturnType<typeof onuWifiState>>

const when = (iso: string) =>
  new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

/**
 * "Change Wi-Fi password" on a customer's ONU. The password is sent through
 * ISPMan's ACS: now if the ONU is connected to it, otherwise the first time
 * it connects.
 */
export function OnuWifiPassword({ serial }: { serial: string }) {
  const [open, setOpen] = useState(false)
  const [state, setState] = useState<State | null>(null)
  const [pass, setPass] = useState('')
  const [show, setShow] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)
  const [pending, start] = useTransition()

  const openIt = () => {
    setOpen(true)
    setResult(null)
    setPass('')
    setState(null)
    start(async () => setState(await onuWifiState(serial)))
  }
  const save = () =>
    start(async () => {
      const res = await setOnuWifiPassword(serial, pass)
      setResult(res.ok ? { ok: true, text: res.message } : { ok: false, text: res.error })
      if (res.ok) setState(await onuWifiState(serial))
    })

  const connect = () =>
    start(async () => {
      const res = await connectOnuToAcs(serial)
      setResult(res.ok ? { ok: true, text: res.message ?? 'Done.' } : { ok: false, text: res.error })
    })

  const tooShort = pass.length > 0 && pass.length < 8
  const s = state && state.ok ? state : null

  return (
    <>
      <button
        type="button"
        onClick={openIt}
        className="inline-flex items-center gap-1 rounded-md bg-gray-800 px-2.5 py-1 text-xs font-semibold text-gray-300 transition hover:bg-gray-700"
      >
        <Wifi className="h-3.5 w-3.5" aria-hidden />
        Wi-Fi password
      </button>
      {open ? (
        <Modal title="Change Wi-Fi password" onClose={() => setOpen(false)}>
          <div className="space-y-4">
            {!state ? (
              <p className="text-sm text-gray-400">Checking the ONU…</p>
            ) : !state.ok ? (
              <p className="text-sm text-red-400">{state.error}</p>
            ) : (
              <div className="space-y-1 text-sm">
                <p className="text-gray-400">The new password is sent to the ONU through its OLT.</p>
                {s!.connected ? (
                  <p className="text-green-400">
                    Connected to ISPMan{s!.lastSeen ? ', last checked in ' + when(s!.lastSeen) : ''}. A new password is sent straight away.
                  </p>
                ) : (
                  <div className="hidden">
                    <p className="text-amber-300">
                      This ONU is not connected to ISPMan yet. You can still set the password: it goes in the first time the ONU connects.
                    </p>
                    <button
                      type="button"
                      onClick={connect}
                      disabled={pending}
                      className="rounded-lg bg-gray-800 px-3 py-1.5 text-xs font-semibold text-gray-200 hover:bg-gray-700 disabled:opacity-50"
                    >
                      Connect this ONU to ISPMan
                    </button>
                  </div>
                )}
                {s!.wifiNames.length ? <p className="text-gray-400">Wi-Fi name: {s!.wifiNames.join(', ')}</p> : null}
                {s!.custom ? (
                  <p className="text-gray-400">
                    Last set here: <span className="font-mono text-gray-200">{s!.custom}</span>
                    {s!.customAt ? ' (' + when(s!.customAt) + ')' : ''}
                  </p>
                ) : null}
              </div>
            )}

            <div>
              <label htmlFor="onu-wifi-pass" className="block text-sm font-medium text-gray-200">New Wi-Fi password</label>
              <div className="mt-1.5 flex gap-2">
                <input
                  id="onu-wifi-pass"
                  type={show ? 'text' : 'password'}
                  value={pass}
                  onChange={(e) => setPass(e.target.value)}
                  autoComplete="new-password"
                  maxLength={63}
                  className="w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 font-mono text-sm text-white focus:border-blue-500 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShow((v) => !v)}
                  aria-label={show ? 'Hide password' : 'Show password'}
                  className="rounded-lg bg-gray-800 px-3 text-gray-300 hover:bg-gray-700"
                >
                  {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
              <p className={'mt-1 text-xs ' + (tooShort ? 'text-amber-300' : 'text-gray-500')}>
                8 to 63 letters, numbers or symbols, no spaces. The customer&apos;s phones and laptops need it to reconnect.
              </p>
            </div>

            {result ? <p className={'text-sm ' + (result.ok ? 'text-green-400' : 'text-red-400')}>{result.text}</p> : null}

            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setOpen(false)} className="rounded-lg bg-gray-800 px-4 py-2 text-sm font-semibold text-gray-200 hover:bg-gray-700">
                Close
              </button>
              <button
                type="button"
                onClick={save}
                disabled={pending || pass.length < 8}
                className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
              >
                {pending && state ? 'Sending…' : 'Set password'}
              </button>
            </div>
          </div>
        </Modal>
      ) : null}
    </>
  )
}
