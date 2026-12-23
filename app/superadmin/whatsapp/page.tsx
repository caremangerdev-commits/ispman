import type { Metadata } from 'next'

import { WhatsappSettings } from '@/components/platform/WhatsappSettings'
import { appOrigin } from '@/lib/demo'
import { createAdminClient } from '@/lib/supabase/admin'
import { waConfig } from '@/lib/whatsapp/config'

export const metadata: Metadata = { title: 'WhatsApp · ISPMan' }
export const dynamic = 'force-dynamic'

type Lead = {
  wa_id: string
  profile_name: string | null
  step: string
  business: string | null
  customers: string | null
  network: string | null
  olt: string | null
  mikrotik: string | null
  need: string | null
  completed_at: string | null
  updated_at: string
}

const when = (iso: string) =>
  new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/Jamaica' })

const STEP: Record<string, string> = {
  business: 'Asked business name',
  customers: 'Asked customers',
  network: 'Asked network',
  olt: 'Asked OLT',
  mikrotik: 'Asked MikroTik',
  need: 'Asked needs',
  done: 'Finished',
  stopped: 'Asked us to stop',
}

export default async function WhatsappPage() {
  // Access is enforced by app/superadmin/layout.tsx and again in every action.
  const admin = createAdminClient()
  const cfg = await waConfig()
  const [{ data: secrets }, { data: leads }, { data: lastIn }] = await Promise.all([
    admin.from('platform_secrets').select('key, hint, updated_at').in('key', ['wa_app_secret', 'wa_token']),
    admin.from('whatsapp_leads').select('*').order('updated_at', { ascending: false }).limit(100),
    admin.from('whatsapp_messages').select('created_at').eq('direction', 'in').order('created_at', { ascending: false }).limit(1),
  ])
  const saved = new Map(((secrets ?? []) as { key: string; hint: string | null; updated_at: string }[]).map((r) => [r.key, r]))
  const envSecret = Boolean(process.env.WA_APP_SECRET)
  const envToken = Boolean(process.env.WA_TOKEN)
  const rows = (leads ?? []) as Lead[]
  const lastMessage = (lastIn as { created_at: string }[] | null)?.[0]?.created_at ?? null

  return (
    <div className="max-w-5xl space-y-5">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-white">WhatsApp</h1>
        <p className="mt-0.5 text-sm text-gray-500">
          ISPMan&apos;s own number. When an internet provider messages it, they are asked a few questions one at a time,
          then sent a live demo link. Their answers are emailed to info@ispman.online and listed below.
        </p>
      </div>

      <section className="rounded-xl border border-gray-800 bg-gray-900 p-5">
        <h2 className="text-sm font-semibold text-white">Connection</h2>
        <dl className="mt-3 grid gap-x-6 gap-y-2 text-xs sm:grid-cols-2">
          <div><dt className="text-gray-500">Number ID</dt><dd className="font-mono text-gray-200">{cfg.phoneNumberId ?? 'Not set'}</dd></div>
          <div><dt className="text-gray-500">Last message received</dt><dd className="text-gray-200">{lastMessage ? when(lastMessage) : 'None yet'}</dd></div>
          <div><dt className="text-gray-500">Webhook address (for Meta)</dt><dd className="font-mono text-gray-200">{appOrigin()}/api/whatsapp/webhook</dd></div>
          <div><dt className="text-gray-500">Verify word (for Meta)</dt><dd className="font-mono text-gray-200">{cfg.verifyToken ?? 'Not set'}</dd></div>
        </dl>
        <div className="mt-4">
          <WhatsappSettings
            canSend={Boolean(cfg.phoneNumberId && cfg.token)}
            keys={[
              {
                key: 'wa_app_secret',
                label: 'App secret',
                help: 'Meta for Developers → ISPMan Messaging → App settings → Basic → App secret → Show. Copy it and paste it here.',
                hint: envSecret ? 'server' : saved.get('wa_app_secret')?.hint ?? null,
                savedAt: saved.get('wa_app_secret')?.updated_at ?? null,
              },
              {
                key: 'wa_token',
                label: 'Access token',
                help: 'From Meta Business settings → System users → Generate token (it never runs out). Copy it and paste it here.',
                hint: envToken ? 'server' : saved.get('wa_token')?.hint ?? null,
                savedAt: saved.get('wa_token')?.updated_at ?? null,
              },
            ]}
          />
        </div>
      </section>

      <section className="rounded-xl border border-gray-800 bg-gray-900">
        <h2 className="px-5 pt-5 text-sm font-semibold text-white">People who messaged ({rows.length})</h2>
        {rows.length === 0 ? (
          <p className="px-5 pb-5 pt-2 text-sm text-gray-500">No one yet.</p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-gray-800 text-gray-500">
                <tr>
                  {['WhatsApp', 'Business', 'Customers', 'Network', 'OLT', 'MikroTik', 'Needs', 'Where they are', 'Last message'].map((h) => (
                    <th key={h} className="px-3 py-2 font-medium first:pl-5">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-800 text-gray-300">
                {rows.map((l) => (
                  <tr key={l.wa_id}>
                    <td className="px-3 py-2 pl-5">
                      <a href={'https://wa.me/' + l.wa_id} target="_blank" rel="noreferrer" className="text-amber-400 hover:underline">+{l.wa_id}</a>
                      {l.profile_name ? <div className="text-gray-500">{l.profile_name}</div> : null}
                    </td>
                    <td className="px-3 py-2">{l.business ?? '—'}</td>
                    <td className="px-3 py-2">{l.customers ?? '—'}</td>
                    <td className="px-3 py-2">{l.network ?? '—'}</td>
                    <td className="px-3 py-2">{l.olt ?? '—'}</td>
                    <td className="px-3 py-2">{l.mikrotik ?? '—'}</td>
                    <td className="px-3 py-2">{l.need ?? '—'}</td>
                    <td className="px-3 py-2">{STEP[l.step] ?? l.step}</td>
                    <td className="px-3 py-2 whitespace-nowrap">{when(l.updated_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  )
}
