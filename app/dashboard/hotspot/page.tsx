import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'

import { MakeBatchForm } from '@/components/hotspot/HotspotForms'
import { companySymbol } from '@/lib/data/currency'
import { formatCurrency } from '@/lib/format'
import { dataLabel, findVoucher, nowMs, listBatches, listPlans } from '@/lib/hotspot/data'
import { voucherStates } from '@/lib/hotspot/radius'
import { radiusConfigured } from '@/lib/radius-db'
import { requirePermission } from '@/lib/session'
import { tenantClient } from '@/lib/supabase/tenant'

export const metadata: Metadata = { title: 'Hotspot vouchers · ISPMan' }
export const dynamic = 'force-dynamic'

const day = (iso: string) =>
  new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/Jamaica' })

export default async function VouchersPage({ searchParams }: PageProps<'/dashboard/hotspot'>) {
  const { company } = await requirePermission('record_payment')
  const sp = await searchParams
  const q = (Array.isArray(sp.code) ? sp.code[0] : sp.code)?.trim() ?? ''
  let notFound = false
  if (q) {
    const hit = await findVoucher(company.id, q)
    if (hit) redirect('/dashboard/hotspot/batches/' + hit.batchId + '?code=' + encodeURIComponent(q.toLowerCase()))
    notFound = true
  }

  const [plans, batches, symbol] = await Promise.all([
    listPlans(company.id),
    listBatches(company.id),
    companySymbol(company.id),
  ])

  // Used / unused per batch, from the sign-in server.
  const counts = new Map<number, { used: number; live: number }>()
  if (batches.length && radiusConfigured()) {
    const { data } = await tenantClient()
      .from('hotspot_vouchers')
      .select('code, batch_id')
      .eq('company_id', company.id)
      .in('batch_id', batches.map((b) => b.id))
    const rows = (data ?? []) as { code: string; batch_id: number }[]
    const states = await voucherStates(rows.map((r) => r.code)).catch(() => new Map())
    const now = nowMs()
    for (const r of rows) {
      const s = states.get(r.code)
      const c = counts.get(r.batch_id) ?? { used: 0, live: 0 }
      if (s?.firstUsedAt) {
        c.used++
        if (!s.voided && s.expiresAt && s.expiresAt > now) c.live++
      }
      counts.set(r.batch_id, c)
    }
  }

  const totals = { unused: 0, live: 0, done: 0 }
  for (const b of batches) {
    if (b.voided) continue
    const c = counts.get(b.id) ?? { used: 0, live: 0 }
    totals.unused += b.quantity - c.used
    totals.live += c.live
    totals.done += c.used - c.live
  }

  return (
    <div className="space-y-5">
      <section className="rounded-xl border border-gray-800 bg-gray-900 p-5">
        <h2 className="mb-4 text-sm font-semibold text-white">Create vouchers</h2>
        <MakeBatchForm
          symbol={symbol}
          plans={plans.map((p) => ({
            id: p.id,
            price: p.price,
            label: p.name + ' · ' + formatCurrency(p.price, symbol) + (dataLabel(p.dataMb) ? ' · ' + dataLabel(p.dataMb) : ''),
          }))}
        />
      </section>

      {batches.length ? (
        <div className="grid grid-cols-3 gap-3">
          {[
            ['Unused', totals.unused, 'text-white'],
            ['In use', totals.live, 'text-green-400'],
            ['Expired', totals.done, 'text-gray-400'],
          ].map(([label, n, cls]) => (
            <div key={label as string} className="rounded-xl border border-gray-800 bg-gray-900 px-4 py-3">
              <p className={'text-2xl font-semibold ' + cls}>{n}</p>
              <p className="text-xs text-gray-400">{label}</p>
            </div>
          ))}
        </div>
      ) : null}

      <form className="flex max-w-md gap-2" action="/dashboard/hotspot">
        <input
          name="code"
          defaultValue={q}
          placeholder="Find a voucher code"
          className="w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-sm text-white placeholder:text-gray-600 focus:border-amber-500 focus:outline-none"
        />
        <button className="rounded-lg bg-gray-800 px-3 py-2 text-sm font-semibold text-gray-200 hover:bg-gray-700">Find</button>
      </form>
      {notFound ? <p className="text-sm text-red-400">No voucher {q} was found.</p> : null}

      <section className="rounded-xl border border-gray-800 bg-gray-900">
        <h2 className="border-b border-gray-800 px-4 py-3 text-sm font-semibold text-white">Batches</h2>
        {batches.length === 0 ? (
          <p className="px-4 py-6 text-sm text-gray-400">No vouchers yet. Create your first batch to start selling Wi-Fi access.</p>
        ) : (
          <ul className="divide-y divide-gray-800">
            {batches.map((b) => {
              const c = counts.get(b.id) ?? { used: 0, live: 0 }
              return (
                <li key={b.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-white">
                      Batch #{b.id} · {b.planName}
                      {b.voided ? <span className="ml-2 text-xs font-semibold text-red-400">Cancelled</span> : null}
                    </p>
                    <p className="text-xs text-gray-400">
                      {day(b.createdAt)} · {b.quantity} vouchers{b.createdByName ? ' · ' + b.createdByName : ''}{b.note ? ' · ' + b.note : ''}
                    </p>
                    <p className="mt-1 text-xs">
                      <span className="text-white">{b.quantity - c.used} unused</span>
                      <span className="text-gray-600"> · </span>
                      <span className="text-green-400">{c.live} in use</span>
                      <span className="text-gray-600"> · </span>
                      <span className="text-gray-400">{c.used - c.live} expired</span>
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <Link href={'/dashboard/hotspot/batches/' + b.id} className="inline-flex min-h-9 items-center rounded-md bg-gray-800 px-3 text-xs font-semibold text-gray-200 hover:bg-gray-700">View vouchers</Link>
                    {!b.voided ? (
                      <a href={'/hotspot-print/' + b.id} target="_blank" rel="noreferrer" className="inline-flex min-h-9 items-center rounded-md bg-gray-800 px-3 text-xs font-semibold text-gray-200 hover:bg-gray-700">Print</a>
                    ) : null}
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </section>
      <p className="text-xs text-gray-500">A code’s time starts the first time it is used.</p>
    </div>
  )
}
