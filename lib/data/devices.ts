import 'server-only'

import { isDeviceKind, type DeviceKind } from '@/lib/network/classify'
import { tenantClient } from '@/lib/supabase/tenant'

/** Devices that are neither routers nor OLTs (migration 0056). */

export type NetworkDevice = {
  id: number
  kind: DeviceKind
  name: string
  brand: string | null
  model: string | null
  ip: string | null
  mac: string | null
  version: string | null
  foundVia: number | null
  foundOn: string | null
  source: 'manual' | 'discovered'
  notes: string | null
  /** 'ap' or 'station', read from the radio itself; null when not read. */
  radioMode: string | null
  /** Migration 0095: when a person looked at it. Null: newly discovered. */
  reviewedAt?: string | null
  /** Migration 0094. */
  serial?: string | null
  modelKey?: string | null
  identifiedBy?: string | null
  /** Migration 0100: this record is a connected router seen a second time. */
  sameAsRouter?: number | null
}

type Row = {
  id: number
  kind: string
  name: string
  brand: string | null
  model: string | null
  ip: string | null
  mac: string | null
  version: string | null
  found_via: number | null
  found_on: string | null
  source: string
  notes: string | null
  radio_mode?: string | null
  reviewed_at?: string | null
  serial?: string | null
  model_key?: string | null
  identified_by?: string | null
  same_as_router?: number | null
}

const BASE = 'id, kind, name, brand, model, ip, mac, version, found_via, found_on, source, notes, radio_mode'
// Migrations 0094/0095; read without them before those run.
const COLUMNS = BASE + ', reviewed_at, serial, model_key, identified_by, same_as_router'

const toDevice = (r: Row): NetworkDevice => ({
  id: r.id,
  kind: isDeviceKind(r.kind) ? r.kind : 'other',
  name: r.name,
  brand: r.brand,
  model: r.model,
  ip: r.ip,
  mac: r.mac,
  version: r.version,
  foundVia: r.found_via,
  foundOn: r.found_on,
  source: r.source === 'discovered' ? 'discovered' : 'manual',
  notes: r.notes,
  radioMode: r.radio_mode ?? null,
  reviewedAt: r.reviewed_at === undefined ? r.reviewed_at : r.reviewed_at,
  serial: r.serial ?? null,
  modelKey: r.model_key ?? null,
  identifiedBy: r.identified_by ?? null,
  sameAsRouter: r.same_as_router ?? null,
})

/** Null means migration 0056 is not applied. */
export async function listDevices(companyId: number): Promise<NetworkDevice[] | null> {
  const out: NetworkDevice[] = []
  const page = 1000
  for (let from = 0; ; from += page) {
    const read = (cols: string) =>
      tenantClient().from('network_devices').select(cols).eq('company_id', companyId).order('kind').order('name').range(from, from + page - 1)
    let { data, error } = await read(COLUMNS)
    if (error && error.code === '42703') ({ data, error } = await read(BASE))
    if (error) {
      if (error.code === 'PGRST205' || error.code === '42P01') return null
      throw new Error('Could not load devices: ' + error.message)
    }
    const rows = (data ?? []) as unknown as Row[]
    out.push(...rows.map(toDevice))
    if (rows.length < page) break
  }
  return out
}

export type NewDevice = {
  kind: DeviceKind
  name: string
  brand?: string | null
  model?: string | null
  ip?: string | null
  mac?: string | null
  version?: string | null
  foundVia?: number | null
  foundOn?: string | null
  source: 'manual' | 'discovered'
  notes?: string | null
}

/**
 * Adds devices, skipping any whose MAC is already recorded for the company.
 * Returns how many were actually added.
 */
export async function addDevices(
  companyId: number,
  createdBy: number | null,
  devices: NewDevice[]
): Promise<{ ok: true; added: number } | { ok: false; error: string }> {
  if (devices.length === 0) return { ok: true, added: 0 }
  const rows = devices.map((d) => ({
    company_id: companyId,
    kind: d.kind,
    name: d.name.slice(0, 120),
    brand: d.brand || null,
    model: d.model || null,
    ip: d.ip || null,
    mac: d.mac ? d.mac.toUpperCase() : null,
    version: d.version || null,
    found_via: d.foundVia ?? null,
    found_on: d.foundOn || null,
    source: d.source,
    notes: d.notes || null,
    created_by: createdBy,
  }))
  const { data, error } = await tenantClient()
    .from('network_devices')
    .upsert(rows, { onConflict: 'company_id,mac', ignoreDuplicates: true })
    .select('id')
  if (error) return { ok: false, error: 'Could not save: ' + error.message }
  return { ok: true, added: (data ?? []).length }
}

export async function updateDeviceKind(companyId: number, id: number, kind: DeviceKind): Promise<boolean> {
  const { data, error } = await tenantClient()
    .from('network_devices')
    // Chosen by a person: a radio's own report no longer changes it
    // (lib/network/radio-jobs.ts#surveyOneRadio).
    .update({ kind, kind_set_by_user: true })
    .eq('company_id', companyId)
    .eq('id', id)
    .select('id')
  return !error && Boolean(data && data.length)
}

export async function deleteDevice(companyId: number, id: number): Promise<boolean> {
  // Remembered by MAC, so the automatic pass does not add it straight back.
  const { data: row } = await tenantClient()
    .from('network_devices')
    .select('mac')
    .eq('company_id', companyId)
    .eq('id', id)
    .maybeSingle()
  const mac = (row as { mac: string | null } | null)?.mac
  if (mac) {
    await tenantClient()
      .from('network_device_dismissed')
      .upsert({ company_id: companyId, mac: mac.toUpperCase() }, { onConflict: 'company_id,mac', ignoreDuplicates: true })
  }
  const { data, error } = await tenantClient()
    .from('network_devices')
    .delete()
    .eq('company_id', companyId)
    .eq('id', id)
    .select('id')
  return !error && Boolean(data && data.length)
}

/** Device id → whether it answered the last checks (migration 0059). Empty before it. */
export async function deviceStatuses(
  companyId: number
): Promise<Map<number, { status: 'up' | 'down'; since: string | null }>> {
  const out = new Map<number, { status: 'up' | 'down'; since: string | null }>()
  const { data, error } = await tenantClient()
    .from('network_devices')
    .select('id, status, status_at')
    .eq('company_id', companyId)
    .not('status', 'is', null)
    .limit(5000)
  if (error) return out
  for (const r of (data ?? []) as { id: number; status: string; status_at: string | null }[]) {
    if (r.status === 'up' || r.status === 'down') out.set(r.id, { status: r.status, since: r.status_at })
  }
  return out
}
