'use server'

import { revalidatePath } from 'next/cache'

import { backupOlt, startJob } from '@/lib/olt/jobs'
import { can } from '@/lib/permissions'
import { getSession } from '@/lib/session'
import { tenantClient } from '@/lib/supabase/tenant'

export type OltBackupRow = { id: number; takenAt: string; reason: string; by: string | null; bytes: number }

export type OltJobView = {
  id: number
  kind: string
  status: 'running' | 'done' | 'failed'
  step: string | null
  done: number
  total: number
  error: string | null
  result: Record<string, unknown> | null
  backupId: number | null
  startedAt: string
  finishedAt: string | null
  startedBy: string | null
  params: Record<string, unknown> | null
}

async function manager() {
  const session = await getSession()
  return can(session.profile.role, 'manage_router_tunnels') ? session : null
}

export async function listOltBackups(oltId: number): Promise<OltBackupRow[]> {
  const session = await getSession()
  const { data } = await tenantClient()
    .from('olt_backups')
    .select('id, taken_at, reason, taken_by, bytes')
    .eq('company_id', session.company.id)
    .eq('olt_id', Number(oltId))
    .order('taken_at', { ascending: false })
    .limit(60)
  return ((data ?? []) as { id: number; taken_at: string; reason: string; taken_by: string | null; bytes: number }[]).map((r) => ({
    id: Number(r.id),
    takenAt: r.taken_at,
    reason: r.reason,
    by: r.taken_by,
    bytes: r.bytes,
  }))
}

export async function backupOltNow(oltId: number): Promise<{ ok: true } | { ok: false; error: string }> {
  const session = await manager()
  if (!session) return { ok: false, error: 'You do not have permission to back up this OLT.' }
  try {
    await backupOlt(session.company.id, Number(oltId), 'manual', session.profile.email)
  } catch (err) {
    return { ok: false, error: 'Could not back up the OLT: ' + (err as Error).message }
  }
  revalidatePath('/dashboard/network/olts/' + oltId)
  return { ok: true }
}

const JOB_COLS = 'id, kind, status, step, done, total, error, result, params, backup_id, started_at, finished_at, started_by'

export async function latestOltJob(oltId: number): Promise<OltJobView | null> {
  return (await oltJobs(oltId, 1))[0] ?? null
}

/** The OLT's jobs, newest first: the maintenance history. */
export async function oltJobs(oltId: number, limit = 15): Promise<OltJobView[]> {
  const session = await getSession()
  const { data } = await tenantClient()
    .from('olt_jobs')
    .select(JOB_COLS)
    .eq('company_id', session.company.id)
    .eq('olt_id', Number(oltId))
    .order('started_at', { ascending: false })
    .limit(Math.min(50, limit))
  return ((data ?? []) as Record<string, unknown>[]).map(view)
}

function view(r: Record<string, unknown>): OltJobView {
  return {
    id: Number(r.id),
    kind: String(r.kind),
    status: r.status as OltJobView['status'],
    step: (r.step as string | null) ?? null,
    done: Number(r.done) || 0,
    total: Number(r.total) || 0,
    error: (r.error as string | null) ?? null,
    result: (r.result as Record<string, unknown> | null) ?? null,
    backupId: r.backup_id == null ? null : Number(r.backup_id),
    startedAt: String(r.started_at),
    finishedAt: (r.finished_at as string | null) ?? null,
    startedBy: (r.started_by as string | null) ?? null,
    params: (r.params as Record<string, unknown> | null) ?? null,
  }
}

export async function startCardSetup(oltId: number, slot: number) {
  const session = await manager()
  if (!session) return { ok: false as const, error: 'You do not have permission to change this OLT.' }
  return startJob(session.company.id, Number(oltId), 'card-replace', { slot: Number(slot) }, session.profile.email)
}

export async function startSettingsRepair(oltId: number, slot: number | null, port: number | null) {
  const session = await manager()
  if (!session) return { ok: false as const, error: 'You do not have permission to change this OLT.' }
  const params: { slot?: number; port?: number } = {}
  if (slot != null) params.slot = Number(slot)
  if (port != null) params.port = Number(port)
  return startJob(session.company.id, Number(oltId), 'repair-settings', params, session.profile.email)
}

export async function startCardPrepare(oltId: number, slot: number) {
  const session = await manager()
  if (!session) return { ok: false as const, error: 'You do not have permission to change this OLT.' }
  return startJob(session.company.id, Number(oltId), 'card-prepare', { slot: Number(slot) }, session.profile.email)
}
