import 'server-only'

import { listRouterTunnels } from '@/lib/data/tunnels'
import { isDemoCompany } from '@/lib/demo'
import { tenantClient } from '@/lib/supabase/tenant'
import { readHandshakes } from '@/lib/tunnels/server'
import { tunnelStatus } from '@/lib/tunnels/status'

/**
 * Routers that still need their setup command run: not connected, or
 * connected with no ISPMan login. One command does both, so one reminder
 * covers both. A router whose status cannot be read (no handshake file) is
 * judged on its login alone rather than called down.
 */
export type RouterNeedingSetup = { id: number; name: string; connected: boolean; hasLogin: boolean }

export async function routersNeedingSetup(companyId: number): Promise<RouterNeedingSetup[]> {
  // The demo company's router is not real; its demo must not open on a setup warning.
  if (await isDemoCompany(companyId)) return []
  try {
    const [tunnels, handshakes, logins] = await Promise.all([
      listRouterTunnels(companyId),
      readHandshakes(),
      tenantClient().from('router_tunnels').select('id').eq('company_id', companyId).not('api_secret', 'is', null),
    ])
    if (logins.error) return []
    const withLogin = new Set(((logins.data ?? []) as { id: number }[]).map((r) => r.id))
    const now = new Date()
    const out: RouterNeedingSetup[] = []
    for (const t of tunnels) {
      if (t.revokedAt) continue
      const { status } = tunnelStatus(t.publicKey, handshakes, now)
      const connected = status === 'up' || status === 'unknown'
      const hasLogin = withLogin.has(t.id)
      if (!connected || !hasLogin) out.push({ id: t.id, name: t.name, connected, hasLogin })
    }
    return out
  } catch {
    return []
  }
}
