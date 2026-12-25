import 'server-only'

import { callerAddress } from '@/lib/portal/login-throttle'

/**
 * Limits on the staff and super admin password login (app/actions/sign-in.ts).
 *
 * Same design as the portal throttle: in memory, two keys. Per address stops
 * one machine trying many accounts; per email stops many machines trying one
 * account. A restart clears the counts; what this defends against is a run of
 * guesses in one sitting.
 *
 * NOT THE WHOLE DEFENCE. Supabase's sign-in endpoint is public, so someone can
 * skip this page and call it directly; Supabase's own per-address limit and its
 * bot check are what cover that route. This makes the ISPMan page itself refuse
 * a run of guesses and say so plainly.
 */

const WINDOW_MS = 15 * 60 * 1000
const MAX_PER_IP = 20
const MAX_PER_EMAIL = 6
const MAX_KEYS = 5000

const hits = new Map<string, number[]>()

function recent(key: string, now: number): number[] {
  const live = (hits.get(key) ?? []).filter((t) => now - t < WINDOW_MS)
  if (live.length) hits.set(key, live)
  else hits.delete(key)
  return live
}

function note(key: string, now: number) {
  const live = recent(key, now)
  live.push(now)
  hits.set(key, live)
  if (hits.size > MAX_KEYS) {
    const oldest = hits.keys().next()
    if (!oldest.done) hits.delete(oldest.value)
  }
}

const emailKey = (email: string) => 'em:' + email.trim().toLowerCase()

/** Minutes until the caller may try again, or 0 when not limited. */
export async function staffLoginWait(email: string): Promise<number> {
  const now = Date.now()
  const ip = await callerAddress()
  const lists = [recent('ip:' + ip, now), recent(emailKey(email), now)]
  const limits = [MAX_PER_IP, MAX_PER_EMAIL]
  let wait = 0
  lists.forEach((times, i) => {
    if (times.length >= limits[i]) {
      const freeAt = times[times.length - limits[i]] + WINDOW_MS
      wait = Math.max(wait, Math.ceil((freeAt - now) / 60000))
    }
  })
  return wait
}

export async function noteStaffLoginFailure(email: string): Promise<void> {
  const now = Date.now()
  const ip = await callerAddress()
  note('ip:' + ip, now)
  note(emailKey(email), now)
  console.warn('[login] failed staff sign-in for ' + email.trim().toLowerCase() + ' from ' + ip)
}

export function clearStaffLogin(email: string): void {
  hits.delete(emailKey(email))
}
