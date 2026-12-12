import 'server-only'

import type { PollTarget } from '@/lib/data/router-logins'
import { withRouter, type RouterOsSession } from '@/lib/routeros/api'
import { ROUTER_INTERFACE_NAME } from '@/lib/tunnels/wireguard'

/**
 * The rules on a company's router that let ISPMan reach the radios behind it:
 * SSH to turn SNMP on, then SNMP to read them.
 *
 * Same idea as lib/olt/forward.ts, made to scale to a hundred radios:
 *
 *   per radio   three dst-nat rules on the router's tunnel address, all
 *               commented "ISPMan device #<id>": TCP and UDP on one port to
 *               the radio's SSH and SNMP, and TCP on a second port to its web
 *               page (HTTPS), used when a radio has SSH switched off
 *   shared      one masquerade (the radio answers the router, whatever its own
 *               gateway is) and one forward accept for connections that came
 *               in on the tunnel AND were dst-natted, commented "ISPMan
 *               devices". Only ISPMan's own rules dst-nat anything arriving on
 *               the tunnel, so nothing else becomes reachable.
 *
 * SAFE TO RUN AGAIN. Rules already right are left alone; a radio whose address
 * changed has its two rules replaced.
 */

export const SHARED_COMMENT = 'ISPMan devices'
const ISPMAN_ADDRESS = '10.250.0.1'

export function radioRuleComment(deviceId: number): string {
  return 'ISPMan device #' + deviceId
}

/** OLTs use 23000-42999; radios get 43000-62999. */
export function radioForwardPort(deviceId: number): number {
  return 43000 + (deviceId % 20000)
}

/** The radio's web page (HTTPS), for radios with SSH off: 63000-65499. */
export function radioWebPort(deviceId: number): number {
  return 63000 + (deviceId % 2500)
}

function target(router: PollTarget) {
  return { host: router.tunnelIp, port: router.login.port, user: router.login.user, password: router.login.password }
}

async function ensureShared(session: RouterOsSession): Promise<void> {
  const nat = await session.command('/ip/firewall/nat/print', '?comment=' + SHARED_COMMENT, '=.proplist=.id')
  if (nat.length === 0) {
    await session.command(
      '/ip/firewall/nat/add',
      '=chain=srcnat',
      '=src-address=' + ISPMAN_ADDRESS,
      '=action=masquerade',
      '=comment=' + SHARED_COMMENT
    )
  }
  const filter = await session.command('/ip/firewall/filter/print', '?comment=' + SHARED_COMMENT, '=.proplist=.id')
  if (filter.length === 0) {
    const existing = await session.command('/ip/firewall/filter/print', '=.proplist=.id')
    const words = [
      '/ip/firewall/filter/add',
      '=chain=forward',
      '=in-interface=' + ROUTER_INTERFACE_NAME,
      '=connection-nat-state=dstnat',
      '=action=accept',
      '=comment=' + SHARED_COMMENT,
    ]
    if (existing.length && existing[0]['.id']) words.push('=place-before=' + existing[0]['.id'])
    await session.command(...words)
  }
}

export type RadioToForward = { id: number; ip: string }

/**
 * Makes sure every radio given has its port on this router. Returns the port
 * per radio id. One login to the router for the lot.
 */
export async function ensureRadioForwards(
  router: PollTarget,
  radios: RadioToForward[],
  sshPort: number
): Promise<Map<number, number>> {
  const out = new Map<number, number>()
  if (radios.length === 0) return out
  let changed = false
  await withRouter(target(router), async (session) => {
    await ensureShared(session)
    const rows = await session.command(
      '/ip/firewall/nat/print',
      '?chain=dstnat',
      '=.proplist=.id,comment,protocol,dst-port,to-addresses,to-ports'
    )
    const byComment = new Map<string, typeof rows>()
    for (const r of rows) {
      const c = r.comment ?? ''
      if (!c.startsWith('ISPMan device #')) continue
      const list = byComment.get(c) ?? []
      list.push(r)
      byComment.set(c, list)
    }
    for (const radio of radios) {
      const comment = radioRuleComment(radio.id)
      const port = String(radioForwardPort(radio.id))
      const web = String(radioWebPort(radio.id))
      const want: [string, string, string][] = [
        ['tcp', port, String(sshPort)],
        ['udp', port, '161'],
        ['tcp', web, '443'],
      ]
      const have = byComment.get(comment) ?? []
      const right =
        have.length === want.length &&
        want.every(([proto, dst, to]) =>
          have.some((r) => r.protocol === proto && r['dst-port'] === dst && r['to-addresses'] === radio.ip && r['to-ports'] === to)
        )
      if (!right) {
        for (const r of have) if (r['.id']) await session.command('/ip/firewall/nat/remove', '=.id=' + r['.id'])
        for (const [protocol, dst, to] of want) {
          await session.command(
            '/ip/firewall/nat/add',
            '=chain=dstnat',
            '=in-interface=' + ROUTER_INTERFACE_NAME,
            '=protocol=' + protocol,
            '=dst-port=' + dst,
            '=action=dst-nat',
            '=to-addresses=' + radio.ip,
            '=to-ports=' + to,
            '=comment=' + comment
          )
        }
        changed = true
      }
      out.set(radio.id, Number(port))
    }
  })
  // Fresh rules take a moment on the router: a connection made at once can be
  // refused, which would read as "SSH is off".
  if (changed) await new Promise((r) => setTimeout(r, 2000))
  return out
}
