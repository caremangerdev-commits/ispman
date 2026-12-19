import 'server-only'

import { tenantClient } from '@/lib/supabase/tenant'

export type HotspotPlan = {
  id: number
  name: string
  price: number
  minutes: number
  dataMb: number | null
  speedDownMbps: number | null
  speedUpMbps: number | null
  archived: boolean
}

export type HotspotBatch = {
  id: number
  planId: number | null
  planName: string
  price: number
  minutes: number
  dataMb: number | null
  speedDownMbps: number | null
  speedUpMbps: number | null
  quantity: number
  note: string | null
  createdByName: string | null
  createdAt: string
  voided: boolean
}

export type HotspotVoucher = { id: number; code: string; voided: boolean }

const num = (v: unknown) => (v == null ? null : Number(v))

/** True once migration 0087 is applied. */
export async function hotspotReady(): Promise<boolean> {
  const { error } = await tenantClient().from('hotspot_plans').select('id').limit(1)
  return !error
}

export async function listPlans(companyId: number, includeArchived = false): Promise<HotspotPlan[]> {
  let q = tenantClient()
    .from('hotspot_plans')
    .select('id, name, price, minutes, data_mb, speed_down_mbps, speed_up_mbps, archived_at')
    .eq('company_id', companyId)
    .order('minutes')
  if (!includeArchived) q = q.is('archived_at', null)
  const { data } = await q
  return ((data ?? []) as Record<string, unknown>[]).map((r) => ({
    id: Number(r.id),
    name: String(r.name),
    price: Number(r.price) || 0,
    minutes: Number(r.minutes),
    dataMb: num(r.data_mb),
    speedDownMbps: num(r.speed_down_mbps),
    speedUpMbps: num(r.speed_up_mbps),
    archived: r.archived_at != null,
  }))
}

export async function getPlan(companyId: number, id: number): Promise<HotspotPlan | null> {
  const plans = await listPlans(companyId, true)
  return plans.find((p) => p.id === id) ?? null
}

const BATCH_COLS =
  'id, plan_id, plan_name, price, minutes, data_mb, speed_down_mbps, speed_up_mbps, quantity, note, created_by_name, created_at, voided_at'

function toBatch(r: Record<string, unknown>): HotspotBatch {
  return {
    id: Number(r.id),
    planId: num(r.plan_id),
    planName: String(r.plan_name),
    price: Number(r.price) || 0,
    minutes: Number(r.minutes),
    dataMb: num(r.data_mb),
    speedDownMbps: num(r.speed_down_mbps),
    speedUpMbps: num(r.speed_up_mbps),
    quantity: Number(r.quantity),
    note: (r.note as string | null) ?? null,
    createdByName: (r.created_by_name as string | null) ?? null,
    createdAt: String(r.created_at),
    voided: r.voided_at != null,
  }
}

export async function listBatches(companyId: number, limit = 100): Promise<HotspotBatch[]> {
  const { data } = await tenantClient()
    .from('hotspot_batches')
    .select(BATCH_COLS)
    .eq('company_id', companyId)
    .order('created_at', { ascending: false })
    .limit(limit)
  return ((data ?? []) as Record<string, unknown>[]).map(toBatch)
}

export async function getBatch(companyId: number, id: number): Promise<HotspotBatch | null> {
  const { data } = await tenantClient()
    .from('hotspot_batches')
    .select(BATCH_COLS)
    .eq('company_id', companyId)
    .eq('id', id)
    .maybeSingle()
  return data ? toBatch(data as Record<string, unknown>) : null
}

export async function batchVouchers(companyId: number, batchId: number): Promise<HotspotVoucher[]> {
  const out: HotspotVoucher[] = []
  for (let from = 0; ; from += 1000) {
    const { data } = await tenantClient()
      .from('hotspot_vouchers')
      .select('id, code, voided_at')
      .eq('company_id', companyId)
      .eq('batch_id', batchId)
      .order('id')
      .range(from, from + 999)
    const rows = (data ?? []) as { id: number; code: string; voided_at: string | null }[]
    out.push(...rows.map((r) => ({ id: Number(r.id), code: r.code, voided: r.voided_at != null })))
    if (rows.length < 1000) break
  }
  return out
}

/** Every code of the company's batches made in the last `days` days. */
export async function recentCodes(companyId: number, days = 90): Promise<{ code: string; batchId: number }[]> {
  const since = new Date(Date.now() - days * 86_400_000).toISOString()
  const out: { code: string; batchId: number }[] = []
  for (let from = 0; ; from += 1000) {
    const { data } = await tenantClient()
      .from('hotspot_vouchers')
      .select('code, batch_id')
      .eq('company_id', companyId)
      .is('voided_at', null)
      .gte('created_at', since)
      .order('id')
      .range(from, from + 999)
    const rows = (data ?? []) as { code: string; batch_id: number }[]
    out.push(...rows.map((r) => ({ code: r.code, batchId: Number(r.batch_id) })))
    if (rows.length < 1000) break
  }
  return out
}

/** Finds one code of this company, for the search box. */
export async function findVoucher(companyId: number, code: string): Promise<{ id: number; batchId: number } | null> {
  const { data } = await tenantClient()
    .from('hotspot_vouchers')
    .select('id, batch_id')
    .eq('company_id', companyId)
    .eq('code', code.trim().toLowerCase())
    .maybeSingle()
  const r = data as { id: number; batch_id: number } | null
  return r ? { id: Number(r.id), batchId: Number(r.batch_id) } : null
}

/** "1 hour", "3 days", "90 minutes". */
export function durationLabel(minutes: number): string {
  const plural = (n: number, w: string) => n + ' ' + w + (n === 1 ? '' : 's')
  if (minutes % 1440 === 0) return plural(minutes / 1440, 'day')
  if (minutes % 60 === 0) return plural(minutes / 60, 'hour')
  return plural(minutes, 'minute')
}

/** "5 GB", "500 MB", or null for no limit. */
export function dataLabel(mb: number | null): string | null {
  if (!mb) return null
  return mb % 1024 === 0 ? mb / 1024 + ' GB' : mb + ' MB'
}

export function speedLabel(down: number | null, up: number | null): string | null {
  if (!down || !up) return null
  return down + '/' + up + ' Mbps'
}

/** The current time, for working out what has run out on a page render. */
export function nowMs(): number {
  return Date.now()
}
