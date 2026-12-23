'use server'

import { revalidatePath } from 'next/cache'

import { encryptSecret, secretStorageReady } from '@/lib/crypto'
import { getSession } from '@/lib/session'
import { createAdminClient } from '@/lib/supabase/admin'
import { sendText } from '@/lib/whatsapp/cloud'
import { forgetWaConfig } from '@/lib/whatsapp/config'

/** ISPMan's own WhatsApp settings (Platform → WhatsApp). Platform operator only. */

export type WaResult = { ok: true; message: string } | { ok: false; error: string }

async function operator() {
  const session = await getSession()
  if (!session.profile.is_super_admin) throw new Error('Forbidden: platform operator only.')
  return session
}

const KEYS = { wa_app_secret: 'App secret', wa_token: 'Access token' } as const

export async function saveWhatsappKey(fd: FormData): Promise<WaResult> {
  const session = await operator()
  const key = String(fd.get('key') ?? '') as keyof typeof KEYS
  const value = String(fd.get('value') ?? '').replace(/\s+/g, '')
  if (!(key in KEYS)) return { ok: false, error: 'Unknown setting.' }
  if (!value) return { ok: false, error: 'Paste the ' + KEYS[key].toLowerCase() + ' first.' }
  if (key === 'wa_app_secret' && !/^[0-9a-f]{32}$/i.test(value)) return { ok: false, error: 'An app secret is 32 letters and numbers. Check you copied all of it.' }
  if (key === 'wa_token' && value.length < 40) return { ok: false, error: 'That access token looks too short. Check you copied all of it.' }
  if (!secretStorageReady()) return { ok: false, error: 'The server has no encryption key set, so it cannot keep this safely.' }

  const { error } = await createAdminClient()
    .from('platform_secrets')
    .upsert({ key, value_enc: encryptSecret(value), hint: value.slice(-4), updated_at: new Date().toISOString(), updated_by: session.profile.id })
  if (error) return { ok: false, error: 'Could not save: ' + error.message }
  forgetWaConfig()
  revalidatePath('/superadmin/whatsapp')
  return { ok: true, message: KEYS[key] + ' saved.' }
}

export async function sendWhatsappTest(fd: FormData): Promise<WaResult> {
  await operator()
  const to = String(fd.get('to') ?? '').replace(/\D/g, '')
  if (to.length < 10) return { ok: false, error: 'Give the full number with country code, like 1 876 555 1234.' }
  const r = await sendText(to, 'Test from ISPMan. If you can read this, WhatsApp sending works.')
  revalidatePath('/superadmin/whatsapp')
  return r.ok ? { ok: true, message: 'Sent to +' + to + '.' } : { ok: false, error: r.error ?? 'Could not send.' }
}
