import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import { PrintButton, VoidBatchButton, VoidCodeButton } from '@/components/hotspot/HotspotForms'
import { companySymbol } from '@/lib/data/currency'
import { formatCurrency } from '@/lib/format'
import { batchVouchers, dataLabel, durationLabel, getBatch, nowMs, speedLabel } from '@/lib/hotspot/data'
import { voucherStates, type VoucherState } from '@/lib/hotspot/radius'
import { can } from '@/lib/permissions'
import { requirePermission } from '@/lib/session'

export const metadata: Metadata = { title: 'Hotspot codes · ISPMan' }
export const dynamic = 'force-dynamic'

const when = (ms: number) =>
  new Date(ms).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/Jamaica' })

function bytes(n: number): string {
  if (n >= 1024 ** 3) return (n / 1024 ** 3).toFixed(1) + ' GB'
  if (n >= 1024 ** 2) return Math.round(n / 1024 ** 2) + ' MB'
  return n > 0 ? Math.max(1, Math.round(n / 1024)) + ' KB' : '0'
}

function status(s: VoucherState | undefined, voided: boolean, now: number): { label: string; cls: string } {
  if (voided || s?.voided) return { label: 'Cancelled', cls: 'text-red-400' }
  if (!s?.firstUsedAt) return { label: 'Unused', cls: 'text-gray-300' }
  if (s.expiresAt && s.expiresAt <= now) return { label: 'Expired', cls: 'text-gray-500' }
  if (s.dataBytes && s.bytesUsed >= s.dataBytes) return { label: 'Data used up', cls: 'text-gray-500' }
  return { label: s.online ? 'In use · online' : 'In use', cls: 'text-green-400' }
}

export default async function BatchPage({ params, searchParams }: PageProps<'/dashboard/hotspot/batches/[id]'>) {
  const { company, profile } = await requirePermission('record_payment')
  const { id } = await params
  const sp = await searchParams
  const highlight = (Array.isArray(sp.code) ? sp.code[0] : sp.code) ?? ''
  const batch = await getBatch(company.id, Number(id))
  if (!batch) notFound()

  const [vouchers, symbol] = await Promise.all([batchVouchers(company.id, batch.id), companySymbol(company.id)])
  const states = await voucherStates(vouchers.map((v) => v.code)).catch(() => new Map<string, VoucherState>())
  const now = nowMs()
  const mayCancel = can(profile.role, 'manage_company_settings')
  const facts = [
    'Valid for ' + durationLabel(batch.minutes) + ' from first sign-in',
    dataLabel(batch.dataMb),
    speedLabel(batch.speedDownMbps, batch.speedUpMbps),
    formatCurrency(batch.price, symbol) + ' each',
  ].filter(Boolean).join(' · ')

  return (
    <div className="space-y-4">
      <Link href="/dashboard/hotspot" className="text-sm text-gray-400 hover:text-gray-200">← All batches</Link>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-white">
            {batch.quantity} × {batch.planName}
            {batch.voided ? <span className="ml-2 text-sm font-semibold text-red-400">Cancelled</span> : null}
          </h2>
          <p className="text-sm text-gray-400">{facts}</p>
          {batch.note ? <p className="text-sm text-gray-400">{batch.note}</p> : null}
        </div>
        <div className="flex flex-wrap gap-2">
          {!batch.voided ? <PrintButton href={'/hotspot-print/' + batch.id} /> : null}
          {!batch.voided && mayCancel ? <VoidBatchButton batchId={batch.id} valid={vouchers.filter((v) => { const st = status(states.get(v.code), v.voided, now).label; return st === 'Unused' || st.startsWith('In use') }).length} /> : null}
        </div>
      </div>

      <div className="overflow-x-auto rounded-xl border border-gray-800 bg-gray-900">
        <table className="w-full text-sm">
          <thead className="border-b border-gray-800 text-left text-xs text-gray-400">
            <tr>
              <th className="px-4 py-2 font-medium">Code</th>
              <th className="px-4 py-2 font-medium">Status</th>
              <th className="hidden px-4 py-2 font-medium sm:table-cell">First sign-in</th>
              <th className="hidden px-4 py-2 font-medium sm:table-cell">Expires</th>
              <th className="px-4 py-2 font-medium">Data used</th>
              {mayCancel ? <th className="px-4 py-2" /> : null}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-800">
            {vouchers.map((v) => {
              const s = states.get(v.code)
              const st = status(s, v.voided, now)
              return (
                <tr key={v.id} className={v.code === highlight ? 'bg-amber-950/30' : ''}>
                  <td className="px-4 py-2 font-mono text-white">{v.code}</td>
                  <td className={'px-4 py-2 font-medium ' + st.cls}>{st.label}</td>
                  <td className="hidden px-4 py-2 text-gray-300 sm:table-cell">{s?.firstUsedAt ? when(s.firstUsedAt) : '—'}</td>
                  <td className="hidden px-4 py-2 text-gray-300 sm:table-cell">{s?.expiresAt ? when(s.expiresAt) : '—'}</td>
                  <td className="px-4 py-2 text-gray-300">
                    {s ? bytes(s.bytesUsed) : '—'}{s?.dataBytes ? ' of ' + bytes(s.dataBytes) : ''}
                  </td>
                  {mayCancel ? (
                    <td className="px-4 py-2 text-right">
                      {st.label !== 'Cancelled' && st.label !== 'Expired' && st.label !== 'Data used up' ? <VoidCodeButton code={v.code} /> : null}
                    </td>
                  ) : null}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}
