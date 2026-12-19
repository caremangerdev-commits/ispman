import type { Metadata } from 'next'

import { PlanForm, PlanItem } from '@/components/hotspot/HotspotForms'
import { companySymbol } from '@/lib/data/currency'
import { formatCurrency } from '@/lib/format'
import { dataLabel, durationLabel, listPlans, speedLabel } from '@/lib/hotspot/data'
import { requirePermission } from '@/lib/session'

export const metadata: Metadata = { title: 'Voucher plans · ISPMan' }
export const dynamic = 'force-dynamic'

export default async function PlansPage() {
  const { company } = await requirePermission('manage_company_settings')
  const [plans, symbol] = await Promise.all([listPlans(company.id), companySymbol(company.id)])

  return (
    <div className="space-y-5">
      <section className="rounded-xl border border-gray-800 bg-gray-900">
        <h2 className="border-b border-gray-800 px-4 py-3 text-sm font-semibold text-white">Plans</h2>
        {plans.length === 0 ? (
          <p className="px-4 py-6 text-sm text-gray-400">No plans yet. Add one below, like 1 Hour, 1 Day or 1 Week.</p>
        ) : (
          <ul className="divide-y divide-gray-800">
            {plans.map((p) => (
              <PlanItem
                key={p.id}
                plan={{ id: p.id, name: p.name, price: p.price, minutes: p.minutes, dataMb: p.dataMb, down: p.speedDownMbps, up: p.speedUpMbps }}
                summary={[
                  formatCurrency(p.price, symbol),
                  durationLabel(p.minutes) + ' from first use',
                  dataLabel(p.dataMb) ?? 'No data limit',
                  speedLabel(p.speedDownMbps, p.speedUpMbps) ?? 'No speed limit',
                ].join(' · ')}
              />
            ))}
          </ul>
        )}
      </section>

      <section className="rounded-xl border border-gray-800 bg-gray-900 p-5">
        <h2 className="mb-4 text-sm font-semibold text-white">Add a plan</h2>
        <PlanForm />
      </section>
    </div>
  )
}
