import { createHmac, timingSafeEqual } from 'node:crypto'

import { createAdminClient } from '@/lib/supabase/admin'

/**
 * WhatsApp Cloud API, for ISPMan's own number (not a tenant's).
 *
 * Settings come from the server's environment:
 *   WA_PHONE_NUMBER_ID  the sending number's id in Meta
 *   WA_TOKEN            access token for the ISPMan Messaging app
 *   WA_APP_SECRET       the app secret; signs every webhook Meta sends
 *   WA_VERIFY_TOKEN     the word Meta echoes back once when the webhook is set up
 */

const GRAPH = 'https://graph.facebook.com/v25.0'

export function whatsappReady(): boolean {
  return Boolean(process.env.WA_PHONE_NUMBER_ID && process.env.WA_TOKEN)
}

/** True when the body really came from Meta (X-Hub-Signature-256). */
export function signedByMeta(rawBody: string, header: string | null): boolean {
  const secret = process.env.WA_APP_SECRET
  if (!secret || !header?.startsWith('sha256=')) return false
  const want = Buffer.from(createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex'))
  const got = Buffer.from(header.slice(7))
  return want.length === got.length && timingSafeEqual(want, got)
}

export type Button = { id: string; title: string }
export type ListRow = { id: string; title: string; description?: string }

async function post(payload: Record<string, unknown>): Promise<{ ok: boolean; id?: string; error?: string }> {
  if (!whatsappReady()) return { ok: false, error: 'WhatsApp is not set up on the server' }
  try {
    const res = await fetch(GRAPH + '/' + process.env.WA_PHONE_NUMBER_ID + '/messages', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + process.env.WA_TOKEN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', ...payload }),
      signal: AbortSignal.timeout(15_000),
    })
    const data = (await res.json().catch(() => ({}))) as { messages?: { id: string }[]; error?: { message?: string } }
    if (!res.ok) return { ok: false, error: data.error?.message || 'HTTP ' + res.status }
    return { ok: true, id: data.messages?.[0]?.id }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

async function logOut(to: string, kind: string, body: string, r: { ok: boolean; id?: string; error?: string }) {
  if (!r.ok) console.error('[whatsapp] send to', to, 'failed:', r.error)
  await createAdminClient()
    .from('whatsapp_messages')
    .insert({ wa_id: to, direction: 'out', wamid: r.id ?? null, kind, body, status: r.ok ? 'sent' : 'failed: ' + (r.error ?? '').slice(0, 200) })
}

export async function sendText(to: string, text: string, kind = 'text') {
  const r = await post({ to, type: 'text', text: { body: text, preview_url: true } })
  await logOut(to, kind, text, r)
  return r
}

/** Up to 3 reply buttons, titles 20 characters at most. */
export async function sendButtons(to: string, text: string, buttons: Button[]) {
  const r = await post({
    to,
    type: 'interactive',
    interactive: {
      type: 'button',
      body: { text },
      action: { buttons: buttons.slice(0, 3).map((b) => ({ type: 'reply', reply: { id: b.id, title: b.title.slice(0, 20) } })) },
    },
  })
  await logOut(to, 'buttons', text + ' [' + buttons.map((b) => b.title).join(' | ') + ']', r)
  return r
}

/** A pick-list of up to 10 rows, titles 24 characters at most. */
export async function sendList(to: string, text: string, buttonLabel: string, rows: ListRow[]) {
  const r = await post({
    to,
    type: 'interactive',
    interactive: {
      type: 'list',
      body: { text },
      action: {
        button: buttonLabel.slice(0, 20),
        sections: [{ title: 'Choose one', rows: rows.slice(0, 10).map((x) => ({ id: x.id, title: x.title.slice(0, 24), ...(x.description ? { description: x.description.slice(0, 72) } : {}) })) }],
      },
    },
  })
  await logOut(to, 'list', text + ' [' + rows.map((x) => x.title).join(' | ') + ']', r)
  return r
}

export async function markRead(wamid: string) {
  await post({ status: 'read', message_id: wamid })
}
