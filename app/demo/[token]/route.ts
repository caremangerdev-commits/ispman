import { NextResponse, type NextRequest } from 'next/server'

import { appOrigin, DEMO_COLUMNS, demoIsLive, type DemoAccess } from '@/lib/demo'
import { createAdminClient } from '@/lib/supabase/admin'
import { createClient } from '@/lib/supabase/server'

/**
 * A PROSPECT OPENING THEIR DEMO LINK (owner, 16 Dec 2026).
 *
 * The token in the path is the whole credential: it is long and random, made
 * by the platform operator for one person, and it stops working when the row
 * runs out or is ended. Opening it signs the browser in as that link's demo
 * account and lands on the dashboard. The link can be opened again, on any
 * device, until it runs out.
 *
 * No password exists for the person to know. The sign-in is a one-time code
 * minted here with the service role and spent straight away by the same
 * request, so it never leaves the server.
 */
export const dynamic = 'force-dynamic'

const go = (path: string) => NextResponse.redirect(appOrigin() + path, 303)

export async function GET(_req: NextRequest, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return go('/demo/ended?why=invalid')

  const admin = createAdminClient()
  const { data } = await admin.from('demo_access').select(DEMO_COLUMNS).eq('token', token).maybeSingle()
  const row = data as unknown as DemoAccess | null
  if (!row) return go('/demo/ended?why=invalid')
  if (!demoIsLive(row)) return go('/demo/ended')

  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()

  // Already in as this guest — a second click, or a refresh.
  if (user?.email?.toLowerCase() !== row.login_email) {
    if (user) await supabase.auth.signOut()

    const { data: link, error: linkError } = await admin.auth.admin.generateLink({
      type: 'magiclink',
      email: row.login_email,
    })
    const hashed = link?.properties?.hashed_token
    if (linkError || !hashed) {
      console.error('[demo] could not mint a sign-in for access', row.id, linkError?.message)
      return go('/demo/ended?why=busy')
    }
    const { error: verifyError } = await supabase.auth.verifyOtp({ type: 'magiclink', token_hash: hashed })
    if (verifyError) {
      console.error('[demo] sign-in failed for access', row.id, verifyError.message)
      return go('/demo/ended?why=busy')
    }
  }

  await admin
    .from('demo_access')
    .update({ last_opened_at: new Date().toISOString(), opened_count: (row.opened_count ?? 0) + 1 })
    .eq('id', row.id)

  console.log('[demo] opened access', row.id, '(' + (row.business || row.name) + ')')
  return go('/dashboard')
}
