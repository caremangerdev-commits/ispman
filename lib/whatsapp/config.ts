import { decryptSecret } from '@/lib/crypto'
import { createAdminClient } from '@/lib/supabase/admin'

/**
 * Where ISPMan's own WhatsApp settings come from. The number's id and the
 * verify word live in the server's environment; the app secret and the access
 * token are pasted in on Platform → WhatsApp and kept encrypted in
 * platform_secrets (an environment value, if set, wins).
 */

export type WaConfig = { phoneNumberId: string | null; token: string | null; appSecret: string | null; verifyToken: string | null }

let cached: { at: number; cfg: WaConfig } | null = null

export function forgetWaConfig() {
  cached = null
}

export async function waConfig(): Promise<WaConfig> {
  if (cached && Date.now() - cached.at < 60_000) return cached.cfg
  const { data } = await createAdminClient().from('platform_secrets').select('key, value_enc').in('key', ['wa_token', 'wa_app_secret'])
  const stored = new Map(((data ?? []) as { key: string; value_enc: string }[]).map((r) => [r.key, decryptSecret(r.value_enc)]))
  const cfg: WaConfig = {
    phoneNumberId: process.env.WA_PHONE_NUMBER_ID || null,
    token: process.env.WA_TOKEN || stored.get('wa_token') || null,
    appSecret: process.env.WA_APP_SECRET || stored.get('wa_app_secret') || null,
    verifyToken: process.env.WA_VERIFY_TOKEN || null,
  }
  cached = { at: Date.now(), cfg }
  return cfg
}
