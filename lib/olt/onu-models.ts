import 'server-only'

import { oltWithLogin } from '@/lib/data/olts'
import { oltRouterLogin as routerLoginFor } from '@/lib/olt/demo'
import { oltDriver } from '@/lib/olt'
import { oltForwardPort } from '@/lib/olt/forward'
import { tenantClient } from '@/lib/supabase/tenant'

/**
 * EACH ONU'S REAL MODEL, FROM THE ONU ITSELF (owner, 16 Dec 2026).
 *
 * The OLT registers an ONU under a type: often "GENERIC", or a profile named
 * after one model and used for every ONU ("ZTE-F622"). That type is what an
 * ONU gets on record when it is first seen, and it is often wrong. The ONU
 * itself knows what it is, and the OLT will ask it: on a ZTE,
 * `show gpon remote-onu equip`. Reads only.
 *
 * Each ONU is read once, again after 30 days, and an ONU that did not answer
 * (offline) is tried again the next day. A few dozen per OLT per pass, so the
 * whole list fills in over a few hours without keeping an OLT busy.
 *
 * survey_at / survey_note on network_devices (migration 0081) record when.
 */

const PER_OLT = 40

export async function readOnuModels(budgetMs: number): Promise<{ read: number; named: number }> {
  const stopAt = Date.now() + budgetMs
  const db = tenantClient()
  const { data: olts, error } = await db.from('olts').select('id, company_id').order('id')
  if (error || !olts?.length) return { read: 0, named: 0 }

  const now = Date.now()
  const monthAgo = new Date(now - 30 * 86_400_000).toISOString()
  const dayAgo = new Date(now - 86_400_000).toISOString()
  let read = 0
  let named = 0

  for (const o of olts as { id: number; company_id: number }[]) {
    if (Date.now() + 20_000 > stopAt) break
    const { data: rows } = await db
      .from('network_devices')
      .select('id, onu_ref, model, survey_at, survey_note')
      .eq('company_id', o.company_id)
      .eq('olt_id', o.id)
      .eq('kind', 'onu')
      .not('onu_ref', 'is', null)
      .or('survey_at.is.null,survey_at.lt.' + monthAgo + ',and(survey_note.not.is.null,survey_at.lt.' + dayAgo + ')')
      .order('survey_at', { ascending: true, nullsFirst: true })
      .limit(PER_OLT)
    const list = (rows ?? []) as unknown as { id: number; onu_ref: string; model: string | null }[]
    if (!list.length) continue

    const found = await oltWithLogin(o.company_id, o.id)
    if (!found) continue
    const driver = oltDriver(found.olt.brand)
    const router = await routerLoginFor(o.company_id, found.olt.tunnelId).catch(() => null)
    if (!driver || !router) continue
    const target = { host: router.tunnelIp, port: found.olt.forwardPort ?? oltForwardPort(found.olt.id) }
    const oltStop = Math.min(stopAt - 5_000, Date.now() + 60_000)

    let models: Record<string, string | null> = {}
    try {
      if (driver.onuModels) {
        models = await driver.onuModels(target, found.login, list.map((r) => r.onu_ref), oltStop)
      } else {
        // One at a time through the full read; only a handful per pass.
        for (const r of list.slice(0, 5)) {
          if (Date.now() > oltStop) break
          const d = await driver.onuDetail(target, found.login, r.onu_ref).catch(() => null)
          models[r.onu_ref] = d ? d.model : null
        }
      }
    } catch (err) {
      console.error('[onu-models]', found.olt.name + ':', err instanceof Error ? err.message : String(err))
      continue
    }

    const at = new Date().toISOString()
    for (const r of list) {
      if (!(r.onu_ref in models)) continue
      read += 1
      const m = (models[r.onu_ref] ?? '').trim().slice(0, 80)
      if (m && m.toUpperCase() !== 'GENERIC') {
        const patch: Record<string, unknown> = { survey_at: at, survey_note: null }
        if (m !== r.model) {
          patch.model = m
          named += 1
        }
        await db.from('network_devices').update(patch).eq('id', r.id)
      } else {
        await db.from('network_devices').update({ survey_at: at, survey_note: 'The ONU did not say its model (it may be offline).' }).eq('id', r.id)
      }
    }
  }
  if (read) console.log('[onu-models] read', read, 'ONUs,', named, 'given their real model')
  return { read, named }
}
