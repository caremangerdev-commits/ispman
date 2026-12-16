'use server'

import { randomBytes } from 'node:crypto'

import { revalidatePath } from 'next/cache'

import { isEmail } from '@/lib/email'
import { DEMO_LOGIN_DOMAIN, demoCompany, demoLink, resetDemoCompany, saveDemoStartingPoint } from '@/lib/demo'
import { getSession } from '@/lib/session'
import { createAdminClient } from '@/lib/supabase/admin'

/**
 * Letting a prospect into the demo company (owner, 16 Dec 2026). Platform
 * operator only. See lib/demo.ts and migration 0080.
 */

export type DemoResult =
  | { ok: true; link?: string; emailed?: boolean; emailError?: string }
  | { ok: false; error: string }

async function operator() {
  const session = await getSession()
  if (!session.profile.is_super_admin) throw new Error('Forbidden: platform operator only.')
  return session
}

const str = (fd: FormData, k: string, max = 200) => {
  const v = fd.get(k)
  return typeof v === 'string' ? v.trim().slice(0, max) : ''
}

const daysFrom = (n: number, from = Date.now()) => new Date(from + n * 86_400_000).toISOString()

const longDate = (iso: string) =>
  new Date(iso).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'America/Jamaica' })

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string)

async function sendInvite(to: string, name: string, link: string, expiresAt: string): Promise<string | null> {
  const key = process.env.RESEND_API_KEY
  const domain = process.env.EMAIL_FROM_DOMAIN
  if (!key || !domain) return 'Email is not set up on the server.'
  const first = name.split(/\s+/)[0] || name
  const until = longDate(expiresAt)
  const text =
    'Hi ' + first + ',\n\n' +
    'Here is your link to try ISPMan:\n' + link + '\n\n' +
    'It opens Northwind Broadband, a sample internet provider with made-up customers. ' +
    'Look up a customer, take a payment, open the reports. Nothing you do there is sent to anyone.\n\n' +
    'The link works on your phone or computer until ' + until + '.\n\n' +
    'Questions? Reply to this email.\n\nISPMan\nhttps://ispman.online'
  const html =
    '<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#1F2937;max-width:520px">' +
    '<p>Hi ' + esc(first) + ',</p>' +
    '<p>Here is your link to try ISPMan.</p>' +
    '<p style="margin:24px 0"><a href="' + esc(link) + '" style="background:#2563EB;color:#fff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:bold;display:inline-block">Open the demo</a></p>' +
    '<p>It opens Northwind Broadband, a sample internet provider with made-up customers. Look up a customer, take a payment, open the reports. Nothing you do there is sent to anyone.</p>' +
    '<p>The link works on your phone or computer until <b>' + esc(until) + '</b>.</p>' +
    '<p>Questions? Reply to this email.</p>' +
    '<p style="color:#6B7280">ISPMan<br><a href="https://ispman.online" style="color:#6B7280">ispman.online</a></p>' +
    '</div>'
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: 'ISPMan <notifications@' + domain + '>',
        to: [to],
        reply_to: process.env.DEMO_REQUEST_TO || 'info@ispman.online',
        subject: 'Your ISPMan demo',
        text,
        html,
      }),
      signal: AbortSignal.timeout(15_000),
    })
    if (!res.ok) return 'The email could not be sent (' + res.status + ').'
    return null
  } catch (err) {
    return 'The email could not be sent: ' + (err instanceof Error ? err.message : String(err))
  }
}

export async function createDemoAccess(_prev: DemoResult | null, fd: FormData): Promise<DemoResult> {
  const { profile } = await operator()

  const name = str(fd, 'name', 120)
  const business = str(fd, 'business', 160)
  const email = str(fd, 'email', 200).toLowerCase()
  const phone = str(fd, 'phone', 60)
  const days = Math.round(Number(str(fd, 'days') || '14'))
  const send = fd.get('send') === 'on'

  if (!name) return { ok: false, error: 'Give the person\'s name.' }
  if (email && !isEmail(email)) return { ok: false, error: 'That email address does not look right.' }
  if (send && !email) return { ok: false, error: 'Add their email address, or untick "Email them the link".' }
  if (!Number.isFinite(days) || days < 1 || days > 90) return { ok: false, error: 'Days must be from 1 to 90.' }

  const company = await demoCompany()
  if (!company) return { ok: false, error: 'No demo company is set up (migration 0080).' }

  const admin = createAdminClient()
  const loginEmail = 'guest-' + randomBytes(6).toString('hex') + '@' + DEMO_LOGIN_DOMAIN
  const token = randomBytes(24).toString('base64url')
  const expiresAt = daysFrom(days)

  // The sign-in account. Its password is random and never shown: the link is
  // the only way in.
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
    .insert({
      company_id: company.id,
      first_name: 'Demo',
      last_name: 'Guest',
      email: loginEmail,
      role: 'manager',
      is_super_admin: false,
    })
    .select('id')
    .single()
  if (userError) return { ok: false, error: 'Could not create the demo account: ' + userError.message }

  const { error: rowError } = await admin.from('demo_access').insert({
    company_id: company.id,
    user_id: (userRow as { id: number }).id,
    login_email: loginEmail,
    token,
    name,
    business: business || null,
    contact_email: email || null,
    contact_phone: phone || null,
    expires_at: expiresAt,
    created_by: profile.id,
  })
  if (rowError) return { ok: false, error: 'Could not save the link: ' + rowError.message }

  const link = demoLink(token)
  let emailError: string | undefined
  if (send && email) emailError = (await sendInvite(email, name, link, expiresAt)) ?? undefined

  console.log('[demo] link made for', business || name, 'for', days, 'days')
  revalidatePath('/superadmin/demo')
  return { ok: true, link, emailed: send && !emailError, emailError }
}

export async function extendDemoAccess(id: number, days: number): Promise<DemoResult> {
  await operator()
  if (!Number.isInteger(id) || !Number.isFinite(days) || days < 1 || days > 90) return { ok: false, error: 'Bad request.' }
  const admin = createAdminClient()
  const { data } = await admin.from('demo_access').select('expires_at').eq('id', id).maybeSingle()
  if (!data) return { ok: false, error: 'That link no longer exists.' }
  const current = new Date((data as { expires_at: string }).expires_at).getTime()
  const from = Math.max(current, Date.now())
  const { error } = await admin
    .from('demo_access')
    .update({ expires_at: daysFrom(days, from), revoked_at: null })
    .eq('id', id)
  if (error) return { ok: false, error: error.message }
  revalidatePath('/superadmin/demo')
  return { ok: true }
}

export async function endDemoAccess(id: number): Promise<DemoResult> {
  await operator()
  if (!Number.isInteger(id)) return { ok: false, error: 'Bad request.' }
  const { error } = await createAdminClient()
    .from('demo_access')
    .update({ revoked_at: new Date().toISOString() })
    .eq('id', id)
  if (error) return { ok: false, error: error.message }
  revalidatePath('/superadmin/demo')
  return { ok: true }
}

export async function resendDemoAccess(id: number): Promise<DemoResult> {
  await operator()
  const { data } = await createAdminClient()
    .from('demo_access')
    .select('name, contact_email, token, expires_at')
    .eq('id', id)
    .maybeSingle()
  const row = data as { name: string; contact_email: string | null; token: string; expires_at: string } | null
  if (!row) return { ok: false, error: 'That link no longer exists.' }
  if (!row.contact_email) return { ok: false, error: 'No email address was given for this person.' }
  const err = await sendInvite(row.contact_email, row.name, demoLink(row.token), row.expires_at)
  return err ? { ok: false, error: err } : { ok: true, emailed: true }
}

export type DemoDataResult = { ok: true; message: string } | { ok: false; error: string }

/** Puts the demo company back to its starting point now. */
export async function resetDemoNow(): Promise<DemoDataResult> {
  await operator()
  const company = await demoCompany()
  if (!company) return { ok: false, error: 'No demo company is set up.' }
  try {
    await resetDemoCompany(company.id)
  } catch (err) {
    return { ok: false, error: 'Could not reset: ' + (err instanceof Error ? err.message : String(err)) }
  }
  revalidatePath('/superadmin/demo')
  return { ok: true, message: company.name + ' is back to its starting point.' }
}

/** Saves the demo company as it is now as the starting point. */
export async function saveDemoNow(): Promise<DemoDataResult> {
  await operator()
  const company = await demoCompany()
  if (!company) return { ok: false, error: 'No demo company is set up.' }
  try {
    await saveDemoStartingPoint(company.id)
  } catch (err) {
    return { ok: false, error: 'Could not save: ' + (err instanceof Error ? err.message : String(err)) }
  }
  revalidatePath('/superadmin/demo')
  return { ok: true, message: company.name + ' as it is now is the new starting point.' }
}
