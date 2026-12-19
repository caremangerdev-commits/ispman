import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { AutoPrint } from '@/components/hotspot/AutoPrint'
import { companySymbol } from '@/lib/data/currency'
import { formatCurrency } from '@/lib/format'
import { batchVouchers, dataLabel, durationLabel, getBatch, speedLabel } from '@/lib/hotspot/data'
import { voucherStates } from '@/lib/hotspot/radius'
import { requirePermission } from '@/lib/session'

export const metadata: Metadata = { title: 'Print codes · ISPMan' }
export const dynamic = 'force-dynamic'

/**
 * A sheet of cut-out cards, one per code, black on white so it prints on any
 * printer. Opened in its own tab; the print dialog opens by itself.
 */
export default async function PrintCodes({ params }: PageProps<'/hotspot-print/[id]'>) {
  const { company } = await requirePermission('record_payment')
  const { id } = await params
  const batch = await getBatch(company.id, Number(id))
  if (!batch || batch.voided) notFound()
  const [vouchers, symbol] = await Promise.all([batchVouchers(company.id, batch.id), companySymbol(company.id)])
  // Unused codes only: a code already signed in with has been sold.
  const states = await voucherStates(vouchers.map((v) => v.code)).catch(() => new Map())
  const live = vouchers.filter((v) => !v.voided && !states.get(v.code)?.firstUsedAt && !states.get(v.code)?.voided)
  const sub = [dataLabel(batch.dataMb), speedLabel(batch.speedDownMbps, batch.speedUpMbps)].filter(Boolean).join(' · ')

  return (
    <div className="min-h-screen bg-white p-6 text-black print:p-0">
      <style>{'@media print { @page { margin: 10mm } }'}</style>
      <AutoPrint />
      {live.length === 0 ? <p>Every code in this batch has been used or cancelled.</p> : null}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 print:grid-cols-3">
        {live.map((v) => (
          <div key={v.id} className="break-inside-avoid rounded border border-dashed border-gray-500 p-3 text-center">
            <p className="text-sm font-semibold">{company.name}</p>
            <p className="text-xs">{batch.planName} · {formatCurrency(batch.price, symbol)}</p>
            <p className="mt-2 text-[10px] uppercase">Your access code</p>
            <p className="mb-2 font-mono text-2xl font-bold tracking-widest">{v.code}</p>
            <p className="text-[10px]">Connect to the {company.name} Wi-Fi and enter your code.</p>
            <p className="text-[10px]">Valid for {durationLabel(batch.minutes)} from first sign-in.{sub ? ' ' + sub + '.' : ''}</p>
          </div>
        ))}
      </div>
    </div>
  )
}
