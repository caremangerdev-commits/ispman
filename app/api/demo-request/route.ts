import { NextResponse } from 'next/server'

import { isEmail } from '@/lib/email'

/**
 * The "Book a demo" form on the public website (ispman.online).
 *
 * EMAILED, NOT STORED. Each request goes to the platform inbox, with the
 * person's own address as Reply-To so answering is one click. Nothing is
 * written to the database: there is no platform-level table for leads yet,
 * and an inbox is where these are already handled.
 *
 * PUBLIC BY NECESSITY (proxy.ts exempts it): the visitor has no session. What
 * stands in for one is a hidden field a person never fills (bots do), a cap on
 * lengths, and a small per-address limit in memory.
 */

const TO = process.env.DEMO_REQUEST_TO || 'info@ispman.online'
const ORIGINS = new Set(['https://ispman.online', 'https://www.ispman.online'])
const SIZES = new Set(['Under 150', '151 – 500', '501 – 1,500', 'More than 1,500'])
const NETWORKS = new Set(['Wireless', 'Fibre', 'Both'])

const recent = new Map<string, number[]>()
function tooMany(ip: string): boolean {
  const now = Date.now()
  const list = (recent.get(ip) ?? []).filter((t) => now - t < 3_600_000)
  list.push(now)
  recent.set(ip, list)
  return list.length > 5
}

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

export async function POST(req: Request) {
  const headers = cors(req.headers.get('origin'))
  let body: Record<string, unknown> = {}
  try {
    body = (await req.json()) as Record<string, unknown>
  } catch {
    return NextResponse.json({ ok: false, error: 'Please fill in the form.' }, { status: 400, headers })
  }

  // The hidden field: a person never sees it, so anything in it is a bot.
  if (clean(body.website, 200)) return NextResponse.json({ ok: true }, { headers })

  const name = clean(body.name, 120)
  const company = clean(body.company, 160)
  const email = clean(body.email, 200).toLowerCase()
  const phone = clean(body.phone, 60)
  const size = clean(body.size, 40)
  const network = clean(body.network, 20)
  const message = String(body.message ?? '').trim().slice(0, 2000)

  if (!name || !company) return NextResponse.json({ ok: false, error: 'Please give your name and company.' }, { status: 400, headers })
  if (!isEmail(email) && !phone) {
    return NextResponse.json({ ok: false, error: 'Please give an email address or a phone number.' }, { status: 400, headers })
  }
  if (email && !isEmail(email)) return NextResponse.json({ ok: false, error: 'That email address does not look right.' }, { status: 400, headers })

  const ip = (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() || 'unknown'
  if (tooMany(ip)) {
    return NextResponse.json({ ok: false, error: 'Too many requests. Please email info@ispman.online instead.' }, { status: 429, headers })
  }

  const key = process.env.RESEND_API_KEY
  const domain = process.env.EMAIL_FROM_DOMAIN
  if (!key || !domain) {
    console.error('[demo-request] no email provider configured; request from', company, email || phone)
    return NextResponse.json({ ok: false, error: 'The form is not working right now. Please email info@ispman.online.' }, { status: 503, headers })
  }

  const rows: [string, string][] = [
    ['Name', name],
    ['Company', company],
    ['Email', email || '—'],
    ['Phone / WhatsApp', phone || '—'],
    ['Customers', SIZES.has(size) ? size : '—'],
    ['Network', NETWORKS.has(network) ? network : '—'],
  ]
  const text = rows.map(([k, v]) => k + ': ' + v).join('\n') + (message ? '\n\n' + message : '')
  const html =
    '<table cellpadding="6" style="font-family:Arial,sans-serif;font-size:14px">' +
    rows.map(([k, v]) => '<tr><td style="color:#6B7A93">' + esc(k) + '</td><td><b>' + esc(v) + '</b></td></tr>').join('') +
    '</table>' +
    (message ? '<p style="font-family:Arial,sans-serif;font-size:14px;white-space:pre-wrap">' + esc(message) + '</p>' : '')

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: 'ISPMan website <notifications@' + domain + '>',
        to: [TO],
        ...(email ? { reply_to: email } : {}),
        subject: 'Demo request: ' + company + ' (' + (SIZES.has(size) ? size : 'size not given') + ')',
        text,
        html,
      }),
      signal: AbortSignal.timeout(15_000),
    })
    if (!res.ok) throw new Error('Resend ' + res.status + ': ' + (await res.text()).slice(0, 200))
  } catch (err) {
    console.error('[demo-request] could not send:', err instanceof Error ? err.message : err, '| from', company, email || phone)
    return NextResponse.json({ ok: false, error: 'The form could not be sent. Please email info@ispman.online.' }, { status: 502, headers })
  }
  console.log('[demo-request]', company, '|', size || 'size not given')
  return NextResponse.json({ ok: true }, { headers })
}
