import 'server-only'

import { pollTargetsAllCompanies, type PollTarget } from '@/lib/data/router-logins'
import { withRouter, type RouterOsSession } from '@/lib/routeros/api'

/**
 * Cuts a customer off on their router at once, and lets them back on.
 *
 * WHY THIS IS NEEDED. Almost every customer gets their address by DHCP, and
 * RADIUS hands it out until their expiry (Session-Timeout). Disconnect moves
 * the expiry to now, but the router has already given out the address until
 * the old date and does not ask RADIUS again before then: the customer stayed
 * online for days or weeks after being "disconnected". MikroTik cannot drop a
 * DHCP lease by RADIUS (lib/radius/coa.ts), so ISPMan does it on the router.
 *
 * HOW. The customer's address goes on the router's `ispman-disconnected`
 * address list, and one rule in the raw table drops everything from that list.
 * Raw runs before connection tracking and FastTrack, so connections already
 * open are cut too. The list entry times out when the customer's lease would
 * have, so the address is never blocked after it could go to somebody else;
 * by then the lease is gone and RADIUS refuses them on its own.
 *
 * The lease is left alone on purpose: removing it would free the address for
 * another customer while this one's router still uses it.
 *
 * NEVER THROWS. The RADIUS write has already happened; a router that cannot be
 * reached must not undo a disconnection or a reconnection.
 */

const LIST = 'ispman-disconnected'
const RULE = 'ISPMan: drop disconnected customers'
const tag = (customerId: number) => 'ispman-cust-' + customerId

const asTarget = (r: PollTarget) => ({
  host: r.tunnelIp.split('/')[0],
  port: r.login.port,
  user: r.login.user,
  password: r.login.password,
  timeoutMs: 8000,
})

async function routersOf(companyId: number): Promise<PollTarget[]> {
  const { targets } = await pollTargetsAllCompanies()
  return targets.filter((t) => t.companyId === companyId)
}

/** The one raw rule that makes the list mean anything; added once per router. */
async function ensureRule(s: RouterOsSession): Promise<void> {
  const have = await s.command('/ip/firewall/raw/print', '?comment=' + RULE, '=.proplist=.id')
  if (have.length) return
  const first = await s.command('/ip/firewall/raw/print', '=.proplist=.id')
  const words = [
    '/ip/firewall/raw/add',
    '=chain=prerouting',
    '=src-address-list=' + LIST,
    '=action=drop',
    '=comment=' + RULE,
  ]
  if (first[0]?.['.id']) words.push('=place-before=' + first[0]['.id'])
  await s.command(...words)
}

/** "2w13h30m56s" as seconds. */
function seconds(text: string | undefined): number {
  let total = 0
  for (const [, n, u] of (text ?? '').matchAll(/(\d+)([wdhms])/g)) {
    total += Number(n) * ({ w: 604800, d: 86400, h: 3600, m: 60, s: 1 } as Record<string, number>)[u]
  }
  return total
}

export type KickResult = { blocked: string[]; routers: number; errors: string[] }

/** Cuts the customer's device off now on every router of their company that holds a lease for it. */
export async function kickCustomer(companyId: number, customerId: number, mac: string): Promise<KickResult> {
  const out: KickResult = { blocked: [], routers: 0, errors: [] }
  const want = mac.toUpperCase()
  try {
    const routers = await routersOf(companyId)
    out.routers = routers.length
    await Promise.all(
      routers.map(async (r) => {
        try {
          await withRouter(asTarget(r), async (s) => {
            const leases = (await s.command('/ip/dhcp-server/lease/print', '=.proplist=address,active-address,mac-address,active-mac-address,expires-after,status'))
              .filter((l) => (l['active-mac-address'] || l['mac-address'] || '').toUpperCase() === want && (l['active-address'] || l.address))
            if (!leases.length) return
            await ensureRule(s)
            for (const l of leases) {
              const address = (l['active-address'] || l.address || '').trim()
              // Until the lease would have run out, at least an hour, at most 60 days.
              const ttl = Math.min(60 * 86400, Math.max(3600, seconds(l['expires-after'])))
              const old = await s.command('/ip/firewall/address-list/print', '?list=' + LIST, '?address=' + address, '=.proplist=.id')
              for (const o of old) await s.command('/ip/firewall/address-list/remove', '=.id=' + o['.id'])
              await s.command(
                '/ip/firewall/address-list/add',
                '=list=' + LIST,
                '=address=' + address,
                '=timeout=' + ttl + 's',
                '=comment=' + tag(customerId) + ' ' + want
              )
              out.blocked.push(address + ' on ' + r.name)
            }
          })
        } catch (err) {
          out.errors.push(r.name + ': ' + (err instanceof Error ? err.message : String(err)))
        }
      })
    )
  } catch (err) {
    out.errors.push(err instanceof Error ? err.message : String(err))
  }
  return out
}

/**
 * Takes the customer's device off every router's cut-off list. Nothing to do is
 * the usual case. Only entries for this MAC: an old router of theirs that was
 * cut off when their MAC changed stays blocked.
 */
export async function unblockCustomer(companyId: number, customerId: number, mac: string | null): Promise<number> {
  let removed = 0
  try {
    const routers = await routersOf(companyId)
    await Promise.all(
      routers.map(async (r) => {
        try {
          await withRouter(asTarget(r), async (s) => {
            const rows = (await s.command('/ip/firewall/address-list/print', '?list=' + LIST, '=.proplist=.id,comment'))
              .filter((x) => {
                const [who, m] = (x.comment ?? '').split(' ')
                return who === tag(customerId) && (!mac || (m ?? '').toUpperCase() === mac.toUpperCase())
              })
            for (const x of rows) {
              await s.command('/ip/firewall/address-list/remove', '=.id=' + x['.id'])
              removed += 1
            }
          })
        } catch {
          // An unreachable router keeps its entry until the entry times out.
        }
      })
    )
  } catch {
    // Same: never stop a payment or a reconnection.
  }
  return removed
}
