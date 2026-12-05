import 'server-only'

import { createHmac, timingSafeEqual } from 'node:crypto'

/**
 * One-tap sign-in links for the customer portal, sent inside SMS.
 *
 * WHAT IT PROVES. The link is sent only to the number on the account, and the
 * signature covers that number. When the link is opened, the account's CURRENT
 * number is read and the signature checked against it, so a link stops working
 * the moment staff change the number on the account. A forwarded or old text
 * for a number the customer no longer has cannot sign anyone in.
 *
 * WHAT IT DOES NOT PROVE. A link can be forwarded, screenshotted or shown in a
 * notification preview, so it signs in at the 'account' level (see
 * lib/portal/session.ts#PortalAuthLevel): see the account and pay it, but a
 * texted code is still needed to change where messages go.
 *
 * SHORT ON PURPOSE. Every character costs SMS segments, so the token is
 * `<company>.<customer>.<expiry, base36>.<signature>` (~40 characters), and the
 * phone number is in the signature, not in the link.
 *
 * Stateless, like the session cookie: same secret, a different prefix in the
 * signed text so a link signature can never be passed off as a cookie one.
 */

const LINK_TTL = 60 * 60 * 24 * 30 // 30 days: a bill text is often read late.

function secret(): string | null {
  const s = (process.env.PORTAL_SESSION_SECRET ?? '').trim()
  return s || null
}

function digits(phone: string): string {
  return phone.replace(/\D/g, '')
}

function signature(s: string, companyId: number, customerId: number, exp: string, phone: string): string {
  return createHmac('sha256', s)
    .update('portal-link|' + companyId + '|' + customerId + '|' + exp + '|' + digits(phone))
    .digest()
    .subarray(0, 16)
    .toString('base64')
    .replace(/=+$/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
}

/**
 * A sign-in token for one customer at one phone number, or null when the
 * portal secret is not set (the caller then sends the plain portal link).
 */
export function makeLoginToken(companyId: number, customerId: number, phone: string): string | null {
  const s = secret()
  if (!s || !digits(phone)) return null
  const exp = (Math.floor(Date.now() / 1000) + LINK_TTL).toString(36)
  return companyId + '.' + customerId + '.' + exp + '.' + signature(s, companyId, customerId, exp, phone)
}

export type LoginTokenParts = { companyId: number; customerId: number; exp: string; sig: string }

/** Splits a token and checks its expiry. The signature is checked by verifyLoginToken. */
export function parseLoginToken(token: string): LoginTokenParts | null {
  const parts = token.split('.')
  if (parts.length !== 4) return null
  const [c, u, exp, sig] = parts
  if (!/^\d+$/.test(c) || !/^\d+$/.test(u) || !/^[0-9a-z]+$/.test(exp) || !sig) return null
  if (parseInt(exp, 36) < Math.floor(Date.now() / 1000)) return null
  return { companyId: Number(c), customerId: Number(u), exp, sig }
}

/** True when the token was issued for this customer at this (current) number. */
export function verifyLoginToken(parts: LoginTokenParts, currentPhone: string | null): boolean {
  const s = secret()
  if (!s || !currentPhone || !digits(currentPhone)) return false
  const expected = signature(s, parts.companyId, parts.customerId, parts.exp, currentPhone)
  const a = Buffer.from(parts.sig)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}
