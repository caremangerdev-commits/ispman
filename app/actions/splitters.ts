'use server'

import { logEvent } from '@/lib/audit'
import {
  assignOnus, deleteSplitter, saveSplitter, splitterView, type SplitterInput, type SplitterView,
} from '@/lib/data/splitters'
import { can } from '@/lib/permissions'
import { getSession } from '@/lib/session'

/** Splitters on the OLT page (lib/data/splitters.ts). */

export type SplitterResult = { ok: true; message: string } | { ok: false; error: string }

export async function loadSplitters(oltId: number): Promise<{ ok: true; view: SplitterView; canEdit: boolean } | { ok: false; error: string }> {
  const session = await getSession()
  if (!can(session.profile.role, 'view_network_infrastructure')) return { ok: false, error: 'You do not have permission to see this.' }
  const view = await splitterView(session.company.id, Number(oltId))
  if (view === 'missing') return { ok: false, error: 'Splitters need migration 0078.' }
  return { ok: true, view, canEdit: can(session.profile.role, 'manage_router_tunnels') }
}

async function editor() {
  const session = await getSession()
  return can(session.profile.role, 'manage_router_tunnels') ? session : null
}

export async function saveSplitterAction(
  oltId: number,
  id: number | null,
  input: SplitterInput
): Promise<{ ok: true; message: string; id: number } | { ok: false; error: string }> {
  const session = await editor()
  if (!session) return { ok: false, error: 'You do not have permission to change splitters.' }
  const res = await saveSplitter(session.company.id, Number(oltId), session.profile.id, id, input)
  if (!res.ok) return res
  await logEvent({
    type: 'splitter_saved',
    tag: '[network]',
    details: (id ? 'Splitter changed: ' : 'Splitter added: ') + input.name + ' (1:' + input.ratio + ') on ' + input.port +
      ' | by=' + session.profile.email,
  })
  return { ok: true, message: 'Saved.', id: res.id }
}

export async function deleteSplitterAction(oltId: number, id: number, name: string): Promise<SplitterResult> {
  const session = await editor()
  if (!session) return { ok: false, error: 'You do not have permission to change splitters.' }
  const ok = await deleteSplitter(session.company.id, Number(oltId), id)
  if (!ok) return { ok: false, error: 'Could not remove that splitter.' }
  await logEvent({ type: 'splitter_removed', tag: '[network]', details: 'Splitter removed: ' + name + ' | by=' + session.profile.email })
  return { ok: true, message: 'Removed. Its ONUs are now unassigned.' }
}

export async function assignOnusAction(
  oltId: number,
  serials: string[],
  splitterId: number | null,
  out: number | null
): Promise<SplitterResult> {
  const session = await editor()
  if (!session) return { ok: false, error: 'You do not have permission to change splitters.' }
  const res = await assignOnus(session.company.id, Number(oltId), serials.map((s) => String(s).toUpperCase()), splitterId, out)
  if (!res.ok) return res
  return { ok: true, message: res.count + ' ONU' + (res.count === 1 ? '' : 's') + (splitterId ? ' put on the splitter.' : ' taken off the splitter.') }
}
