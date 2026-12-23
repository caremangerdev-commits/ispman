import { after, NextResponse } from 'next/server'

import { createAdminClient } from '@/lib/supabase/admin'
import { markRead, signedByMeta } from '@/lib/whatsapp/cloud'
import { waConfig } from '@/lib/whatsapp/config'
import { handleIncoming } from '@/lib/whatsapp/lead-bot'

/**
 * META'S WEBHOOK FOR ISPMAN'S OWN WHATSAPP NUMBER (owner, 23 Dec 2026).
 *
 * GET  — Meta checks the address once, sending WA_VERIFY_TOKEN; we echo the challenge.
 * POST — messages and delivery updates. Each body is signed with the app
 *        secret; unsigned bodies are dropped. We answer 200 at once and do
 *        the work after, because Meta retries anything slow.
 *
 * Public by necessity (proxy.ts exempts /api/whatsapp/webhook).
 */

export async function GET(req: Request) {
  const u = new URL(req.url)
  const want = (await waConfig()).verifyToken
  if (want && u.searchParams.get('hub.mode') === 'subscribe' && u.searchParams.get('hub.verify_token') === want) {
    return new NextResponse(u.searchParams.get('hub.challenge') ?? '', { status: 200, headers: { 'Content-Type': 'text/plain' } })
  }
  return new NextResponse('Forbidden', { status: 403 })
}

type WaMessage = {
  from: string
  id: string
  type: string
  text?: { body: string }
  button?: { text: string; payload?: string }
  interactive?: { type: string; button_reply?: { id: string; title: string }; list_reply?: { id: string; title: string } }
}
type WaValue = {
  metadata?: { phone_number_id?: string }
  contacts?: { wa_id: string; profile?: { name?: string } }[]
  messages?: WaMessage[]
  statuses?: { id: string; status: string; errors?: { code?: number; title?: string; message?: string; error_data?: { details?: string } }[] }[]
}

export async function POST(req: Request) {
  const raw = await req.text()
  if (!(await signedByMeta(raw, req.headers.get('x-hub-signature-256')))) {
    console.warn('[whatsapp] webhook with a bad or missing signature')
    return new NextResponse('Bad signature', { status: 401 })
  }

  let body: { entry?: { changes?: { field?: string; value?: WaValue }[] }[] } = {}
  try {
    body = JSON.parse(raw)
  } catch {
    return NextResponse.json({ ok: true })
  }

  after(async () => {
    const admin = createAdminClient()
    for (const entry of body.entry ?? []) {
      for (const change of entry.changes ?? []) {
        const v = change.value
        if (change.field !== 'messages' || !v) continue
        // Only our own number (a test number shares the app).
        const mine = (await waConfig()).phoneNumberId
        if (mine && v.metadata?.phone_number_id && v.metadata.phone_number_id !== mine) continue

        for (const s of v.statuses ?? []) {
          if (s.status === 'failed') console.warn('[whatsapp] message', s.id, 'failed:', JSON.stringify(s.errors ?? []))
          await admin
            .from('whatsapp_messages')
            .update({ status: s.status + (s.errors?.[0]?.title ? ': ' + s.errors[0].title : '') })
            .eq('wamid', s.id)
        }

        for (const m of v.messages ?? []) {
          const text =
            m.text?.body ??
            m.interactive?.button_reply?.title ??
            m.interactive?.list_reply?.title ??
            m.button?.text ??
            ''
          const choiceId = m.interactive?.button_reply?.id ?? m.interactive?.list_reply?.id ?? null
          // A retried webhook carries the same id: the unique wamid stops a second answer.
          const { error } = await admin
            .from('whatsapp_messages')
            .insert({ wa_id: m.from, direction: 'in', wamid: m.id, kind: m.type, body: text.slice(0, 4000) })
          if (error) continue
          const name = v.contacts?.find((c) => c.wa_id === m.from)?.profile?.name ?? null
          try {
            await markRead(m.id)
            await handleIncoming({ from: m.from, name, text, choiceId })
          } catch (err) {
            console.error('[whatsapp] handling', m.id, 'failed:', err instanceof Error ? err.message : err)
          }
        }
      }
    }
  })

  return NextResponse.json({ ok: true })
}
