import type { Metadata } from 'next'

import { DemoAccessManager, type DemoRow } from '@/components/platform/DemoAccessManager'
import { DEMO_COLUMNS, demoCompany, demoIsLive, demoLink, demoResetState, type DemoAccess } from '@/lib/demo'
import { DemoDataControls } from '@/components/platform/DemoDataControls'
import { createAdminClient } from '@/lib/supabase/admin'

export const metadata: Metadata = { title: 'Demo access · ISPMan' }
export const dynamic = 'force-dynamic'

export default async function DemoAccessPage() {
  // Access is enforced by app/superadmin/layout.tsx and again in every action.
  const company = await demoCompany()
  const state = company ? await demoResetState(company.id).catch(() => ({ resetAt: null, savedAt: null })) : null
  const { data, error } = await createAdminClient()
    .from('demo_access')
    .select(DEMO_COLUMNS)
    .order('created_at', { ascending: false })
    .limit(200)

  const now = new Date()
  const rows: DemoRow[] = ((error ? [] : data ?? []) as unknown as DemoAccess[]).map((r) => ({
    id: r.id,
    name: r.name,
    business: r.business,
    email: r.contact_email,
    phone: r.contact_phone,
    link: demoLink(r.token),
    createdAt: r.created_at,
    expiresAt: r.expires_at,
    ended: Boolean(r.revoked_at),
    live: demoIsLive(r, now),
    lastOpenedAt: r.last_opened_at,
    opens: r.opened_count ?? 0,
  }))

  return (
    <div className="max-w-5xl space-y-5">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-white">Demo access</h1>
        <p className="mt-0.5 text-sm text-gray-500">
          Make a link that lets someone into {company?.name ?? 'the demo company'} as a manager. They open it on
          any phone or computer and are signed straight in, no password. It stops working on the end date, or
          when you end it. Messages are never sent from the demo company.
        </p>
      </div>
      {!company ? (
        <p className="rounded-xl border border-amber-900/50 bg-amber-950/30 px-4 py-3 text-sm text-amber-300">
          No demo company yet. Migration 0080 marks Northwind as the demo.
        </p>
      ) : (
        <>
          <DemoDataControls name={company.name} resetAt={state?.resetAt ?? null} savedAt={state?.savedAt ?? null} />
          <DemoAccessManager rows={rows} />
        </>
      )}
    </div>
  )
}
