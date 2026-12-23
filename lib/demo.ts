import 'server-only'

import { randomBytes } from 'node:crypto'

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

/* ----------------------------------------------------------------------------
 * The nightly reset (migration 0082)
 * ------------------------------------------------------------------------- */

/** Saves the demo company as it is now as the starting point it is put back to. */
export async function saveDemoStartingPoint(companyId: number): Promise<number> {
  const { data, error } = await createAdminClient().rpc('demo_snapshot_take', { p_company: companyId })
  if (error) throw new Error(error.message)
  return Number(data) || 0
}

/** Puts the demo company back to its starting point, dates moved up to today. */
export async function resetDemoCompany(companyId: number): Promise<number> {
  const { data, error } = await createAdminClient().rpc('demo_reset', { p_company: companyId })
  if (error) throw new Error(error.message)
  return Number(data) || 0
}

/** When the demo company was last put back, and whether a starting point exists. */
export async function demoResetState(companyId: number): Promise<{ resetAt: string | null; savedAt: string | null }> {
  const db = createAdminClient()
  const [{ data: c }, { data: s }] = await Promise.all([
    db.from('companies').select('demo_reset_at').eq('id', companyId).maybeSingle(),
    db.from('demo_snapshot').select('taken_at').eq('company_id', companyId).limit(1).maybeSingle(),
  ])
  return {
    resetAt: (c as { demo_reset_at?: string | null } | null)?.demo_reset_at ?? null,
    savedAt: (s as { taken_at?: string } | null)?.taken_at ?? null,
  }
}

const jamaicaDay = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'America/Jamaica' })
const jamaicaHour = (d: Date) => Number(d.toLocaleString('en-US', { hour: 'numeric', hour12: false, timeZone: 'America/Jamaica' }))

/**
 * Called every minute by the radios ticker: between 3 and 4 in the morning
 * (Jamaica), each demo company not yet put back today is put back.
 */
export async function nightlyDemoReset(): Promise<number> {
  const now = new Date()
  if (jamaicaHour(now) !== 3) return 0
  const { data, error } = await createAdminClient()
    .from('companies')
    .select('id, name, demo_reset_at')
    .eq('is_demo', true)
  if (error || !data?.length) return 0
  let done = 0
  for (const c of data as { id: number; name: string; demo_reset_at: string | null }[]) {
    if (c.demo_reset_at && jamaicaDay(new Date(c.demo_reset_at)) === jamaicaDay(now)) continue
    try {
      const rows = await resetDemoCompany(c.id)
      console.log('[demo] put', c.name, 'back to its starting point:', rows, 'rows')
      done += 1
    } catch (err) {
      console.error('[demo] could not reset', c.name + ':', err instanceof Error ? err.message : String(err))
    }
  }
  return done
}

/* ----------------------------------------------------------------------------
 * Making a guest (the operator's demo page, and the website's live demo)
 * ------------------------------------------------------------------------- */

export type NewGuest = {
  companyId: number
  name: string
  business?: string | null
  email?: string | null
  phone?: string | null
  expiresAt: string
  createdBy?: number | null
  /** 'operator' (made by hand) or 'website' (the live demo button). */
  source?: 'operator' | 'website'
  clientIp?: string | null
}

/**
 * Creates the sign-in account, its "Demo Guest" users row and the link row.
 * The password is random and never shown: the link is the only way in.
 * Returns the link's token, or an error to show.
 */
export async function createDemoGuest(g: NewGuest): Promise<{ ok: true; token: string; id: number } | { ok: false; error: string }> {
  const admin = createAdminClient()
  const loginEmail = 'guest-' + randomBytes(6).toString('hex') + '@' + DEMO_LOGIN_DOMAIN
  const token = randomBytes(24).toString('base64url')

  const { error: authError } = await admin.auth.admin.createUser({
    email: loginEmail,
    password: randomBytes(24).toString('base64url'),
    email_confirm: true,
  })
  if (authError) return { ok: false, error: 'Could not create the sign-in: ' + authError.message }

  // Named "Demo Guest", not after the prospect: other guests share this
  // company and must not see who else was let in.
  const { data: userRow, error: userError } = await admin
    .from('users')
    .insert({ company_id: g.companyId, first_name: 'Demo', last_name: 'Guest', email: loginEmail, role: 'manager', is_super_admin: false })
    .select('id')
    .single()
  if (userError) return { ok: false, error: 'Could not create the demo account: ' + userError.message }

  const row: Record<string, unknown> = {
    company_id: g.companyId,
    user_id: (userRow as { id: number }).id,
    login_email: loginEmail,
    token,
    name: g.name,
    business: g.business || null,
    contact_email: g.email || null,
    contact_phone: g.phone || null,
    expires_at: g.expiresAt,
    created_by: g.createdBy ?? null,
  }
  if (g.source) row.source = g.source
  if (g.clientIp) row.client_ip = g.clientIp
  const { data: made, error: rowError } = await admin.from('demo_access').insert(row).select('id').single()
  if (rowError) return { ok: false, error: 'Could not save the link: ' + rowError.message }
  return { ok: true, token, id: (made as { id: number }).id }
}
