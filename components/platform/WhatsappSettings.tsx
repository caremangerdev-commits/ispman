'use client'

import { useState, useTransition } from 'react'

import { saveWhatsappKey, sendWhatsappTest, type WaResult } from '@/app/actions/whatsapp'

type Saved = { key: 'wa_app_secret' | 'wa_token'; label: string; help: string; hint: string | null; savedAt: string | null }

const when = (iso: string) =>
  new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/Jamaica' })

function Msg({ r }: { r: WaResult | null }) {
  if (!r) return null
  return <p className={'mt-2 text-xs ' + (r.ok ? 'text-emerald-400' : 'text-red-400')}>{r.ok ? r.message : r.error}</p>
}

function KeyForm({ s }: { s: Saved }) {
  const [pending, start] = useTransition()
  const [r, setR] = useState<WaResult | null>(null)
  return (
    <form
      action={(fd) =>
        start(async () => {
          setR(await saveWhatsappKey(fd))
        })
      }
      className="rounded-lg border border-gray-800 p-4"
    >
      <input type="hidden" name="key" value={s.key} />
      <div className="flex items-center justify-between gap-3">
        <label htmlFor={s.key} className="text-sm font-medium text-white">
          {s.label}
        </label>
        <span className={'text-xs ' + (s.hint ? 'text-emerald-400' : 'text-amber-400')}>
          {s.hint ? 'Saved, ends in …' + s.hint + (s.savedAt ? ' · ' + when(s.savedAt) : '') : 'Not saved yet'}
        </span>
      </div>
      <p className="mt-1 text-xs text-gray-500">{s.help}</p>
      <div className="mt-3 flex gap-2">
        <input
          id={s.key}
          name="value"
          type="password"
          autoComplete="off"
          spellCheck={false}
          placeholder={s.hint ? 'Paste a new one to replace it' : 'Paste it here'}
          className="min-w-0 flex-1 rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 font-mono text-sm text-gray-100 placeholder:text-gray-600 focus:border-amber-500 focus:outline-none"
        />
        <button type="submit" disabled={pending} className="rounded-lg bg-amber-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-amber-500 disabled:opacity-50">
          {pending ? 'Saving…' : 'Save'}
        </button>
      </div>
      <Msg r={r} />
    </form>
  )
}

export function WhatsappSettings({ keys, canSend }: { keys: Saved[]; canSend: boolean }) {
  const [pending, start] = useTransition()
  const [r, setR] = useState<WaResult | null>(null)
  return (
    <div className="space-y-3">
      {keys.map((k) => (
        <KeyForm key={k.key} s={k} />
      ))}
      <form
        action={(fd) =>
          start(async () => {
            setR(await sendWhatsappTest(fd))
          })
        }
        className="rounded-lg border border-gray-800 p-4"
      >
        <label htmlFor="wa-test" className="text-sm font-medium text-white">
          Send a test message
        </label>
        <p className="mt-1 text-xs text-gray-500">
          While the number is Meta&apos;s test number, it can only message phones added under &quot;To&quot; on Meta&apos;s Try it out page.
        </p>
        <div className="mt-3 flex gap-2">
          <input id="wa-test" name="to" inputMode="tel" placeholder="1 876 555 1234" className="min-w-0 flex-1 rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-sm text-gray-100 placeholder:text-gray-600 focus:border-amber-500 focus:outline-none" />
          <button type="submit" disabled={pending || !canSend} className="rounded-lg bg-gray-800 px-4 py-2 text-sm font-semibold text-gray-200 transition hover:bg-gray-700 disabled:opacity-50">
            {pending ? 'Sending…' : 'Send test'}
          </button>
        </div>
        <Msg r={r} />
      </form>
    </div>
  )
}
