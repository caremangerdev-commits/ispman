import { timingSafeEqual } from 'node:crypto'

import { NextResponse, type NextRequest } from 'next/server'

import { readRadios, runRadioJobs, surveyRadios } from '@/lib/network/radio-jobs'
import { readOnuModels } from '@/lib/olt/onu-models'
import { nightlyDemoReset } from '@/lib/demo'
import { dailyOltBackups } from '@/lib/olt/jobs'

/**
 * Radios & SNMP, for the usage ticker's second loop (every minute).
 *
 * ITS OWN ROUTE, NOT PART OF THE USAGE PASS. A usage pass that waits on a slow
 * router can use its whole four minutes, which would leave radios waiting to
 * have SNMP turned on waiting forever. Here they get their own time.
 *
 * Same guards as /api/usage/poll: loopback only, shared secret.
 *
 * Each call: read the radios with SNMP on (at most every five minutes), then
 * work through waiting radios one at a time for up to about three minutes.
 */

export const dynamic = 'force-dynamic'
export const maxDuration = 300

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])
let lastRead = 0
let busy = false

function sameSecret(provided: string, expected: string): boolean {
  const a = Buffer.from(provided)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

export async function POST(req: NextRequest) {
  const forwardedFor = (req.headers.get('x-forwarded-for') ?? '').trim()
  if (forwardedFor && !LOOPBACK.has(forwardedFor)) {
    return NextResponse.json({ ok: false, error: 'Not available here.' }, { status: 403 })
  }
  const secret = process.env.USAGE_POLL_SECRET
  if (!secret) return NextResponse.json({ ok: false, error: 'USAGE_POLL_SECRET is not configured.' }, { status: 503 })
  if (!sameSecret(req.headers.get('x-usage-poll-secret') ?? '', secret)) {
    return NextResponse.json({ ok: false, error: 'Unauthorised.' }, { status: 401 })
  }
  if (busy) return NextResponse.json({ ok: true, skipped: 'still running' })

  busy = true
  try {
    // The demo company, put back to its starting point once a night.
    await nightlyDemoReset().catch((err) => console.error('[demo] nightly reset failed:', err instanceof Error ? err.message : String(err)))
    let read = { read: 0, silent: 0 }
    if (Date.now() - lastRead > 270_000) {
      lastRead = Date.now()
      read = await readRadios(60_000)
    }
    const jobs = await runRadioJobs(100_000)
    // Signing in to access points to see what they are and who is on them;
    // each is read again after a day.
    const survey = await surveyRadios(55_000)
    // Each ONU's own model, asked through its OLT (lib/olt/onu-models.ts).
    const onus = await readOnuModels(55_000).catch((err) => {
      console.error('[onu-models] pass failed:', err instanceof Error ? err.message : String(err))
      return { read: 0, named: 0 }
    })
    // One OLT backed up per pass, each once a day (lib/olt/jobs.ts).
    await dailyOltBackups().catch((err) => console.error('[olt-backup] pass failed:', err instanceof Error ? err.message : String(err)))
    return NextResponse.json({ ok: true, ...read, ...jobs, ...survey, onus })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error('[radios] pass failed:', message)
    return NextResponse.json({ ok: false, error: message }, { status: 500 })
  } finally {
    busy = false
  }
}
