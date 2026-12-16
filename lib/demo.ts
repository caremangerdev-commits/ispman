import 'server-only'

import { cache } from 'react'

import { createAdminClient } from '@/lib/supabase/admin'

/**
 * DEMO ACCESS (owner, 16 Dec 2026). See supabase/migrations/0080_demo_access.sql.
 *
 * A prospect's sign-in account uses a made-up address on this domain, so the
 * session check below only ever looks anything up for these accounts and every
 * real login costs nothing extra.
 */
export const DEMO_LOGIN_DOMAIN = 'demo.ispman.online'

export function isDemoLogin(email: string | null | undefined): boolean {
  return Boolean(email && email.toLowerCase().endsWith('@' + DEMO_LOGIN_DOMAIN))
}

export type DemoAccess = {
  id: number
  company_id: number
  user_id: number | null
  login_email: string
  token: string
  name: string
  business: string | null
  contact_email: string | null
  contact_phone: string | null
  expires_at: string
  revoked_at: string | null
  created_at: string
  last_opened_at: string | null
  opened_count: number
}

export const DEMO_COLUMNS =
  'id, company_id, user_id, login_email, token, name, business, contact_email, contact_phone, expires_at, revoked_at, created_at, last_opened_at, opened_count'

export function demoIsLive(row: Pick<DemoAccess, 'expires_at' | 'revoked_at'>, now = new Date()): boolean {
  return !row.revoked_at && new Date(row.expires_at).getTime() > now.getTime()
}

/** The link row behind a demo sign-in, or null. Once per request. */
export const demoAccessForLogin = cache(async (email: string): Promise<DemoAccess | null> => {
  const { data } = await createAdminClient()
    .from('demo_access')
    .select(DEMO_COLUMNS)
    .eq('login_email', email.toLowerCase())
    .maybeSingle()
  return (data as unknown as DemoAccess | null) ?? null
})

/**
 * Whether a company is a demo company, whose messages are never sent.
 * False before migration 0080, and false if the lookup fails: a failed check
 * must not stop a real company's messages.
 */
export const isDemoCompany = cache(async (companyId: number): Promise<boolean> => {
  try {
    const { data, error } = await createAdminClient()
      .from('companies')
      .select('is_demo')
      .eq('id', companyId)
      .maybeSingle()
    if (error) return false
    return Boolean((data as { is_demo?: boolean } | null)?.is_demo)
  } catch {
    return false
  }
})

/** The demo company (Northwind), or null before migration 0080. */
export async function demoCompany(): Promise<{ id: number; name: string } | null> {
  const { data, error } = await createAdminClient()
    .from('companies')
    .select('id, name')
    .eq('is_demo', true)
    .order('id', { ascending: true })
    .limit(1)
    .maybeSingle()
  if (error) return null
  return (data as { id: number; name: string } | null) ?? null
}

export function appOrigin(): string {
  return (process.env.PUBLIC_APP_URL || 'https://app.ispman.online').replace(/\/+$/, '')
}

export function demoLink(token: string): string {
  return appOrigin() + '/demo/' + token
}
