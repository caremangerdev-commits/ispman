'use client'

import { useActionState, useState, useTransition } from 'react'
import { Check, Copy, Mail, MessageCircle } from 'lucide-react'

import {
  createDemoAccess, endDemoAccess, extendDemoAccess, resendDemoAccess, type DemoResult,
} from '@/app/actions/demo-access'

export type DemoRow = {
  id: number
  name: string
  business: string | null
  email: string | null
  phone: string | null
  link: string
  createdAt: string
  expiresAt: string
  ended: boolean
  live: boolean
  lastOpenedAt: string | null
  opens: number
}

const input =
  'w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-sm text-white placeholder:text-gray-600 focus:border-amber-500 focus:outline-none'
const small =
  'inline-flex items-center gap-1.5 rounded-md bg-gray-800 px-2.5 py-1.5 text-xs font-semibold text-gray-200 transition hover:bg-gray-700 disabled:opacity-50'

const day = (iso: string) =>
  new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/Jamaica' })
const when = (iso: string) =>
  new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/Jamaica' })

function whatsapp(row: { name: string; link: string; expiresAt: string; phone: string | null }) {
  const first = row.name.split(/\s+/)[0] || row.name
  const text =
    'Hi ' + first + ', here is your link to try ISPMan: ' + row.link +
    ' It opens a sample internet provider with made-up customers, so click around as much as you like. It works until ' +
    day(row.expiresAt) + '.'
  const digits = (row.phone ?? '').replace(/\D/g, '')
  return 'https://wa.me/' + digits + '?text=' + encodeURIComponent(text)
}

function CopyButton({ text, label = 'Copy link' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false)
  return (
    <button
      type="button"
      className={small}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text)
          setDone(true)
          setTimeout(() => setDone(false), 2000)
        } catch {
          window.prompt('Copy this link', text)
        }
      }}
    >
      {done ? <Check className="h-3.5 w-3.5 text-green-400" aria-hidden /> : <Copy className="h-3.5 w-3.5" aria-hidden />}
      {done ? 'Copied' : label}
    </button>
  )
}

function NewLink() {
  const [state, action, pending] = useActionState<DemoResult | null, FormData>(createDemoAccess, null)
  const [key, setKey] = useState(0)
  const made = state?.ok && state.link ? state : null

  return (
    <section className="rounded-xl border border-gray-800 bg-gray-900 p-5">
      <h2 className="text-sm font-semibold text-white">New demo link</h2>
      <form key={key} action={action} className="mt-4 grid gap-3 sm:grid-cols-2">
        <label className="space-y-1">
          <span className="text-xs text-gray-400">Their name</span>
          <input name="name" required className={input} placeholder="Jane Brown" />
        </label>
        <label className="space-y-1">
          <span className="text-xs text-gray-400">Their business</span>
          <input name="business" className={input} placeholder="Brown's Wireless" />
        </label>
        <label className="space-y-1">
          <span className="text-xs text-gray-400">Email</span>
          <input name="email" type="email" className={input} placeholder="jane@example.com" />
        </label>
        <label className="space-y-1">
          <span className="text-xs text-gray-400">Phone / WhatsApp</span>
          <input name="phone" className={input} placeholder="1 876 555 0100" />
        </label>
        <label className="space-y-1">
          <span className="text-xs text-gray-400">Works for (days)</span>
          <input name="days" type="number" min={1} max={90} defaultValue={14} className={input} />
        </label>
        <label className="flex items-center gap-2 self-end pb-2 text-sm text-gray-300">
          <input name="send" type="checkbox" defaultChecked className="h-4 w-4 accent-amber-500" />
          Email them the link
        </label>
        <div className="flex items-center gap-3 sm:col-span-2">
          <button
            type="submit"
            disabled={pending}
            className="rounded-lg bg-amber-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-amber-500 disabled:opacity-60"
          >
            {pending ? 'Making link…' : 'Make link'}
          </button>
          {state && !state.ok ? <p className="text-sm text-red-400">{state.error}</p> : null}
        </div>
      </form>

      {made ? (
        <div className="mt-4 rounded-lg border border-green-900/60 bg-green-950/30 p-4">
          <p className="text-sm font-semibold text-green-300">
            Link made.{' '}
            {made.emailed ? 'It has been emailed to them.' : made.emailError ? made.emailError : 'Send it to them yourself.'}
          </p>
          <p className="mt-2 break-all font-mono text-xs text-gray-300">{made.link}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <CopyButton text={made.link!} />
            <button type="button" className={small} onClick={() => setKey((k) => k + 1)}>
              Make another
            </button>
          </div>
        </div>
      ) : null}
    </section>
  )
}

function Row({ r }: { r: DemoRow }) {
  const [pending, start] = useTransition()
  const [msg, setMsg] = useState<string | null>(null)
  const run = (fn: () => Promise<DemoResult>, ok: string) =>
    start(async () => {
      const res = await fn()
      setMsg(res.ok ? ok : res.error)
    })

  const status = r.live
    ? <span className="text-xs font-semibold text-green-400">Active until {day(r.expiresAt)}</span>
    : r.ended
      ? <span className="text-xs font-semibold text-gray-500">Ended</span>
      : <span className="text-xs font-semibold text-gray-500">Ran out {day(r.expiresAt)}</span>

  return (
    <li className="space-y-2 px-4 py-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-white">
            {r.name}
            {r.business ? <span className="font-normal text-gray-400"> · {r.business}</span> : null}
          </p>
          <p className="text-xs text-gray-500">
            {[r.email, r.phone].filter(Boolean).join(' · ') || 'No contact details'}
          </p>
          <p className="mt-0.5 text-xs text-gray-500">
            Made {day(r.createdAt)} ·{' '}
            {r.opens ? 'Opened ' + r.opens + (r.opens === 1 ? ' time' : ' times') + ', last ' + when(r.lastOpenedAt!) : 'Not opened yet'}
          </p>
        </div>
        {status}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {r.live ? <CopyButton text={r.link} /> : null}
        {r.live && r.phone ? (
          <a href={whatsapp(r)} target="_blank" rel="noreferrer" className={small}>
            <MessageCircle className="h-3.5 w-3.5" aria-hidden />
            WhatsApp
          </a>
        ) : null}
        {r.live && r.email ? (
          <button type="button" className={small} disabled={pending} onClick={() => run(() => resendDemoAccess(r.id), 'Emailed again.')}>
            <Mail className="h-3.5 w-3.5" aria-hidden />
            Email again
          </button>
        ) : null}
        <button type="button" className={small} disabled={pending} onClick={() => run(() => extendDemoAccess(r.id, 7), 'Added 7 days.')}>
          {r.live ? 'Add 7 days' : 'Turn back on for 7 days'}
        </button>
        {r.live ? (
          <button
            type="button"
            className={small + ' text-red-300'}
            disabled={pending}
            onClick={() => run(() => endDemoAccess(r.id), 'Ended. They are signed out on their next click.')}
          >
            End now
          </button>
        ) : null}
        {msg ? <span className="text-xs text-gray-400">{msg}</span> : null}
      </div>
    </li>
  )
}

export function DemoAccessManager({ rows }: { rows: DemoRow[] }) {
  return (
    <div className="space-y-5">
      <NewLink />
      <section className="rounded-xl border border-gray-800 bg-gray-900">
        <header className="border-b border-gray-800 px-4 py-3">
          <h2 className="text-sm font-semibold text-white">Links made</h2>
        </header>
        {rows.length ? (
          <ul className="divide-y divide-gray-800">
            {rows.map((r) => <Row key={r.id} r={r} />)}
          </ul>
        ) : (
          <p className="px-4 py-8 text-center text-sm text-gray-500">No links yet.</p>
        )}
      </section>
    </div>
  )
}
