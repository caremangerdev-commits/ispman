import { NextResponse } from 'next/server'

import { isEmail } from '@/lib/email'
import { createDemoGuest, demoCompany, demoLink } from '@/lib/demo'
import { createAdminClient } from '@/lib/supabase/admin'

/**
 * THE WEBSITE'S "TRY THE LIVE DEMO" BUTTON (owner, 22 Dec 2026).
 *
 * A visitor gives their name, company and a way to reach them, and gets a
 * guest login into the demo company (Northwind) that lasts LIFETIME_HOURS.
 * It is the same guest the operator's demo page makes (lib/demo.ts):
 * made-up customers, messages never sent, no real network behind it.
 *
 * PUBLIC BY NECESSITY (proxy.ts exempts it). What stands in for a session:
 * the hidden field bots fill, length caps, PER_IP_PER_DAY links per address,
 * and PER_HOUR links across all visitors. Each visitor is also emailed to the
 * platform inbox, so every one is a lead.
 */

const LIFETIME_HOURS = 2
const PER_IP_PER_DAY = 3
const PER_HOUR = 30

const TO = process.env.DEMO_REQUEST_TO || 'info@ispman.online'
const ORIGINS = new Set(['https://ispman.online', 'https://www.ispman.online'])
const SIZES = new Set(['Under 150', '151 – 500', '501 – 1,500', 'More than 1,500'])
const NETWORKS = new Set(['Wireless', 'Fibre', 'Both'])

function cors(origin: string | null): Record<string, string> {
  return origin && ORIGINS.has(origin)
    ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', Vary: 'Origin' }
    : {}
}

export async function OPTIONS(req: Request) {
  return new NextResponse(null, { status: 204, headers: cors(req.headers.get('origin')) })
}

const clean = (v: unknown, max: number) => String(v ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, max)
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string)

async function tellInbox(rows: [string, string][], subject: string, replyTo: string | null) {
  const key = process.env.RESEND_API_KEY
  const domain = process.env.EMAIL_FROM_DOMAIN
  if (!key || !domain) return
  const text = rows.map(([k, v]) => k + ': ' + v).join('\n')
  const html =
    '<table cellpadding="6" style="font-family:Arial,sans-serif;font-size:14px">' +
    rows.map(([k, v]) => '<tr><td style="color:#6B7A93">' + esc(k) + '</td><td><b>' + esc(v) + '</b></td></tr>').join('') +
    '</table>'
  try {
    await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: 'ISPMan website <notifications@' + domain + '>',
        to: [TO],
        ...(replyTo ? { reply_to: replyTo } : {}),
        subject,
        text,
        html,
      }),
      signal: AbortSignal.timeout(10_000),
    })
  } catch (err) {
    console.error('[demo-start] could not email the inbox:', err instanceof Error ? err.message : err)
  }
}

export async function POST(req: Request) {
  const headers = cors(req.headers.get('origin'))
  const fail = (error: string, status = 400) => NextResponse.json({ ok: false, error }, { status, headers })

  let body: Record<string, unknown> = {}
  try {
    body = (await req.json()) as Record<string, unknown>
  } catch {
    return fail('Please fill in the form.')
  }

  // The hidden field: a person never sees it, so anything in it is a bot.
  if (clean(body.website, 200)) return fail('Please try again.')

  const name = clean(body.name, 120)
  const company = clean(body.company, 160)
  const contact = clean(body.contact, 200)
  const size = clean(body.size, 40)
  const network = clean(body.network, 20)
  const email = contact.includes('@') ? contact.toLowerCase() : ''
  const phone = email ? '' : contact

  if (!name || !company) return fail('Please give your name and company.')
  if (!contact) return fail('Please give a phone, WhatsApp or email.')
  if (email && !isEmail(email)) return fail('That email address does not look right.')
  if (phone && phone.replace(/\D/g, '').length < 7) return fail('That phone number looks too short.')

  const ip = (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() || 'unknown'
  const admin = createAdminClient()
  const dayAgo = new Date(Date.now() - 86_400_000).toISOString()
  const hourAgo = new Date(Date.now() - 3_600_000).toISOString()
  const [{ count: fromIp }, { count: lastHour }] = await Promise.all([
    admin.from('demo_access').select('id', { count: 'exact', head: true }).eq('source', 'website').eq('client_ip', ip).gte('created_at', dayAgo),
    admin.from('demo_access').select('id', { count: 'exact', head: true }).eq('source', 'website').gte('created_at', hourAgo),
  ])
  if ((fromIp ?? 0) >= PER_IP_PER_DAY) return fail('You have already started a few demos today. Book a demo and we will send you a longer link.', 429)
  if ((lastHour ?? 0) >= PER_HOUR) return fail('The demo is busy right now. Please try again in a little while, or book a demo.', 429)

  const demo = await demoCompany()
  if (!demo) return fail('The demo is not available right now. Please book a demo instead.', 503)

  const made = await createDemoGuest({
    companyId: demo.id,
    name,
    business: company,
    email: email || null,
    phone: phone || null,
    expiresAt: new Date(Date.now() + LIFETIME_HOURS * 3_600_000).toISOString(),
    source: 'website',
    clientIp: ip,
  })
  if (!made.ok) {
    console.error('[demo-start] could not make a guest:', made.error)
    return fail('The demo could not start. Please book a demo instead.', 500)
  }

  await tellInbox(
    [
      ['Name', name],
      ['Company', company],
      ['Phone / WhatsApp / email', contact],
      ['Customers', SIZES.has(size) ? size : '—'],
      ['Network', NETWORKS.has(network) ? network : '—'],
      ['Demo', LIFETIME_HOURS + ' hours from now'],
    ],
    'Live demo started: ' + company,
    email || null,
  )

  console.log('[demo-start] guest', made.id, 'for', company)
  return NextResponse.json({ ok: true, link: demoLink(made.token) }, { headers })
}
