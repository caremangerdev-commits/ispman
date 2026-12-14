'use client'

import { FileText, Printer, ScrollText, Receipt, BookOpen } from 'lucide-react'
import Link from 'next/link'
import { useMemo, useState } from 'react'

import { SendBillButton } from '@/components/customers/SendBillButton'
import { formatCurrency } from '@/lib/format'

/**
 * The Billing tab: the payment totals, the bill documents, and every payment,
 * filterable by date and shown a page at a time.
 *
 * FORMATTED ON THE SERVER. Dates arrive already in the company's time zone and
 * amounts in its currency, so this component only filters and pages; it never
 * re-reads a date in the browser's zone.
 */

export type PaymentRow = {
  id: number
  /** YYYY-MM-DD in the company's zone, for the date filter. */
  ymd: string
  date: string
  amount: number
  amountLabel: string
  months: number | null
  type: string
  agent: string | null
  notes: string | null
  /** "card fee J$100, charged J$3,600", when a card fee was added. */
  fee: string | null
}

const PER_PAGE = 15

function DocButton({ href, icon: Icon, children }: { href: string; icon: React.ElementType; children: React.ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-1.5 rounded-lg border border-gray-800 bg-gray-900 px-3 py-1.5 text-xs font-semibold text-gray-300 transition hover:bg-gray-800"
    >
      <Icon className="h-3.5 w-3.5" aria-hidden />
      {children}
    </a>
  )
}

export function PaymentHistory({
  customerId, customerName, payments, totalLabel, lastLabel, lastDate = null, canRecord = false, symbol,
}: {
  /** When the last payment was made, shown under its amount. */
  lastDate?: string | null
  /** Offers Record payment in the empty list. */
  canRecord?: boolean
  symbol: string
  customerId: number
  customerName: string
  payments: PaymentRow[]
  totalLabel: string
  lastLabel: string | null
}) {
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [page, setPage] = useState(0)

  const shown = useMemo(
    () => payments.filter((p) => (!from || p.ymd >= from) && (!to || p.ymd <= to)),
    [payments, from, to]
  )
  const pages = Math.max(1, Math.ceil(shown.length / PER_PAGE))
  const at = Math.min(page, pages - 1)
  const slice = shown.slice(at * PER_PAGE, at * PER_PAGE + PER_PAGE)
  const filtered = Boolean(from || to)
  const shownTotal = shown.reduce((s, p) => s + p.amount, 0)

  const base = '/api/customers/' + customerId + '/bill'
  const dateInput =
    'rounded-lg border border-gray-800 bg-gray-900 px-2 py-1 text-xs text-gray-200 focus:border-blue-500 focus:outline-none'

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-3 gap-3">
        {[
          { label: 'Total paid', value: totalLabel, sub: null },
          { label: 'Last payment', value: lastLabel ?? '—', sub: lastDate },
          { label: 'Payments received', value: String(payments.length), sub: null },
        ].map((m) => (
          <div key={m.label} className="rounded-xl border border-gray-800 bg-gray-900 px-4 py-3">
            <p className="text-xs font-medium text-gray-500">{m.label}</p>
            <p className="mt-1 truncate text-xl font-semibold tabular-nums text-white">{m.value}</p>
            {m.sub ? <p className="truncate text-xs text-gray-500">{m.sub}</p> : null}
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <DocButton href={base} icon={FileText}>Bill (PDF)</DocButton>
        <span className="inline-flex items-center rounded-lg border border-gray-800 bg-gray-900 px-3 py-1.5 text-xs font-semibold">
          <SendBillButton customerId={customerId} customerName={customerName} />
        </span>
        <DocButton href={base + '?template=statement'} icon={ScrollText}>Statement</DocButton>
        <DocButton href={base + '?template=ledger'} icon={BookOpen}>Ledger</DocButton>
        {payments.length ? (
          <DocButton href={base + '?template=receipt'} icon={Receipt}>Receipt</DocButton>
        ) : (
          <span
            title="There is no payment to put on a receipt yet."
            className="inline-flex cursor-not-allowed items-center gap-1.5 rounded-lg border border-gray-800 bg-gray-900 px-3 py-1.5 text-xs font-semibold text-gray-600"
          >
            <Receipt className="h-3.5 w-3.5" aria-hidden />
            Receipt
          </span>
        )}
      </div>

      <section className="overflow-hidden rounded-xl border border-gray-800 bg-gray-900">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-800 px-4 py-3">
          <h2 className="text-sm font-semibold text-white">Payment history</h2>
          <div className="flex flex-wrap items-center gap-2 text-xs text-gray-500">
            {[
              { label: 'Last 30 days', days: 30 },
              { label: 'Last 90 days', days: 90 },
              { label: 'This year', days: -1 },
            ].map((r) => {
              const today = new Date()
              const ymd = (d: Date) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0')
              const start = r.days < 0 ? today.getFullYear() + '-01-01' : ymd(new Date(today.getTime() - r.days * 86_400_000))
              const on = from === start && !to
              return (
                <button
                  key={r.label}
                  type="button"
                  onClick={() => { setFrom(on ? '' : start); setTo(''); setPage(0) }}
                  className={'rounded-md px-2 py-1 font-medium transition ' + (on ? 'bg-blue-600 text-[#ffffff]' : 'bg-gray-800 text-gray-300 hover:bg-gray-700')}
                >
                  {r.label}
                </button>
              )
            })}
            <label className="flex items-center gap-1.5">
              From
              <input type="date" value={from} onChange={(e) => { setFrom(e.target.value); setPage(0) }} className={dateInput} />
            </label>
            <label className="flex items-center gap-1.5">
              To
              <input type="date" value={to} onChange={(e) => { setTo(e.target.value); setPage(0) }} className={dateInput} />
            </label>
            {filtered ? (
              <button type="button" onClick={() => { setFrom(''); setTo(''); setPage(0) }} className="font-medium text-blue-400 hover:text-blue-300">
                Clear
              </button>
            ) : null}
          </div>
        </header>

        {shown.length === 0 ? (
          <div className="px-5 py-10 text-center">
            <p className="text-sm text-gray-500">
              {payments.length === 0 ? 'No payments recorded for this customer yet.' : 'No payments between those dates.'}
            </p>
            {payments.length === 0 && canRecord ? (
              <Link
                href={'/dashboard/payments/new?customer=' + customerId}
                className="mt-3 inline-flex items-center rounded-lg bg-green-600 px-3.5 py-1.5 text-xs font-semibold text-[#ffffff] transition hover:bg-green-500"
              >
                Record payment
              </Link>
            ) : null}
          </div>
        ) : (
          <>
            {/* Phone: rows of prose, date and amount first. */}
            <ul className="divide-y divide-gray-800 lg:hidden">
              {slice.map((p) => (
                <li key={p.id} className="px-4 py-3">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="text-sm text-gray-300">{p.date}</span>
                    <span className="font-semibold tabular-nums text-gray-100">{p.amountLabel}</span>
                  </div>
                  {p.fee ? <div className="mt-0.5 text-right text-xs tabular-nums text-gray-500">{p.fee}</div> : null}
                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-gray-500">
                    <span className="rounded bg-gray-800 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-gray-300">{p.type}</span>
                    {p.months ? <span>{p.months} mo</span> : null}
                    <span>{p.agent ?? '—'}</span>
                    <Link href={'/dashboard/payments/' + p.id} className="ml-auto font-medium text-blue-400">View</Link>
                  </div>
                  {p.notes ? <p className="mt-1 text-xs leading-snug text-gray-500">{p.notes}</p> : null}
                </li>
              ))}
            </ul>

            <div className="hidden overflow-x-auto lg:block">
              <table className="w-full min-w-[760px] text-left text-sm">
                <thead>
                  <tr className="border-b border-gray-800 text-xs text-gray-500">
                    <th scope="col" className="px-4 py-2.5 font-medium">Date</th>
                    <th scope="col" className="px-4 py-2.5 text-right font-medium">Amount</th>
                    <th scope="col" className="px-4 py-2.5 text-right font-medium">Months</th>
                    <th scope="col" className="px-4 py-2.5 font-medium">Type</th>
                    <th scope="col" className="px-4 py-2.5 font-medium">Agent</th>
                    <th scope="col" className="px-4 py-2.5 font-medium">Notes</th>
                    <th scope="col" className="px-4 py-2.5"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-800">
                  {slice.map((p) => (
                    <tr key={p.id} className="h-11 transition hover:bg-gray-800/40">
                      <td className="px-4 py-2 text-gray-300">{p.date}</td>
                      <td className="px-4 py-2 text-right font-medium tabular-nums text-gray-100">
                        {p.amountLabel}
                        {p.fee ? <span className="block text-[11px] font-normal text-gray-500">{p.fee}</span> : null}
                      </td>
                      <td className="px-4 py-2 text-right tabular-nums text-gray-400">{p.months ?? '—'}</td>
                      <td className="px-4 py-2">
                        <span className="rounded bg-gray-800 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-gray-300">{p.type}</span>
                      </td>
                      <td className="px-4 py-2 text-gray-400">{p.agent ?? '—'}</td>
                      <td className="px-4 py-2 text-gray-500">{p.notes ?? '—'}</td>
                      <td className="px-4 py-2 text-right">
                        <Link href={'/dashboard/payments/' + p.id} className="inline-flex items-center gap-1 text-xs font-medium text-blue-400 hover:text-blue-300">
                          <Printer className="h-3.5 w-3.5" aria-hidden />
                          View
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-gray-800 px-4 py-3 text-xs text-gray-500">
              <span>
                {filtered ? shown.length + ' of ' + payments.length + ' payments · ' : ''}
                Total {filtered ? 'shown' : 'paid'}{' '}
                <b className="font-semibold tabular-nums text-white">
                  {filtered ? formatCurrency(shownTotal, symbol) : totalLabel}
                </b>
              </span>
              {pages > 1 ? (
                <span className="flex items-center gap-2">
                  <button type="button" disabled={at === 0} onClick={() => setPage(at - 1)} className="rounded-md border border-gray-800 px-2 py-1 disabled:opacity-40">
                    Previous
                  </button>
                  Page {at + 1} of {pages}
                  <button type="button" disabled={at >= pages - 1} onClick={() => setPage(at + 1)} className="rounded-md border border-gray-800 px-2 py-1 disabled:opacity-40">
                    Next
                  </button>
                </span>
              ) : null}
            </div>
          </>
        )}
      </section>
    </div>
  )
}
