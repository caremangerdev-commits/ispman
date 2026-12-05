'use server'

import { logEvent } from '@/lib/audit'
import { routerLoginFor } from '@/lib/data/router-logins'
import { readCutoff, turnOffCutoff, turnOnCutoff, type CutoffResult, type CutoffState } from '@/lib/network/cutoff'
import { can } from '@/lib/permissions'
import { getSession } from '@/lib/session'

/** "Show page to disconnected customers", per router. See lib/network/cutoff.ts. */

async function manager() {
  const session = await getSession()
  return can(session.profile.role, 'manage_router_tunnels') ? session : null
}

export type CutoffView =
  | { ok: true; name: string; state: CutoffState }
  | { ok: false; error: string; noLogin?: boolean }

export async function loadCutoff(tunnelId: number): Promise<CutoffView> {
  const session = await manager()
  if (!session) return { ok: false, error: 'You do not have permission to change routers.' }
  const router = await routerLoginFor(session.company.id, tunnelId)
  if (!router) {
    return {
      ok: false,
      noLogin: true,
      error: 'ISPMan has no login on this router yet. Run its setup command (Get setup command) first, then come back.',
    }
  }
  try {
    return { ok: true, name: router.name, state: await readCutoff(session.company.id, router) }
  } catch (err) {
    return { ok: false, error: 'Could not read ' + router.name + ': ' + (err instanceof Error ? err.message : String(err)) }
  }
}

export async function setCutoff(input: {
  tunnelId: number
  on: boolean
  bridge: string | null
  testIdentity: string | null
}): Promise<CutoffResult> {
  const session = await manager()
  if (!session) return { ok: false, error: 'You do not have permission to change routers.' }
  const router = await routerLoginFor(session.company.id, input.tunnelId)
  if (!router) return { ok: false, error: 'ISPMan has no login on this router yet.' }
  const test = (input.testIdentity ?? '').trim()
  if (test && !/^[A-Za-z0-9:._@-]{3,64}$/.test(test)) {
    return { ok: false, error: 'The test device is a MAC address (AA:BB:CC:DD:EE:FF) or a PPPoE username.' }
  }
  let res: CutoffResult
  try {
    res = input.on
      ? await turnOnCutoff(session.company.id, router, { bridge: input.bridge, testIdentity: test || null })
      : await turnOffCutoff(session.company.id, router)
  } catch (err) {
    res = { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
  await logEvent({
    type: 'router_cutoff_page',
    tag: '[network]',
    details:
      'Disconnected-customer page ' + (input.on ? (test ? 'on (test: ' + test + ')' : 'on') : 'off') +
      ' on ' + router.name + ': ' + (res.ok ? res.message : 'failed, ' + res.error) +
      ' | by=' + session.profile.email,
  })
  return res
}
