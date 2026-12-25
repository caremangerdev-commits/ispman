'use server'

import { createServerClient } from '@supabase/ssr'
import { cookies } from 'next/headers'

import { clearStaffLogin, noteStaffLoginFailure, staffLoginWait } from '@/lib/auth/staff-throttle'
import { callerAddress } from '@/lib/portal/login-throttle'
import { supabaseAnonKey, supabaseUrl } from '@/lib/supabase/env'

export type SignInResult = { ok: true } | { ok: false; error: string }

/**
 * Staff and super admin password sign-in, done on the server so repeated
 * wrong passwords can be refused (lib/auth/staff-throttle.ts). The session
 * cookies are written by the request-bound client, exactly as the browser
 * client used to write them.
 */
export async function signInStaff(email: string, password: string): Promise<SignInResult> {
  const cleanEmail = (email ?? '').trim()
  if (!cleanEmail || !password) return { ok: false, error: 'Enter your email and password.' }

  const wait = await staffLoginWait(cleanEmail)
  if (wait > 0) {
    return {
      ok: false,
      error: 'Too many wrong passwords. Try again in ' + wait + (wait === 1 ? ' minute.' : ' minutes.'),
    }
  }

  // Request-bound client, so the session cookies land on this response. It
  // passes the visitor's address in Sb-Forwarded-For: once IP forwarding is on
  // in the Supabase project, Supabase counts its own sign-in limit per visitor
  // instead of against this server's single address.
  const cookieStore = await cookies()
  const supabase = createServerClient(supabaseUrl(), supabaseAnonKey(), {
    cookies: {
      getAll: () => cookieStore.getAll(),
      setAll: (list) => {
        for (const { name, value, options } of list) cookieStore.set(name, value, options)
      },
    },
    global: { headers: { 'Sb-Forwarded-For': await callerAddress() } },
  })
  const { error } = await supabase.auth.signInWithPassword({ email: cleanEmail, password })
  if (error) {
    // Only a wrong email or password counts against the limit; Supabase being
    // unreachable is not the user's guess.
    if (/invalid|credentials/i.test(error.message)) await noteStaffLoginFailure(cleanEmail)
    return { ok: false, error: /invalid|credentials/i.test(error.message) ? 'Wrong email or password.' : error.message }
  }

  clearStaffLogin(cleanEmail)
  return { ok: true }
}
