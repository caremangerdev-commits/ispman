import 'server-only'

import { backupOlt } from '@/lib/olt/jobs'
import type { CliTarget } from '@/lib/olt/telnet'
import type { OltChangePlan, OltConfigChange, OltDriver, OltInfo, OltLogin } from '@/lib/olt/types'
import { createAdminClient } from '@/lib/supabase/admin'

/**
 * THE OLT SAFETY ENGINE (OLT track, stage A; agreed with ChatGPT 23 Dec 2026,
 * docs/network-upgrade.md). Every settings change and every undo goes
 * through safeChange:
 *
 *   1. Lock the OLT (in the database, one change at a time).
 *   2. Plan again from what the OLT says now. If that differs from what the
 *      person approved, stop and show the new plan: the OLT changed since.
 *   3. Back up its configuration and check the backup is complete. No backup,
 *      no change.
 *   4. Run the commands. A timeout is never retried blindly: the OLT is read
 *      back to see what happened.
 *   5. Read the OLT back and check the change is there.
 *   6. Decide what can be done next: Undo available / Recovery required /
 *      Manual recovery required — never promise an undo that is not safe.
 *   7. Record every step in olt_changes, with no passwords in it.
 *
 * A change cut off by a server restart is marked "uncertain" and checked by
 * reading the OLT, never by running its commands again (recoverInterrupted).
 * Until a person marks it checked, no further change runs on that OLT.
 *
 * The five failure cases (ChatGPT, 23 Dec 2026): a crash holding the lock
 * (blocked until checked); a lost reply (read back, never retried); a change
 * made on the OLT by hand (approved plan refused); customers dropping after a
 * change that "worked" (ONUs online before and after, reported as a failure);
 * undo after a later change (refused, and planned fresh from the OLT's
 * current state where the change can be reversed by kind).
 */

export type Risk = 'low' | 'moderate' | 'high' | 'critical'
export type Recovery = 'undo_available' | 'recovery_required' | 'manual_recovery' | 'nothing_changed'

/** How much harm a change can do, by kind. */
export function riskOf(change: OltConfigChange): Risk {
  switch (change.kind) {
    case 'port-description':
    case 'speed-add':
      return 'low'
    case 'vlan-add':
    case 'uplink-vlan-add':
    case 'pon-enable':
    case 'speed-remove':
      return 'moderate'
    case 'vlan-remove':
    case 'uplink-vlan-remove':
    case 'pon-disable':
      return 'high'
    case 'uplink-mode':
    case 'uplink-pvid':
      return 'critical'
  }
}

export const RISK_LABEL: Record<Risk, string> = {
  low: 'Low risk',
  moderate: 'Moderate risk',
  high: 'High risk: customers may lose service',
  critical: 'Critical: can cut ISPMan off from this OLT',
}

/** Changes that can cut ISPMan's own way in: undo may not be reachable afterwards. */
const TOUCHES_MANAGEMENT = new Set<OltConfigChange['kind']>(['uplink-mode', 'uplink-pvid', 'uplink-vlan-remove'])

const LOCK_STALE_MS = 15 * 60_000
const db = () => createAdminClient()

async function lock(companyId: number, oltId: number, holder: string): Promise<boolean> {
  const { error } = await db().from('olt_locks').insert({ olt_id: oltId, company_id: companyId, holder })
  if (!error) return true
  // Left behind by a crash: take it over.
  const { data } = await db()
    .from('olt_locks')
    .update({ holder, locked_at: new Date().toISOString() })
    .eq('olt_id', oltId)
    .lt('locked_at', new Date(Date.now() - LOCK_STALE_MS).toISOString())
    .select('olt_id')
  return Boolean(data?.length)
}

async function unlock(oltId: number, holder: string): Promise<void> {
  await db().from('olt_locks').delete().eq('olt_id', oltId).eq('holder', holder)
}

/** True when the OLT, as read now, shows the change. 'unknown' when it cannot be told from a reading. */
export function changeVisible(info: OltInfo, change: OltConfigChange): boolean | 'unknown' {
  const vlans = info.vlans
  const uplink = (p: string) => info.uplinks?.find((u) => u.name === p)
  const vlanOnPort = (p: string, v: number) =>
    vlans?.some((x) => x.id === v && [x.tagged, x.untagged].some((list) => (list ?? '').split(/[ ,]+/).some((name) => name === p || p.endsWith(name))))
  switch (change.kind) {
    case 'vlan-add':
      return vlans ? vlans.some((v) => v.id === change.vlan) : 'unknown'
    case 'vlan-remove':
      return vlans ? !vlans.some((v) => v.id === change.vlan) : 'unknown'
    case 'uplink-vlan-add':
      return vlans ? Boolean(vlanOnPort(change.port, change.vlan)) : 'unknown'
    case 'uplink-vlan-remove':
      return vlans ? !vlanOnPort(change.port, change.vlan) : 'unknown'
    case 'pon-enable':
    case 'pon-disable': {
      const p = info.ponPorts?.find((x) => x.name === change.port)
      return p ? p.enabled === (change.kind === 'pon-enable') : 'unknown'
    }
    case 'uplink-mode': {
      const u = uplink(change.port)
      return u?.mode ? u.mode === change.mode : 'unknown'
    }
    case 'uplink-pvid': {
      const u = uplink(change.port)
      return u?.pvid != null ? u.pvid === change.vlan : 'unknown'
    }
    case 'speed-add':
    case 'speed-remove': {
      const has = info.speedProfiles?.some((s) => s.name === change.name && s.direction === change.direction)
      if (!info.speedProfiles) return 'unknown'
      return change.kind === 'speed-add' ? Boolean(has) : !has
    }
    case 'port-description': {
      const d = info.uplinks?.find((u) => u.name === change.port)?.description ?? info.ponPorts?.find((p) => p.name === change.port)?.description
      return d == null ? 'unknown' : d === change.text
    }
  }
}

/** The opposite change, where it can be worked out from the change alone. */
export function inverseOf(c: OltConfigChange): OltConfigChange | null {
  switch (c.kind) {
    case 'vlan-add': return { kind: 'vlan-remove', vlan: c.vlan }
    case 'uplink-vlan-add': return { kind: 'uplink-vlan-remove', port: c.port, vlan: c.vlan }
    case 'pon-enable': return { kind: 'pon-disable', port: c.port }
    case 'pon-disable': return { kind: 'pon-enable', port: c.port }
    case 'speed-add': return { kind: 'speed-remove', direction: c.direction, name: c.name }
    default: return null // needs the value before the change: the stored undo commands are used
  }
}

const onlineOnus = (info: OltInfo) => (info.onus ? Math.max(0, info.onus.authorised - info.onus.offline) : null)

/** A change cut off part way that nobody has checked yet: blocks writes on that OLT. */
export async function uncheckedChange(oltId: number): Promise<{ id: number; summary: string } | null> {
  const { data } = await db()
    .from('olt_changes')
    .select('id, summary')
    .eq('olt_id', oltId)
    .or('status.in.(uncertain,backing_up,applying,verifying),and(status.eq.failed,recovery.neq.nothing_changed)')
    .is('reconciled_at', null)
    .order('made_at', { ascending: false })
    .limit(1)
  return ((data ?? []) as { id: number; summary: string }[])[0] ?? null
}

export type SafeResult =
  | { ok: true; changeId: number; summary: string; verified: boolean | 'unknown'; recovery: Recovery }
  | { ok: false; error: string; changeId?: number; recovery?: Recovery; replan?: OltChangePlan }

type Reach = { olt: { id: number; name: string; brand: string }; driver: OltDriver; target: CliTarget; login: OltLogin }

const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i])

/**
 * One settings change (or one undo, with `undo` set), safely. `approved` is
 * the list of commands the person saw in the preview; when the OLT has moved
 * on and the plan differs, nothing runs and the new plan comes back.
 */
export async function safeChange(input: {
  companyId: number
  r: Reach
  by: string | null
  change?: OltConfigChange
  approved?: string[] | null
  undo?: { of: number; summary: string; commands: string[]; change: OltConfigChange | null }
}): Promise<SafeResult> {
  const { companyId, r, by } = input
  const holder = 'change-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8)
  if (r.olt.brand !== 'zte') {
    // Stage A is proven on ZTE first: its backup is read the same way the
    // card jobs read it. Other makes join once their backup is tested.
    return { ok: false, error: 'ISPMan cannot back up this make of OLT yet, so it will not change its settings. This comes next.' }
  }
  if (!(await lock(companyId, r.olt.id, holder))) {
    return { ok: false, error: 'Another change is being made on this OLT. Try again in a moment.' }
  }
  const stuck = await uncheckedChange(r.olt.id)
  if (stuck) {
    await unlock(r.olt.id, holder)
    return {
      ok: false,
      error: 'An earlier change ("' + stuck.summary + '") was cut off part way and has not been checked. ' +
        'Look at the OLT, then mark it checked under History. Nothing was run.',
    }
  }
  let changeId: number | undefined
  let ran = false
  try {
    // 2. Plan from the OLT as it is now.
    let before: OltInfo | null = null
    try { before = await r.driver.inspect(r.target, r.login) } catch { before = null }
    let plan: OltChangePlan
    let change: OltConfigChange | null = input.change ?? null
    if (input.undo) {
      // Undo: only while the OLT still shows the change, planned fresh where possible.
      const was = input.undo.change
      if (was && before && changeVisible(before, was) === false) {
        return { ok: false, error: 'The OLT no longer has this change (it was altered since). Nothing was run.' }
      }
      const inv = was ? inverseOf(was) : null
      if (inv) {
        const fresh = await r.driver.planChange!(r.target, r.login, inv)
        plan = { summary: 'Undid: ' + input.undo.summary, commands: fresh.commands, undo: fresh.undo }
        change = inv
      } else {
        plan = { summary: 'Undid: ' + input.undo.summary, commands: input.undo.commands, undo: [] }
      }
    } else {
      plan = await r.driver.planChange!(r.target, r.login, input.change!)
      if (input.approved && !same(input.approved, plan.commands)) {
        return { ok: false, error: 'The OLT changed since you looked. Nothing was run. Check the new commands and approve again.', replan: plan }
      }
    }
    const onusBefore = before ? onlineOnus(before) : null
    const risk: Risk = change ? riskOf(change) : 'moderate'

    const { data: row, error: rowErr } = await db()
      .from('olt_changes')
      .insert({
        company_id: companyId, olt_id: r.olt.id, made_by: by, summary: plan.summary, commands: plan.commands, undo: plan.undo,
        undo_of: input.undo?.of ?? null, status: 'backing_up', risk, change, onus_before: onusBefore,
      })
      .select('id')
      .single()
    if (rowErr) throw new Error('Could not record the change: ' + rowErr.message)
    changeId = Number((row as { id: number }).id)
    const step = (patch: Record<string, unknown>) => db().from('olt_changes').update(patch).eq('id', changeId!)

    // 3. Back up, and check the backup is whole.
    let backupId: number
    try {
      backupId = await backupOlt(companyId, r.olt.id, 'Before: ' + plan.summary, by)
      const { data: b } = await db().from('olt_backups').select('bytes, config').eq('id', backupId).maybeSingle()
      const bb = b as { bytes: number | null; config: string | null } | null
      if (!bb?.config || bb.config.length < 200 || !/\nend\s*$/.test(bb.config)) throw new Error('The backup came back incomplete.')
    } catch (err) {
      await step({ status: 'failed', recovery: 'nothing_changed', error: 'No backup: ' + (err instanceof Error ? err.message : String(err)), finished_at: new Date().toISOString() })
      return { ok: false, changeId, recovery: 'nothing_changed', error: 'The backup could not be taken, so nothing was changed. ' + (err instanceof Error ? err.message : '') }
    }

    // 4. Run.
    await step({ status: 'applying', backup_id: backupId })
    let runError: string | null = null
    try {
      ran = true
      const n = await r.driver.runCommands!(r.target, r.login, plan.commands)
      await step({ journal: plan.commands.map((c, i) => ({ command: c, result: i < n ? 'ok' : 'not run' })) })
    } catch (err) {
      runError = err instanceof Error ? err.message : String(err)
      // Not retried: what happened is read back below.
      await step({ journal: plan.commands.map((c) => ({ command: c, result: 'uncertain' })), error: runError })
    }

    // 5. Read back.
    await step({ status: 'verifying' })
    let verified: boolean | 'unknown' = 'unknown'
    let onusAfter: number | null = null
    try {
      const info = await r.driver.inspect(r.target, r.login)
      verified = change ? changeVisible(info, change) : 'unknown'
      onusAfter = onlineOnus(info)
    } catch {
      verified = 'unknown'
    }
    // Customers dropping is a failure even when the setting took.
    const dropped = onusBefore != null && onusAfter != null ? onusBefore - onusAfter : 0
    const lostService = dropped >= Math.max(3, Math.ceil((onusBefore ?? 0) * 0.05))

    // 6. What can be done next.
    const touchesMgmt = change ? TOUCHES_MANAGEMENT.has(change.kind) : false
    let recovery: Recovery
    let status: 'done' | 'failed' | 'uncertain'
    if (!runError && verified !== false) {
      status = 'done'
      recovery = plan.undo.length ? 'undo_available' : touchesMgmt ? 'manual_recovery' : 'recovery_required'
    } else if (runError && verified === true) {
      status = 'done'
      recovery = plan.undo.length ? 'undo_available' : 'recovery_required'
    } else {
      status = runError && verified === 'unknown' ? 'uncertain' : 'failed'
      recovery = touchesMgmt ? 'manual_recovery' : 'recovery_required'
    }
    const verifyText =
      (verified === true ? 'The OLT shows the change.' : verified === false ? 'The OLT does not show the change.' : 'Could not be checked from a reading.') +
      (lostService ? ' ONUs online fell from ' + onusBefore + ' to ' + onusAfter + ' right after.' : '')
    await step({ status, recovery, verify: verifyText, onus_after: onusAfter, finished_at: new Date().toISOString() })
    if (status === 'done' && lostService) {
      return {
        ok: false, changeId, recovery,
        error: 'The change was made, but ONUs online fell from ' + onusBefore + ' to ' + onusAfter + ' right after. ' +
          (recovery === 'undo_available' ? 'Undo it under History if this is the cause.' : 'Restore the backup taken just before if this is the cause.'),
      }
    }
    if (status === 'done') return { ok: true, changeId, summary: plan.summary, verified, recovery }
    return {
      ok: false, changeId, recovery,
      error: (runError ? 'The OLT stopped part way: ' + runError + '. ' : 'The OLT does not show the change. ') +
        'A backup was taken just before; restore it from Backups if service is affected.',
    }
  } catch (err) {
    if (changeId) {
      await db().from('olt_changes').update({
        status: ran ? 'uncertain' : 'failed', recovery: ran ? 'recovery_required' : 'nothing_changed',
        error: err instanceof Error ? err.message : String(err), finished_at: new Date().toISOString(),
      }).eq('id', changeId)
    }
    return { ok: false, changeId, error: err instanceof Error ? err.message : String(err) }
  } finally {
    await unlock(r.olt.id, holder)
  }
}

/**
 * Changes a server restart cut off: marked uncertain, never run again. The
 * next look at the OLT shows what state it is in; the person decides.
 */
export async function recoverInterrupted(): Promise<number> {
  const { data } = await db()
    .from('olt_changes')
    .update({ status: 'uncertain', recovery: 'recovery_required', error: 'Interrupted (the server restarted). Not run again; check the OLT.', finished_at: new Date().toISOString() })
    .in('status', ['backing_up', 'applying', 'verifying'])
    .lt('made_at', new Date(Date.now() - LOCK_STALE_MS).toISOString())
    .select('id')
  return data?.length ?? 0
}
