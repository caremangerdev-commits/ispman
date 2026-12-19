'use client'

import { useActionState, useEffect, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Printer } from 'lucide-react'

import {
  archiveHotspotPlan, loadHotspotRouter, makeVoucherBatch, saveHotspotPlan, setHotspotRouter, voidVoucher, voidVoucherBatch,
  type HotspotResult, type HotspotRouterView,
} from '@/app/actions/hotspot'

export const inputCls =
  'w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-sm text-white placeholder:text-gray-600 focus:border-amber-500 focus:outline-none'
const btn =
  'rounded-lg bg-amber-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-amber-500 disabled:opacity-60'
const small =
  'inline-flex items-center gap-1.5 rounded-md bg-gray-800 px-2.5 py-1.5 text-xs font-semibold text-gray-200 transition hover:bg-gray-700 disabled:opacity-50'

function Message({ state }: { state: HotspotResult | null }) {
  if (!state) return null
  return state.ok
    ? <p className="text-sm text-green-400">{state.message}</p>
    : <p className="text-sm text-red-400">{state.error}</p>
}

export type PlanOption = { id: number; label: string; price: number }

export function MakeBatchForm({ plans, symbol }: { plans: PlanOption[]; symbol: string }) {
  const router = useRouter()
  const [planId, setPlanId] = useState<number>(plans[0]?.id ?? 0)
  const [qty, setQty] = useState(10)
  const [state, action, pending] = useActionState<HotspotResult | null, FormData>(async (prev, f) => {
    const res = await makeVoucherBatch(prev, f)
    if (res.ok && res.id) router.push('/dashboard/hotspot/batches/' + res.id)
    return res
  }, null)

  if (plans.length === 0) {
    return (
      <p className="text-sm text-gray-400">
        Create a voucher plan to start offering paid Wi-Fi access.{' '}
        <a href="/dashboard/hotspot/plans" className="text-amber-400 hover:underline">Add a plan</a>
      </p>
    )
  }
  const plan = plans.find((p) => p.id === planId) ?? plans[0]
  const total = (plan.price * (qty || 0)).toLocaleString('en-US', { maximumFractionDigits: 2 })

  return (
    <form action={action} className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1">
          <span className="text-xs text-gray-400">Voucher plan</span>
          <select name="plan_id" className={inputCls} value={planId} onChange={(e) => setPlanId(Number(e.target.value))}>
            {plans.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
        </label>
        <label className="space-y-1">
          <span className="text-xs text-gray-400">Note (optional)</span>
          <input name="note" className={inputCls} placeholder="For the shop on Main Street" />
        </label>
      </div>
      <div className="space-y-1">
        <span className="text-xs text-gray-400">Number of vouchers</span>
        <div className="flex flex-wrap items-center gap-2">
          {[1, 10, 25, 50, 100].map((n) => (
            <button
              key={n}
              type="button"
              onClick={() => setQty(n)}
              className={'min-h-11 min-w-11 rounded-lg border px-3 text-sm font-semibold ' +
                (qty === n ? 'border-amber-500 bg-amber-950/40 text-white' : 'border-gray-700 text-gray-300 hover:border-gray-500')}
            >
              {n}
            </button>
          ))}
          <input
            name="quantity"
            type="number"
            inputMode="numeric"
            min={1}
            max={500}
            value={qty || ''}
            onChange={(e) => setQty(Number(e.target.value))}
            className={inputCls + ' w-24'}
          />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={pending || !(qty >= 1)} className={btn + ' min-h-11'}>
          {pending ? 'Creating…' : 'Create ' + (qty || 0) + ' voucher' + (qty === 1 ? '' : 's')}
        </button>
        <span className="text-sm text-gray-400">Worth {symbol}{total} when sold</span>
      </div>
      <Message state={state} />
    </form>
  )
}

export type PlanRow = {
  id: number
  name: string
  price: number
  minutes: number
  dataMb: number | null
  down: number | null
  up: number | null
}

function splitMinutes(m: number): { duration: number; unit: string } {
  if (m % 1440 === 0) return { duration: m / 1440, unit: 'days' }
  if (m % 60 === 0) return { duration: m / 60, unit: 'hours' }
  return { duration: m, unit: 'minutes' }
}

export function PlanForm({ plan, onDone }: { plan?: PlanRow; onDone?: () => void }) {
  const [key, setKey] = useState(0)
  const [state, action, pending] = useActionState<HotspotResult | null, FormData>(async (prev, f) => {
    const res = await saveHotspotPlan(prev, f)
    if (res.ok) {
      if (plan) onDone?.()
      else setKey((k) => k + 1)
    }
    return res
  }, null)
  const d = plan ? splitMinutes(plan.minutes) : { duration: 1, unit: 'days' }
  const gb = plan?.dataMb ? (plan.dataMb % 1024 === 0 ? { v: plan.dataMb / 1024, u: 'GB' } : { v: plan.dataMb, u: 'MB' }) : null

  return (
    <form key={key} action={action} className="grid gap-3 sm:grid-cols-6 sm:items-end">
      {plan ? <input type="hidden" name="id" value={plan.id} /> : null}
      <label className="space-y-1 sm:col-span-2">
        <span className="text-xs text-gray-400">Plan name</span>
        <input name="name" defaultValue={plan?.name} required className={inputCls} placeholder="1 Day" />
      </label>
      <label className="space-y-1">
        <span className="text-xs text-gray-400">Valid for</span>
        <input name="duration" type="number" min={1} step="any" defaultValue={d.duration} className={inputCls} />
      </label>
      <label className="space-y-1">
        <span className="text-xs text-gray-400">&nbsp;</span>
        <select name="unit" defaultValue={d.unit} className={inputCls}>
          <option value="minutes">minutes</option>
          <option value="hours">hours</option>
          <option value="days">days</option>
        </select>
      </label>
      <label className="space-y-1">
        <span className="text-xs text-gray-400">Selling price</span>
        <input name="price" type="number" min={0} step="0.01" defaultValue={plan?.price ?? ''} className={inputCls} placeholder="0.00" />
      </label>
      <div />
      <label className="space-y-1">
        <span className="text-xs text-gray-400">Data allowance (empty = unlimited)</span>
        <input name="data" type="number" min={0} step="any" defaultValue={gb?.v ?? ''} className={inputCls} />
      </label>
      <label className="space-y-1">
        <span className="text-xs text-gray-400">&nbsp;</span>
        <select name="data_unit" defaultValue={gb?.u ?? 'GB'} className={inputCls}>
          <option value="GB">GB</option>
          <option value="MB">MB</option>
        </select>
      </label>
      <label className="space-y-1">
        <span className="text-xs text-gray-400">Download speed (Mbps)</span>
        <input name="down" type="number" min={0} step="any" defaultValue={plan?.down ?? ''} className={inputCls} />
      </label>
      <label className="space-y-1">
        <span className="text-xs text-gray-400">Upload speed (Mbps)</span>
        <input name="up" type="number" min={0} step="any" defaultValue={plan?.up ?? ''} className={inputCls} />
      </label>
      <div className="flex gap-2 sm:col-span-2">
        <button type="submit" disabled={pending} className={btn}>{pending ? 'Saving…' : 'Save plan'}</button>
        {plan ? <button type="button" className={small} onClick={onDone}>Cancel</button> : null}
      </div>
      <p className="text-xs text-gray-500 sm:col-span-6">Time starts when the customer first signs in, even if they disconnect.</p>
      <div className="sm:col-span-6"><Message state={state} /></div>
    </form>
  )
}

export function PlanItem({ plan, summary }: { plan: PlanRow; summary: string }) {
  const [editing, setEditing] = useState(false)
  const [pending, start] = useTransition()
  const [msg, setMsg] = useState<string | null>(null)
  if (editing) return <li className="px-4 py-4"><PlanForm plan={plan} onDone={() => setEditing(false)} /></li>
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
      <div>
        <p className="text-sm font-semibold text-white">{plan.name}</p>
        <p className="text-xs text-gray-400">{summary}</p>
        {msg ? <p className="mt-1 text-xs text-red-400">{msg}</p> : null}
      </div>
      <div className="flex gap-2">
        <button type="button" className={small} onClick={() => setEditing(true)}>Edit</button>
        <button
          type="button"
          className={small}
          disabled={pending}
          onClick={() => {
            if (!window.confirm('Archive ' + plan.name + '? It stops being offered. Codes already made from it keep working.')) return
            start(async () => {
              const res = await archiveHotspotPlan(plan.id)
              if (!res.ok) setMsg(res.error)
            })
          }}
        >
          Archive
        </button>
      </div>
    </li>
  )
}

export function VoidBatchButton({ batchId, valid }: { batchId: number; valid: number }) {
  const [pending, start] = useTransition()
  const [msg, setMsg] = useState<HotspotResult | null>(null)
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button
        type="button"
        className={small}
        disabled={pending}
        onClick={() => {
          if (!window.confirm('Cancel this batch? ' + valid + ' code' + (valid === 1 ? '' : 's') + ' that still work will stop working. This cannot be undone.')) return
          start(async () => setMsg(await voidVoucherBatch(batchId)))
        }}
      >
        {pending ? 'Cancelling…' : 'Cancel batch'}
      </button>
      <Message state={msg} />
    </span>
  )
}

export function VoidCodeButton({ code }: { code: string }) {
  const [pending, start] = useTransition()
  const [msg, setMsg] = useState<string | null>(null)
  return (
    <span className="inline-flex items-center gap-2">
      <button
        type="button"
        className="text-xs text-gray-400 hover:text-red-400 disabled:opacity-50"
        disabled={pending}
        onClick={() => {
          if (!window.confirm('Cancel code ' + code + '? It stops working and this cannot be undone.')) return
          start(async () => {
            const res = await voidVoucher(code)
            setMsg(res.ok ? null : res.error)
          })
        }}
      >
        Cancel
      </button>
      {msg ? <span className="text-xs text-red-400">{msg}</span> : null}
    </span>
  )
}

export function PrintButton({ href }: { href: string }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className={small}>
      <Printer className="h-3.5 w-3.5" aria-hidden /> Print unused
    </a>
  )
}

export function RouterHotspot({ routers }: { routers: { id: number; name: string }[] }) {
  const [tunnelId, setTunnelId] = useState<number | null>(routers[0]?.id ?? null)
  const [view, setView] = useState<HotspotRouterView | null>(null)
  const [port, setPort] = useState('')
  const [gateway, setGateway] = useState('10.5.0.1/24')
  const [msg, setMsg] = useState<HotspotResult | null>(null)
  const [pending, start] = useTransition()

  const load = (id: number) =>
    start(async () => {
      setView(null)
      const v = await loadHotspotRouter(id)
      setView(v)
      if (v.ok) setPort(v.ports.find((p) => !p.busy)?.name ?? '')
    })

  useEffect(() => {
    if (tunnelId) load(tunnelId)
  }, [tunnelId])

  if (routers.length === 0) {
    return (
      <p className="text-sm text-gray-400">
        No connected routers found. Connect one first, under{' '}
        <a href="/dashboard/settings/tunnels" className="text-amber-400 hover:underline">Router Tunnels</a>.
      </p>
    )
  }

  const run = (on: boolean) =>
    start(async () => {
      setMsg(null)
      const res = await setHotspotRouter({ tunnelId: tunnelId!, on, port, gateway })
      setMsg(res)
      if (res.ok && tunnelId) {
        const v = await loadHotspotRouter(tunnelId)
        setView(v)
      }
    })

  return (
    <div className="space-y-4">
      <label className="block max-w-sm space-y-1">
        <span className="text-xs text-gray-400">Router</span>
        <select className={inputCls} value={tunnelId ?? ''} onChange={(e) => { setMsg(null); setTunnelId(Number(e.target.value)) }}>
          {routers.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
      </label>

      {!view ? <p className="text-sm text-gray-400">Checking the router…</p> : null}
      {view && !view.ok ? <p className="text-sm text-red-400">{view.error}</p> : null}

      {view?.ok && view.on ? (
        <div className="space-y-3 rounded-lg border border-green-900/60 bg-green-950/30 p-4">
          <p className="text-sm text-green-300">
            Hotspot is on, on <strong>{view.port}</strong>{view.address ? ' (' + view.address + ')' : ''}.
          </p>
          <button
            type="button"
            className={small}
            disabled={pending}
            onClick={() => {
              if (window.confirm('Turn the hotspot off? Everyone signed in on it goes offline.')) run(false)
            }}
          >
            {pending ? 'Working…' : 'Turn off hotspot'}
          </button>
        </div>
      ) : null}

      {view?.ok && !view.on ? (
        <div className="space-y-3">
          <fieldset className="space-y-2">
            <legend className="text-xs text-gray-400">Customer connection port: the port connected to your public Wi-Fi equipment</legend>
            {view.ports.length === 0 ? <p className="text-sm text-gray-400">No free port on this router. Every port already has customers or an address.</p> : null}
            <div className="grid gap-2 sm:grid-cols-2">
              {view.ports.map((p) => (
                <label
                  key={p.name}
                  className={'flex items-start gap-2 rounded-lg border px-3 py-2 text-sm ' +
                    (p.busy ? 'border-gray-800 text-gray-600' : port === p.name ? 'border-amber-600 bg-amber-950/30 text-white' : 'border-gray-700 text-gray-200')}
                >
                  <input
                    type="radio"
                    name="port"
                    className="mt-0.5 accent-amber-500"
                    disabled={Boolean(p.busy)}
                    checked={port === p.name}
                    onChange={() => setPort(p.name)}
                  />
                  <span>
                    {p.name}
                    {p.busy ? <span className="block text-xs">In use: {p.busy}</span> : null}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          <details className="text-sm text-gray-400">
            <summary className="cursor-pointer">Hotspot address</summary>
            <input className={inputCls + ' mt-2 max-w-xs'} value={gateway} onChange={(e) => setGateway(e.target.value)} />
            <p className="mt-1 text-xs">Devices on the hotspot get addresses from this network.</p>
          </details>
          <button type="button" className={btn + ' min-h-11'} disabled={pending || !port} onClick={() => run(true)}>
            {pending ? 'Setting up the router…' : 'Turn on hotspot'}
          </button>
          <p className="text-xs text-gray-500">ISPMan sets up the router itself. Nothing already on the router is changed.</p>
        </div>
      ) : null}

      <Message state={msg} />
    </div>
  )
}
