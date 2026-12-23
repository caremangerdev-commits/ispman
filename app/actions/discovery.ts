'use server'

import { after } from 'next/server'
import { revalidatePath } from 'next/cache'

import { logEvent } from '@/lib/audit'
import {
  createJob, getJob, requestCancel, runJob, setHelpLater, syncHelpItems, type DiscoveryJob,
} from '@/lib/network/discovery-job'
import { clearConflict } from '@/lib/network/links'
import { networkPreview } from '@/lib/network/preview'
import { can } from '@/lib/permissions'
import { getSession } from '@/lib/session'
import { tenantClient } from '@/lib/supabase/tenant'

/**
 * Discovery scans and the "Needs your help" list (network upgrade phase 2).
 * Only for companies with the upgraded Network pages switched on.
 */

export type DiscoveryResult = { ok: true; message?: string; jobId?: number } | { ok: false; error: string }

const DEVICES = '/dashboard/network/devices'

async function manager() {
  const session = await getSession()
  if (!can(session.profile.role, 'manage_router_tunnels')) return null
  if (!(await networkPreview(session.company.id))) return null
  return session
}

async function viewer() {
  const session = await getSession()
  if (!can(session.profile.role, 'view_network_infrastructure')) return null
  return session
}

export async function startDiscovery(scope: 'all' | 'router', routerId: number | null): Promise<DiscoveryResult> {
  const session = await manager()
  if (!session) return { ok: false, error: 'You do not have permission to do that.' }
  const companyId = session.company.id
  const made = await createJob(companyId, scope === 'router' ? 'router' : 'all', scope === 'router' ? Number(routerId) || null : null, session.profile.id)
  if (!made.ok) return made
  const id = made.id
  // Runs on the server after this answer is sent: the page can be closed.
  after(async () => {
    try {
      await runJob(companyId, id)
    } catch (err) {
      console.error('[discovery] job ' + id + ':', err instanceof Error ? err.message : String(err))
    }
  })
  await logEvent({ type: 'network_scan', details: scope === 'router' ? 'Started a network scan through one router' : 'Started a network scan' }).catch(() => {})
  return { ok: true, jobId: id }
}

export async function discoveryStatus(id: number): Promise<DiscoveryJob | null> {
  const session = await viewer()
  if (!session) return null
  return getJob(session.company.id, Number(id))
}

export async function stopDiscovery(id: number): Promise<DiscoveryResult> {
  const session = await manager()
  if (!session) return { ok: false, error: 'You do not have permission to do that.' }
  await requestCancel(session.company.id, Number(id))
  return { ok: true, message: 'Stopping…' }
}

export async function helpLater(id: number, later = true): Promise<DiscoveryResult> {
  const session = await manager()
  if (!session) return { ok: false, error: 'You do not have permission to do that.' }
  await setHelpLater(session.company.id, Number(id), later)
  revalidatePath(DEVICES)
  return { ok: true }
}

/** "Confirm connection": a possible connection a person says is right. */
export async function confirmConnection(linkId: number): Promise<DiscoveryResult> {
  const session = await manager()
  if (!session) return { ok: false, error: 'You do not have permission to do that.' }
  const db = tenantClient()
  const { data } = await db.from('device_links').select('evidence').eq('company_id', session.company.id).eq('id', Number(linkId)).maybeSingle()
  if (!data) return { ok: false, error: 'That connection was not found.' }
  const evidence = [
    { source: 'person', detail: 'Confirmed by ' + (session.profile.first_name ?? 'you'), at: new Date().toISOString() },
    ...(((data as { evidence?: unknown[] }).evidence ?? []) as unknown[]),
  ]
  await db
    .from('device_links')
    .update({ confidence: 'confirmed', evidence, conflict: false, conflict_note: null, last_verified_at: new Date().toISOString() })
    .eq('company_id', session.company.id)
    .eq('id', Number(linkId))
  await syncHelpItems(session.company.id)
  revalidatePath(DEVICES)
  return { ok: true, message: 'Connection confirmed.' }
}

/** "Keep existing connection": the flag goes, the connection stays as it was. */
export async function keepConnection(linkId: number): Promise<DiscoveryResult> {
  const session = await manager()
  if (!session) return { ok: false, error: 'You do not have permission to do that.' }
  if (!(await clearConflict(session.company.id, Number(linkId)))) return { ok: false, error: 'That connection was not found.' }
  await syncHelpItems(session.company.id)
  revalidatePath(DEVICES)
  return { ok: true, message: 'Kept as it was.' }
}

/** "Confirm equipment": what a person says an unknown device is. */
export async function identifyDevice(id: number, kind: string, maker: string, model: string): Promise<DiscoveryResult> {
  const session = await manager()
  if (!session) return { ok: false, error: 'You do not have permission to do that.' }
  const kinds = new Set(['router', 'switch', 'ap', 'cpe', 'backhaul', 'onu', 'other'])
  if (!kinds.has(kind)) return { ok: false, error: 'Choose what kind of equipment it is.' }
  const { error } = await tenantClient()
    .from('network_devices')
    .update({
      kind,
      brand: maker.trim().slice(0, 60) || null,
      model: model.trim().slice(0, 80) || null,
      identified_by: 'person',
      reviewed_at: new Date().toISOString(),
    })
    .eq('company_id', session.company.id)
    .eq('id', Number(id))
  if (error) return { ok: false, error: 'Could not save: ' + error.message }
  await syncHelpItems(session.company.id)
  revalidatePath(DEVICES)
  return { ok: true, message: 'Saved.' }
}

/** "Assign site" from the list. */
export async function assignDeviceSite(id: number, siteId: number | null): Promise<DiscoveryResult> {
  const session = await manager()
  if (!session) return { ok: false, error: 'You do not have permission to do that.' }
  const { error } = await tenantClient()
    .from('network_devices')
    .update({ site_id: siteId, site_source: 'manual', reviewed_at: new Date().toISOString() })
    .eq('company_id', session.company.id)
    .eq('id', Number(id))
  if (error) return { ok: false, error: 'Could not save: ' + error.message }
  await syncHelpItems(session.company.id)
  revalidatePath(DEVICES)
  return { ok: true, message: 'Saved.' }
}

/** Newly discovered equipment a person has looked at. */
export async function markReviewed(ids: number[]): Promise<DiscoveryResult> {
  const session = await manager()
  if (!session) return { ok: false, error: 'You do not have permission to do that.' }
  const list = ids.map(Number).filter(Number.isInteger).slice(0, 1000)
  if (list.length === 0) return { ok: true }
  await tenantClient()
    .from('network_devices')
    .update({ reviewed_at: new Date().toISOString() })
    .eq('company_id', session.company.id)
    .in('id', list)
  revalidatePath(DEVICES)
  return { ok: true, message: list.length === 1 ? 'Marked as reviewed.' : list.length + ' marked as reviewed.' }
}

/** "Assign sites" in bulk: several devices to one site. */
export async function assignSites(ids: number[], siteId: number): Promise<DiscoveryResult> {
  const session = await manager()
  if (!session) return { ok: false, error: 'You do not have permission to do that.' }
  const list = ids.map(Number).filter(Number.isInteger).slice(0, 1000)
  if (list.length === 0 || !Number.isInteger(Number(siteId))) return { ok: false, error: 'Choose equipment and a site.' }
  const { data: site } = await tenantClient().from('network_sites').select('id').eq('company_id', session.company.id).eq('id', Number(siteId)).maybeSingle()
  if (!site) return { ok: false, error: 'That site was not found.' }
  const { error } = await tenantClient()
    .from('network_devices')
    .update({ site_id: Number(siteId), site_source: 'manual', reviewed_at: new Date().toISOString() })
    .eq('company_id', session.company.id)
    .in('id', list)
  if (error) return { ok: false, error: 'Could not save: ' + error.message }
  await syncHelpItems(session.company.id)
  revalidatePath(DEVICES)
  return { ok: true, message: list.length === 1 ? '1 device assigned.' : list.length + ' devices assigned.' }
}

/** "Identify" in bulk: several devices that are the same equipment. */
export async function identifyDevices(ids: number[], kind: string, maker: string, model: string): Promise<DiscoveryResult> {
  const session = await manager()
  if (!session) return { ok: false, error: 'You do not have permission to do that.' }
  const kinds = new Set(['router', 'switch', 'ap', 'cpe', 'backhaul', 'onu', 'other'])
  if (!kinds.has(kind)) return { ok: false, error: 'Choose what kind of equipment it is.' }
  const list = ids.map(Number).filter(Number.isInteger).slice(0, 1000)
  if (list.length === 0) return { ok: false, error: 'Choose equipment first.' }
  const patch: Record<string, unknown> = { kind, identified_by: 'person', reviewed_at: new Date().toISOString() }
  if (maker.trim()) patch.brand = maker.trim().slice(0, 60)
  if (model.trim()) patch.model = model.trim().slice(0, 80)
  const { error } = await tenantClient().from('network_devices').update(patch).eq('company_id', session.company.id).in('id', list)
  if (error) return { ok: false, error: 'Could not save: ' + error.message }
  await syncHelpItems(session.company.id)
  revalidatePath(DEVICES)
  return { ok: true, message: list.length === 1 ? 'Saved.' : list.length + ' devices saved.' }
}

/** A new site from inside the bulk screen. */
export async function quickAddSite(name: string): Promise<{ ok: true; id: number; name: string } | { ok: false; error: string }> {
  const session = await manager()
  if (!session) return { ok: false, error: 'You do not have permission to do that.' }
  const n = name.trim().slice(0, 80)
  if (!n) return { ok: false, error: 'Give the site a name.' }
  const { data, error } = await tenantClient()
    .from('network_sites')
    .insert({ company_id: session.company.id, name: n, kind: 'tower' })
    .select('id, name')
    .single()
  if (error) return { ok: false, error: 'Could not add the site: ' + error.message }
  return { ok: true, id: (data as { id: number }).id, name: (data as { name: string }).name }
}

/* ------------------------- Equipment panel (phase 3) ------------------------- */

export async function loadEquipment(type: string, id: number) {
  const session = await viewer()
  if (!session) return null
  if (!['router', 'olt', 'device'].includes(type)) return null
  const { equipmentDetail } = await import('@/lib/network/equipment')
  return equipmentDetail(session.company.id, { type: type as 'router' | 'olt' | 'device', id: Number(id) })
}

/** "Ignore": off the list, and discovery does not add it back. */
export async function ignoreDevices(ids: number[]): Promise<DiscoveryResult> {
  const session = await manager()
  if (!session) return { ok: false, error: 'You do not have permission to do that.' }
  const { deleteDevice } = await import('@/lib/data/devices')
  let n = 0
  for (const id of ids.map(Number).filter(Number.isInteger).slice(0, 500)) if (await deleteDevice(session.company.id, id)) n += 1
  await syncHelpItems(session.company.id)
  revalidatePath(DEVICES)
  return { ok: true, message: n === 1 ? 'Ignored.' : n + ' ignored.' }
}

export async function listIgnored(): Promise<{ mac: string; since: string; seen: string | null }[]> {
  const session = await viewer()
  if (!session) return []
  const db = tenantClient()
  const { data } = await db.from('network_device_dismissed').select('mac, created_at').eq('company_id', session.company.id).order('created_at', { ascending: false }).limit(500)
  const rows = (data ?? []) as { mac: string; created_at: string }[]
  const { data: obs } = await db
    .from('network_observations')
    .select('subject, data')
    .eq('company_id', session.company.id)
    .in('subject', rows.map((r) => 'mac:' + r.mac.toUpperCase()))
    .limit(1000)
  const what = new Map<string, string>()
  for (const o of (obs ?? []) as { subject: string; data: { identity?: string; address?: string } }[]) {
    const label = o.data?.identity || o.data?.address
    if (label && !what.has(o.subject)) what.set(o.subject, label)
  }
  return rows.map((r) => ({ mac: r.mac, since: r.created_at, seen: what.get('mac:' + r.mac.toUpperCase()) ?? null }))
}

/** "Bring back": discovery may list it again on its next pass. */
export async function restoreIgnored(mac: string): Promise<DiscoveryResult> {
  const session = await manager()
  if (!session) return { ok: false, error: 'You do not have permission to do that.' }
  await tenantClient().from('network_device_dismissed').delete().eq('company_id', session.company.id).eq('mac', String(mac).toUpperCase())
  revalidatePath(DEVICES)
  return { ok: true, message: 'It will be listed again after the next discovery.' }
}

/* ------------------------------ The map (phase 4) ------------------------------ */

const OVERVIEW = '/dashboard/network/overview'

export async function saveMapPositions(list: { key: string; x: number; y: number }[]): Promise<DiscoveryResult> {
  const session = await manager()
  if (!session) return { ok: false, error: 'You do not have permission to do that.' }
  const rows = list
    .filter((p) => /^(router|olt|device|group)-[\w-]+$/.test(p.key) && Number.isFinite(p.x) && Number.isFinite(p.y))
    .slice(0, 2000)
    .map((p) => ({ company_id: session.company.id, view: 'topology', node_key: p.key, x: p.x, y: p.y, updated_at: new Date().toISOString() }))
  if (rows.length) await tenantClient().from('network_map_positions').upsert(rows, { onConflict: 'company_id,view,node_key' })
  return { ok: true }
}

export async function resetMapPositions(): Promise<DiscoveryResult> {
  const session = await manager()
  if (!session) return { ok: false, error: 'You do not have permission to do that.' }
  await tenantClient().from('network_map_positions').delete().eq('company_id', session.company.id).eq('view', 'topology')
  revalidatePath(OVERVIEW)
  return { ok: true, message: 'The map has been re-arranged.' }
}

/** Draw a connection by hand: the upper end feeds the lower one. */
export async function connectEquipment(up: string, down: string, medium: 'wired' | 'fiber' | 'wireless'): Promise<DiscoveryResult> {
  const session = await manager()
  if (!session) return { ok: false, error: 'You do not have permission to do that.' }
  const parse = (k: string) => {
    const m = /^(router|olt|device)-(\d+)$/.exec(k)
    return m ? { type: m[1] as 'router' | 'olt' | 'device', id: Number(m[2]) } : null
  }
  const a = parse(up)
  const b = parse(down)
  if (!a || !b || (a.type === b.type && a.id === b.id)) return { ok: false, error: 'Choose two different pieces of equipment.' }
  // Both ends must be this company's own equipment (beta gate 2: tenant isolation).
  const TABLE = { router: 'router_tunnels', olt: 'olts', device: 'network_devices' } as const
  for (const e of [a, b]) {
    const { data } = await tenantClient().from(TABLE[e.type]).select('id').eq('company_id', session.company.id).eq('id', e.id).maybeSingle()
    if (!data) return { ok: false, error: 'That equipment was not found.' }
  }
  const { addBelow } = await import('@/lib/network/links')
  const ok = await addBelow(session.company.id, a, b, ['wired', 'fiber', 'wireless'].includes(medium) ? medium : 'wired')
  if (!ok) return { ok: false, error: 'Could not add that connection.' }
  await syncHelpItems(session.company.id)
  revalidatePath(OVERVIEW)
  return { ok: true, message: 'Connection added.' }
}

export async function disconnectLink(linkId: number): Promise<DiscoveryResult> {
  const session = await manager()
  if (!session) return { ok: false, error: 'You do not have permission to do that.' }
  const { removeLink } = await import('@/lib/network/links')
  if (!(await removeLink(session.company.id, Number(linkId)))) return { ok: false, error: 'That connection was not found.' }
  await syncHelpItems(session.company.id)
  revalidatePath(OVERVIEW)
  return { ok: true, message: 'Connection removed.' }
}
