import 'server-only'

import { getEnabledGateway } from '@/lib/data/payment-gateways'
import type { PollTarget } from '@/lib/data/router-logins'
import { radiusPool } from '@/lib/radius-db'
import { withRouter, type RouterOsSession } from '@/lib/routeros/api'

/**
 * "Show page to disconnected customers": the per-router switch.
 *
 * Turning it on puts on the router everything deploy/freeradius/
 * suspended-router-setup.md describes (worked out by hand on WCN's CCR1036,
 * 11 Nov 2026), reads it back, and only then turns on the router's row in the
 * RADIUS database's ispman_walled_garden table. That order matters: the row is
 * a promise that the restricted range and its firewall are in place, and an
 * expired customer accepted onto a router without them gets full internet.
 *
 * Turning it off goes the other way: the RADIUS row first, so no new customer
 * lands in the range, then everything ISPMan added, found by its comment.
 * Nothing else on the router is touched.
 *
 * TAKES OVER WHAT IS THERE. The CCR1036 already has the November setup under
 * other comments; those are recognised, given the standard comment and kept,
 * not added a second time.
 */

export const POOL = 'SUSPENDED'
const LIST = 'ISPMAN-ALLOW'
const TAG = 'ISPMan cut-off'
const C = {
  pool: TAG,
  gateway: TAG + ': gateway',
  network: TAG + ': network',
  notice: TAG + ': notice page',
  payment: TAG + ': payment site',
  redirect: TAG + ': redirect',
  allow: TAG + ': allow',
  block: TAG + ': block',
} as const

/** The November hand setup on the CCR1036, recognised and taken over. */
const LEGACY: Record<string, string[]> = {
  gateway: ['ISPMan suspended'],
  network: ['ISPMan suspended'],
  notice: ['ISPMan notice page'],
  payment: ['payment gateway'],
  redirect: ['ISPMan: suspended -> notice page'],
  allow: ['ISPMan: suspended may reach the portal'],
  block: ['ISPMan: suspended may reach nothing else'],
}

const is = (key: keyof typeof C, comment: string | undefined) =>
  comment === C[key] || (LEGACY[key] ?? []).includes(comment ?? '')

/** The server the notice page answers on: the WireGuard endpoint's host. */
export function noticeAddress(): string | null {
  const explicit = (process.env.NOTICE_PAGE_ADDRESS ?? '').trim()
  if (explicit) return explicit
  const ep = (process.env.WG_SERVER_ENDPOINT ?? '').trim()
  const host = ep.replace(/:\d+$/, '')
  return /^\d+\.\d+\.\d+\.\d+$/.test(host) ? host : null
}

/** 10.99.<last octet of the tunnel address>. */
export function cutoffPrefix(tunnelIp: string): string | null {
  const m = /^10\.250\.0\.(\d{1,3})$/.exec(tunnelIp.split('/')[0])
  if (!m) return null
  const n = Number(m[1])
  return n >= 1 && n <= 254 ? '10.99.' + n : null
}

function ipInt(ip: string): number | null {
  const p = ip.split('.').map(Number)
  if (p.length !== 4 || p.some((x) => !Number.isInteger(x) || x < 0 || x > 255)) return null
  return ((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3]
}

/** Whether an address, CIDR or "a-b" range overlaps the /24 starting at base. */
function overlaps(value: string, base: number): boolean {
  const lo = base
  const hi = base + 255
  for (const part of value.split(',')) {
    const v = part.trim()
    let a: number | null
    let b: number | null
    if (v.includes('-')) {
      const [x, y] = v.split('-')
      a = ipInt(x.trim())
      b = ipInt(y.trim())
    } else {
      const [ip, bits] = v.split('/')
      const start = ipInt(ip)
      const n = bits === undefined ? 32 : Number(bits)
      if (start === null || !Number.isInteger(n)) continue
      const size = 2 ** (32 - n)
      a = Math.floor(start / size) * size
      b = a + size - 1
    }
    if (a !== null && b !== null && a <= hi && b >= lo) return true
  }
  return false
}

export type CutoffState = {
  state: 'off' | 'on' | 'test' | 'partial'
  /** What is missing or wrong, in plain words. Empty when whole or wholly off. */
  missing: string[]
  /** The customer bridge in use, or the choices when there is more than one. */
  bridge: string | null
  bridges: string[]
  prefix: string | null
  /** RADIUS row: on, and only for these identities (test). */
  radius: { enabled: boolean; onlyMacs: string[] } | null
  paymentHosts: string[]
}

type Row = Record<string, string | undefined>

async function readAll(s: RouterOsSession) {
  const [addresses, pools, servers, networks, list, nat, filter] = await Promise.all([
    s.command('/ip/address/print', '=.proplist=.id,address,interface,comment'),
    s.command('/ip/pool/print', '=.proplist=.id,name,ranges,comment'),
    s.command('/ip/dhcp-server/print', '=.proplist=name,interface,use-radius,disabled'),
    s.command('/ip/dhcp-server/network/print', '=.proplist=.id,address,gateway,dns-server,comment'),
    s.command('/ip/firewall/address-list/print', '?list=' + LIST, '=.proplist=.id,address,comment,dynamic'),
    s.command('/ip/firewall/nat/print', '=.proplist=.id,comment,chain,src-address,protocol,dst-port,action,to-addresses,to-ports,disabled'),
    s.command('/ip/firewall/filter/print', '=.proplist=.id,comment,chain,src-address,dst-address-list,action,disabled,dynamic'),
  ])
  return { addresses, pools, servers, networks, list, nat, filter } as Record<string, Row[]>
}

/** The interfaces whose DHCP server checks customers with RADIUS. */
function radiusBridges(servers: Row[]): string[] {
  return [
    ...new Set(
      servers
        .filter((r) => r['use-radius'] === 'yes' && r.disabled !== 'true' && r.interface)
        .map((r) => r.interface as string)
    ),
  ]
}

/** The payment site's host names, from the company's enabled gateway. */
export async function paymentHosts(companyId: number): Promise<string[]> {
  const gw = await getEnabledGateway(companyId).catch(() => null)
  const url = gw?.checkoutUrl
  if (!url) return []
  try {
    const host = new URL(url).hostname.toLowerCase()
    const bare = host.replace(/^www\./, '')
    return [...new Set([bare, 'www.' + bare])]
  } catch {
    return []
  }
}

/* ----------------------------------------------------------------------------
 * The RADIUS side (the FreeRADIUS MySQL database)
 * ------------------------------------------------------------------------- */

function nasOf(router: PollTarget): string {
  return router.tunnelIp.split('/')[0]
}

async function readRadius(router: PollTarget): Promise<CutoffState['radius']> {
  const [rows] = await radiusPool().query(
    'SELECT enabled, only_macs FROM ispman_walled_garden WHERE nasname = ?',
    [nasOf(router)]
  )
  const r = (rows as { enabled: number; only_macs: string | null }[])[0]
  if (!r) return null
  return {
    enabled: Number(r.enabled) === 1,
    onlyMacs: (r.only_macs ?? '').split(',').map((x) => x.trim()).filter(Boolean),
  }
}

async function writeRadius(router: PollTarget, enabled: boolean, onlyMacs: string[] | null, note: string) {
  await radiusPool().query(
    'INSERT INTO ispman_walled_garden (nasname, pool, enabled, session_timeout_secs, note, only_macs) ' +
      'VALUES (?, ?, ?, 120, ?, ?) ' +
      'ON DUPLICATE KEY UPDATE pool = VALUES(pool), enabled = VALUES(enabled), note = VALUES(note)' +
      (onlyMacs === null ? '' : ', only_macs = VALUES(only_macs)'),
    [nasOf(router), POOL, enabled ? 1 : 0, note.slice(0, 255), onlyMacs?.join(',') ?? null]
  )
}

/* ----------------------------------------------------------------------------
 * Reading the state
 * ------------------------------------------------------------------------- */

function target(router: PollTarget) {
  return { host: router.tunnelIp, port: router.login.port, user: router.login.user, password: router.login.password }
}

function check(
  rows: Record<string, Row[]>,
  prefix: string,
  notice: string,
  hosts: string[]
): { missing: string[]; bridge: string | null } {
  const missing: string[] = []
  const net = prefix + '.0/24'
  const pool = rows.pools.find((r) => r.name === POOL)
  if (!pool || pool.ranges !== prefix + '.10-' + prefix + '.254') missing.push('the ' + POOL + ' pool')
  const gw = rows.addresses.find((r) => is('gateway', r.comment))
  if (!gw || gw.address !== prefix + '.1/24') missing.push('the gateway address ' + prefix + '.1')
  const dn = rows.networks.find((r) => is('network', r.comment))
  if (!dn || dn.address !== net) missing.push('the DHCP network for ' + net)
  const listed = new Set(rows.list.map((r) => r.address))
  if (!listed.has(notice)) missing.push('ISPMan on the allowed list')
  for (const h of hosts) if (!listed.has(h)) missing.push(h + ' on the allowed list')
  const nat = rows.nat.find((r) => is('redirect', r.comment))
  if (!nat || nat['src-address'] !== net || nat['to-addresses'] !== notice || nat.disabled === 'true') {
    missing.push('the web redirect to the notice page')
  }
  const order = rows.filter.filter((r) => r.dynamic !== 'true')
  const ai = order.findIndex((r) => is('allow', r.comment))
  const bi = order.findIndex((r) => is('block', r.comment))
  if (ai < 0 || order[ai].disabled === 'true' || order[ai]['src-address'] !== net) missing.push('the allow rule')
  if (bi < 0 || order[bi].disabled === 'true' || order[bi]['src-address'] !== net) missing.push('the block rule')
  if (ai >= 0 && bi >= 0 && ai > bi) missing.push('the allow rule above the block rule')
  return { missing, bridge: gw?.interface ?? null }
}

export async function readCutoff(companyId: number, router: PollTarget): Promise<CutoffState> {
  const prefix = cutoffPrefix(router.tunnelIp)
  const notice = noticeAddress()
  const hosts = await paymentHosts(companyId)
  const radius = await readRadius(router)
  const rows = await withRouter(target(router), readAll)
  const bridges = radiusBridges(rows.servers)
  const anyOurs =
    rows.pools.some((r) => r.name === POOL && r.comment === C.pool) ||
    rows.addresses.some((r) => is('gateway', r.comment)) ||
    rows.nat.some((r) => is('redirect', r.comment)) ||
    rows.filter.some((r) => is('allow', r.comment) || is('block', r.comment))

  if (!prefix || !notice) {
    return { state: 'off', missing: [!prefix ? 'a tunnel address ISPMan can number a range from' : 'the notice page address on the server'], bridge: null, bridges, prefix, radius, paymentHosts: hosts }
  }
  const { missing, bridge } = check(rows, prefix, notice, hosts)
  const radiusOn = Boolean(radius?.enabled)
  let state: CutoffState['state']
  if (!radiusOn && !anyOurs) state = 'off'
  else if (radiusOn && missing.length === 0) state = radius && radius.onlyMacs.length ? 'test' : 'on'
  else state = 'partial'
  if (radiusOn && missing.length) missing.unshift('cut-off is switched on in RADIUS but the router is missing pieces')
  if (!radiusOn && anyOurs && missing.length === 0) missing.push('the router is set up, but cut-off is switched off in RADIUS')
  return { state, missing, bridge, bridges, prefix, radius, paymentHosts: hosts }
}

/* ----------------------------------------------------------------------------
 * Turning it on (and Repair: the same, run again)
 * ------------------------------------------------------------------------- */

export class CutoffError extends Error {}

async function ensure(
  s: RouterOsSession,
  rows: Record<string, Row[]>,
  opts: { prefix: string; notice: string; hosts: string[]; bridge: string }
) {
  const { prefix, notice, hosts, bridge } = opts
  const net = prefix + '.0/24'

  // In use by anything that is not ours?
  const base = ipInt(prefix + '.0') as number
  const clash = [
    ...rows.addresses.filter((r) => !is('gateway', r.comment) && r.address && overlaps(r.address, base))
      .map((r) => 'address ' + r.address + ' on ' + r.interface),
    ...rows.pools.filter((r) => r.name !== POOL && r.ranges && overlaps(r.ranges, base))
      .map((r) => 'pool ' + r.name + ' (' + r.ranges + ')'),
    ...rows.networks.filter((r) => !is('network', r.comment) && r.address && overlaps(r.address, base))
      .map((r) => 'DHCP network ' + r.address),
  ]
  if (clash.length) {
    throw new CutoffError(net + ' is already used on this router: ' + clash.join('; ') + '. Nothing was changed.')
  }

  // The pool.
  const ranges = prefix + '.10-' + prefix + '.254'
  const pool = rows.pools.find((r) => r.name === POOL)
  if (pool) await s.command('/ip/pool/set', '=.id=' + pool['.id'], '=ranges=' + ranges, '=comment=' + C.pool)
  else await s.command('/ip/pool/add', '=name=' + POOL, '=ranges=' + ranges, '=comment=' + C.pool)

  // The gateway address on the customer bridge.
  const gw = rows.addresses.find((r) => is('gateway', r.comment))
  if (gw) {
    await s.command('/ip/address/set', '=.id=' + gw['.id'], '=address=' + prefix + '.1/24', '=interface=' + bridge, '=comment=' + C.gateway)
  } else {
    await s.command('/ip/address/add', '=address=' + prefix + '.1/24', '=interface=' + bridge, '=comment=' + C.gateway)
  }

  // The DHCP network: gateway and DNS are the router, as on the main pool.
  const dn = rows.networks.find((r) => is('network', r.comment))
  const netWords = ['=address=' + net, '=gateway=' + prefix + '.1', '=dns-server=' + prefix + '.1', '=comment=' + C.network]
  if (dn) await s.command('/ip/dhcp-server/network/set', '=.id=' + dn['.id'], ...netWords)
  else await s.command('/ip/dhcp-server/network/add', ...netWords)

  // The allowed list: ISPMan and the payment site. Ours that are no longer
  // wanted (a changed payment site) go.
  const want = new Map<string, string>([[notice, C.notice], ...hosts.map((h) => [h, C.payment] as [string, string])])
  for (const r of rows.list) {
    if (r.dynamic === 'true') continue
    const ours = is('notice', r.comment) || is('payment', r.comment)
    if (ours && !want.has(r.address ?? '')) await s.command('/ip/firewall/address-list/remove', '=.id=' + r['.id'])
  }
  for (const [address, comment] of want) {
    const have = rows.list.find((r) => r.address === address && r.dynamic !== 'true')
    if (have) {
      if (have.comment !== comment) await s.command('/ip/firewall/address-list/set', '=.id=' + have['.id'], '=comment=' + comment)
    } else {
      await s.command('/ip/firewall/address-list/add', '=list=' + LIST, '=address=' + address, '=comment=' + comment)
    }
  }

  // The redirect: plain web (port 80) from the range to the notice page.
  const natWords = [
    '=chain=dstnat', '=src-address=' + net, '=protocol=tcp', '=dst-port=80',
    '=action=dst-nat', '=to-addresses=' + notice, '=to-ports=80', '=disabled=no', '=comment=' + C.redirect,
  ]
  const nat = rows.nat.find((r) => is('redirect', r.comment))
  if (nat) await s.command('/ip/firewall/nat/set', '=.id=' + nat['.id'], ...natWords)
  else await s.command('/ip/firewall/nat/add', ...natWords)

  // The pair: allow the list, block everything else. Together, at the top.
  const statics = rows.filter.filter((r) => r.dynamic !== 'true')
  const ai = statics.findIndex((r) => is('allow', r.comment))
  const bi = statics.findIndex((r) => is('block', r.comment))
  const right =
    ai >= 0 && bi === ai + 1 &&
    statics[ai]['src-address'] === net && statics[ai].disabled !== 'true' && statics[ai].action === 'accept' &&
    statics[bi]['src-address'] === net && statics[bi].disabled !== 'true' && statics[bi].action === 'drop'
  if (right) {
    await s.command('/ip/firewall/filter/set', '=.id=' + statics[ai]['.id'], '=comment=' + C.allow)
    await s.command('/ip/firewall/filter/set', '=.id=' + statics[bi]['.id'], '=comment=' + C.block)
  } else {
    for (const r of statics) {
      if (is('allow', r.comment) || is('block', r.comment)) await s.command('/ip/firewall/filter/remove', '=.id=' + r['.id'])
    }
    const now = (await s.command('/ip/firewall/filter/print', '=.proplist=.id,dynamic')).filter((r) => r.dynamic !== 'true')
    const top = now[0]?.['.id']
    const block = ['/ip/firewall/filter/add', '=chain=forward', '=src-address=' + net, '=action=drop', '=comment=' + C.block]
    if (top) block.push('=place-before=' + top)
    await s.command(...block)
    const added = (await s.command('/ip/firewall/filter/print', '?comment=' + C.block, '=.proplist=.id'))[0]?.['.id']
    const allow = [
      '/ip/firewall/filter/add', '=chain=forward', '=src-address=' + net,
      '=dst-address-list=' + LIST, '=action=accept', '=comment=' + C.allow,
    ]
    if (added) allow.push('=place-before=' + added)
    await s.command(...allow)
  }
}

export type CutoffResult = { ok: true; state: CutoffState; message: string } | { ok: false; error: string; state?: CutoffState }

/**
 * Turn on (or repair). testIdentity: only this customer's device is cut off
 * into the page (RADIUS only_macs); empty means every expired customer.
 */
export async function turnOnCutoff(
  companyId: number,
  router: PollTarget,
  opts: { bridge: string | null; testIdentity: string | null }
): Promise<CutoffResult> {
  const prefix = cutoffPrefix(router.tunnelIp)
  const notice = noticeAddress()
  if (!prefix) return { ok: false, error: 'This router’s tunnel address does not fit the 10.250.0.x plan, so ISPMan cannot number its range.' }
  if (!notice) return { ok: false, error: 'The server’s public address is not set (WG_SERVER_ENDPOINT or NOTICE_PAGE_ADDRESS).' }
  const hosts = await paymentHosts(companyId)

  try {
    await withRouter(target(router), async (s) => {
      const rows = await readAll(s)
      const bridges = radiusBridges(rows.servers)
      const current = rows.addresses.find((r) => is('gateway', r.comment))?.interface ?? null
      const bridge = opts.bridge ?? current ?? (bridges.length === 1 ? bridges[0] : null)
      if (!bridge) {
        throw new CutoffError(
          bridges.length === 0
            ? 'No DHCP server on this router checks customers with RADIUS, so cut-off customers could not be given the range.'
            : 'This router has more than one customer network (' + bridges.join(', ') + '). Pick the one for cut-off customers.'
        )
      }
      if (bridges.length && !bridges.includes(bridge)) {
        throw new CutoffError(bridge + ' has no DHCP server checking customers with RADIUS.')
      }
      await ensure(s, rows, { prefix, notice, hosts, bridge })
    })
  } catch (err) {
    return { ok: false, error: err instanceof CutoffError ? err.message : 'Could not set up the router: ' + (err instanceof Error ? err.message : String(err)) }
  }

  // Read back before promising RADIUS anything.
  const after = await withRouter(target(router), readAll)
  const { missing } = check(after, prefix, notice, hosts)
  if (missing.length) {
    return { ok: false, error: 'The router did not take everything: ' + missing.join(', ') + '. Cut-off was left off.' }
  }

  const test = (opts.testIdentity ?? '').trim().toUpperCase()
  await writeRadius(router, true, test ? [test] : [], 'ISPMan: ' + router.name + (test ? ' (test: ' + test + ')' : ''))
  const state = await readCutoff(companyId, router)
  return {
    ok: true,
    state,
    message: test
      ? 'On for one device only (' + test + '). When that customer is cut off, they get the notice page.'
      : 'On. Customers on ' + router.name + ' get the notice page when they are cut off.',
  }
}

/** Off: RADIUS first, then everything ISPMan added. */
export async function turnOffCutoff(companyId: number, router: PollTarget): Promise<CutoffResult> {
  const radius = await readRadius(router)
  if (radius) await writeRadius(router, false, null, 'ISPMan: ' + router.name + ' (off)')
  try {
    await withRouter(target(router), async (s) => {
      const rows = await readAll(s)
      for (const r of rows.filter) {
        if (r.dynamic !== 'true' && (is('allow', r.comment) || is('block', r.comment))) {
          await s.command('/ip/firewall/filter/remove', '=.id=' + r['.id'])
        }
      }
      for (const r of rows.nat) if (is('redirect', r.comment)) await s.command('/ip/firewall/nat/remove', '=.id=' + r['.id'])
      for (const r of rows.list) {
        if (r.dynamic !== 'true' && (is('notice', r.comment) || is('payment', r.comment))) {
          await s.command('/ip/firewall/address-list/remove', '=.id=' + r['.id'])
        }
      }
      for (const r of rows.networks) if (is('network', r.comment)) await s.command('/ip/dhcp-server/network/remove', '=.id=' + r['.id'])
      for (const r of rows.addresses) if (is('gateway', r.comment)) await s.command('/ip/address/remove', '=.id=' + r['.id'])
      for (const r of rows.pools) {
        if (r.name === POOL && r.comment === C.pool) await s.command('/ip/pool/remove', '=.id=' + r['.id'])
      }
    })
  } catch (err) {
    return { ok: false, error: 'Cut-off is off in RADIUS, but removing the router’s settings failed: ' + (err instanceof Error ? err.message : String(err)) + '. Try Turn off again.' }
  }
  return { ok: true, state: await readCutoff(companyId, router), message: 'Off. Cut-off customers are turned away as before, and ISPMan’s settings are gone from ' + router.name + '.' }
}
