import 'server-only'

import type { PollTarget } from '@/lib/data/router-logins'
import { parseGateway } from '@/lib/hotspot/setup'
import { paymentHosts } from '@/lib/network/cutoff'
import { withRouter, type RouterOsRow, type RouterOsSession } from '@/lib/routeros/api'
import { TUNNEL_SERVER_IP } from '@/lib/tunnels/wireguard'

/**
 * Turns a router port into an ISPMan hotspot over the router's API login, so
 * the tenant never pastes anything. Everything added is named or commented
 * "ispman-hotspot" / "ISPMan hotspot", so turning it off finds exactly what was
 * added and nothing else.
 */

const NAME = 'ispman-hotspot'
const COMMENT = 'ISPMan hotspot'

function target(r: PollTarget) {
  return { host: r.tunnelIp, port: r.login.port, user: r.login.user, password: r.login.password, timeoutMs: 20_000 }
}

export type HotspotPort = { name: string; kind: string; busy: string | null }

export type HotspotRouterState = {
  on: boolean
  port: string | null
  address: string | null
  ports: HotspotPort[]
}

const get = (rows: RouterOsRow[], pred: (r: RouterOsRow) => boolean) => rows.find(pred)

async function read(s: RouterOsSession) {
  const [ifaces, bridgePorts, addrs, dhcp, hotspots] = await Promise.all([
    s.command('/interface/print', '=.proplist=name,type,disabled'),
    s.command('/interface/bridge/port/print', '=.proplist=interface,bridge'),
    s.command('/ip/address/print', '=.proplist=.id,address,interface,comment'),
    s.command('/ip/dhcp-server/print', '=.proplist=.id,name,interface'),
    s.command('/ip/hotspot/print', '=.proplist=.id,name,interface'),
  ])
  return { ifaces, bridgePorts, addrs, dhcp, hotspots }
}

/** Whether the hotspot is on, and which ports could carry it. */
export async function readHotspotRouter(router: PollTarget): Promise<HotspotRouterState> {
  return withRouter(target(router), async (s) => {
    const r = await read(s)
    const mine = get(r.hotspots, (h) => h.name === NAME)
    const inBridge = new Set(r.bridgePorts.map((b) => b.interface))
    const keep = new Set(['ether', 'vlan', 'bridge', 'wlan', 'wifi'])
    const ports: HotspotPort[] = r.ifaces
      .filter((i) => keep.has(i.type ?? '') && !inBridge.has(i.name ?? '') && i.name !== 'wg-ispman')
      .map((i) => {
        const name = i.name ?? ''
        const dhcp = get(r.dhcp, (d) => d.interface === name && d.name !== NAME)
        const addr = get(r.addrs, (a) => a.interface === name && a.comment !== COMMENT)
        const busy = dhcp
          ? 'already gives addresses to devices (' + dhcp.name + ')'
          : addr ? 'already has the address ' + addr.address : null
        return { name, kind: i.type ?? '', busy }
      })
    const addr = get(r.addrs, (a) => a.comment === COMMENT)
    return { on: Boolean(mine), port: mine?.interface ?? null, address: addr?.address ?? null, ports }
  })
}

export class HotspotSetupError extends Error {}

/** The router's internet port: the interface its active default route leaves by. */
async function internetPort(s: RouterOsSession): Promise<string | null> {
  const routes = await s.command('/ip/route/print', '?dst-address=0.0.0.0/0', '?active=true', '=.proplist=immediate-gw,gateway,distance')
  routes.sort((a, b) => Number(a.distance ?? 99) - Number(b.distance ?? 99))
  for (const r of routes) {
    const m = /%([^,\s]+)/.exec(r['immediate-gw'] ?? '') ?? /%([^,\s]+)/.exec(r.gateway ?? '')
    if (m) return m[1]
  }
  return null
}

function overlaps(cidrA: string, cidrB: string): boolean {
  const n = (c: string) => {
    const [ip, p] = c.split('/')
    const o = ip.split('.').map(Number)
    const v = ((o[0] << 24) >>> 0) + (o[1] << 16) + (o[2] << 8) + o[3]
    const mask = Number(p) === 0 ? 0 : (0xffffffff << (32 - Number(p))) >>> 0
    return { net: (v & mask) >>> 0, mask }
  }
  const a = n(cidrA)
  const b = n(cidrB)
  const m = (a.mask & b.mask) >>> 0
  return ((a.net & m) >>> 0) === ((b.net & m) >>> 0)
}

export async function turnOnHotspot(
  companyId: number,
  router: PollTarget,
  opts: { port: string; gateway: string; services: string[]; loginPageUrl: string; appHost: string }
): Promise<string> {
  const g = parseGateway(opts.gateway)
  if ('error' in g) throw new HotspotSetupError(g.error)
  const net = g.network + '/' + g.prefix
  const hosts = await paymentHosts(companyId)

  return withRouter(target(router), async (s) => {
    const r = await read(s)
    if (get(r.hotspots, (h) => h.name === NAME)) {
      throw new HotspotSetupError('The hotspot is already on for this router. Turn it off first to move it to another port.')
    }
    const iface = get(r.ifaces, (i) => i.name === opts.port)
    if (!iface) throw new HotspotSetupError(opts.port + ' was not found on the router.')
    if (r.bridgePorts.some((b) => b.interface === opts.port)) {
      throw new HotspotSetupError(opts.port + ' is part of a bridge. Pick the bridge, or a port on its own.')
    }
    const busy = get(r.dhcp, (d) => d.interface === opts.port)
    if (busy) throw new HotspotSetupError(opts.port + ' already gives addresses to devices (' + busy.name + '). Pick a port without customers on it.')
    if (get(r.hotspots, (h) => h.interface === opts.port)) throw new HotspotSetupError(opts.port + ' already has a hotspot.')
    const clash = r.addrs.find((a) => a.address && overlaps(a.address, net))
    if (clash) throw new HotspotSetupError(net + ' is already used on the router (' + clash.address + ' on ' + clash.interface + '). Pick another address.')

    const wan = await internetPort(s)
    if (!wan) throw new HotspotSetupError('Could not tell which port the router reaches the internet by.')
    if (wan === opts.port) throw new HotspotSetupError(opts.port + ' is the router’s internet port.')

    const radius = (await s.command('/radius/print', '?address=' + TUNNEL_SERVER_IP, '=.proplist=.id'))[0]
    if (!radius) throw new HotspotSetupError('This router is not set to check sign-ins with ISPMan. Run its setup command first.')

    await s.command('/ip/address/add', '=address=' + g.ip + '/' + g.prefix, '=interface=' + opts.port, '=comment=' + COMMENT)
    await s.command('/ip/pool/add', '=name=' + NAME, '=ranges=' + g.first + '-' + g.last, '=comment=' + COMMENT)
    await s.command('/ip/dhcp-server/add', '=name=' + NAME, '=interface=' + opts.port, '=address-pool=' + NAME, '=lease-time=1h', '=disabled=no')
    await s.command('/ip/dhcp-server/network/add', '=address=' + net, '=gateway=' + g.ip, '=dns-server=1.1.1.1,9.9.9.9', '=comment=' + COMMENT)
    await s.command(
      '/ip/hotspot/profile/add', '=name=' + NAME, '=hotspot-address=' + g.ip,
      '=login-by=mac,http-chap,http-pap,mac-cookie', '=use-radius=yes', '=radius-interim-update=5m'
    )
    await s.command('/ip/hotspot/add', '=name=' + NAME, '=interface=' + opts.port, '=address-pool=' + NAME, '=profile=' + NAME, '=disabled=no')
    await s.command('/ip/firewall/nat/add', '=chain=srcnat', '=src-address=' + net, '=out-interface=' + wan, '=action=masquerade', '=comment=' + COMMENT)
    for (const host of [...new Set([opts.appHost, ...hosts])]) {
      await s.command('/ip/hotspot/walled-garden/add', '=dst-host=' + host, '=server=' + NAME, '=comment=' + COMMENT)
    }
    await s.command('/radius/set', '=.id=' + radius['.id'], '=service=' + opts.services.join(','))
    await s.command('/radius/incoming/set', '=accept=yes', '=port=3799')

    // The sign-in page with one box for the code. The profile's folder is made
    // when the hotspot is added; give the router a moment to write it.
    await new Promise((res) => setTimeout(res, 3000))
    const dir = (await s.command('/ip/hotspot/profile/print', '?name=' + NAME, '=.proplist=html-directory'))[0]?.['html-directory'] || 'hotspot'
    try {
      await s.command('/tool/fetch', '=url=' + opts.loginPageUrl, '=dst-path=' + dir + '/login.html')
    } catch {
      return 'Hotspot on, on ' + opts.port + ', but the code sign-in page could not be downloaded, so the router’s own sign-in page shows instead. Customers type the code as both the username and the password.'
    }
    return 'Hotspot on, on ' + opts.port + '. Devices plugged in there get the sign-in page.'
  })
}

export async function turnOffHotspot(router: PollTarget): Promise<void> {
  await withRouter(target(router), async (s) => {
    const by = async (path: string, filter: string) =>
      (await s.command(path + '/print', filter, '=.proplist=.id')).map((r) => r['.id']).filter(Boolean)
    const remove = async (path: string, ids: string[]) => {
      for (const id of ids) await s.command(path + '/remove', '=.id=' + id)
    }
    await remove('/ip/hotspot', await by('/ip/hotspot', '?name=' + NAME))
    await remove('/ip/hotspot/profile', await by('/ip/hotspot/profile', '?name=' + NAME))
    await remove('/ip/hotspot/walled-garden', await by('/ip/hotspot/walled-garden', '?comment=' + COMMENT))
    await remove('/ip/firewall/nat', await by('/ip/firewall/nat', '?comment=' + COMMENT))
    await remove('/ip/dhcp-server', await by('/ip/dhcp-server', '?name=' + NAME))
    await remove('/ip/dhcp-server/network', await by('/ip/dhcp-server/network', '?comment=' + COMMENT))
    await remove('/ip/pool', await by('/ip/pool', '?name=' + NAME))
    await remove('/ip/address', await by('/ip/address', '?comment=' + COMMENT))
  })
}
