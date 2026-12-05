import { headers } from 'next/headers'
import { NextResponse } from 'next/server'

import { sendablePhone } from '@/lib/phone'
import { externalHost, portalUrlFor } from '@/lib/portal/config'
import { getPortalCompany } from '@/lib/portal/context'
import { parseLoginToken, verifyLoginToken } from '@/lib/portal/link'
import { setPortalSession } from '@/lib/portal/session'
import { tenantClient } from '@/lib/supabase/tenant'

/**
 * The one-tap sign-in link from an SMS: <tenant>.<portal suffix>/go/<token>.
 *
 * Signs the customer in and sends them to their account. Any failure (wrong
 * tenant, expired, tampered, or the number on the account has changed since
 * the text went out) lands on the normal login page, signed out, without
 * saying which check failed.
 */
export const dynamic = 'force-dynamic'

export async function GET(
  request: Request,
  { params }: { params: Promise<{ token: string }> }
) {
  const company = await getPortalCompany()
  // Behind Apache, request.url is the internal address; use the host the customer typed.
  const typed = externalHost(await headers())
  const home = (company ? portalUrlFor(company.slug) : null) ?? (typed ? 'https://' + typed : new URL('/', request.url).origin)
  const toHome = () => NextResponse.redirect(home + '/', 303)

  if (!company) return toHome()

  const { token } = await params
  const parts = parseLoginToken(decodeURIComponent(token))
  if (!parts || parts.companyId !== company.id) return toHome()

  const { data, error } = await tenantClient()
    .from('customers')
    .select('phone')
    .eq('company_id', company.id)
    .eq('id', parts.customerId)
    .maybeSingle()
  if (error || !data) return toHome()

  // The text went to the sendable form of this same field; compare that.
  // A changed number on the account kills the link.
  const current = sendablePhone((data as { phone: string | null }).phone, { allowForeign: true })
  if (!verifyLoginToken(parts, current)) return toHome()

  await setPortalSession(company.id, parts.customerId, 'account')
  return toHome()
}
