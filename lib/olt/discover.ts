import 'server-only'

import net from 'node:net'

import { customersByMac } from '@/lib/data/customer-devices'
import type { PollTarget } from '@/lib/data/router-logins'
import { makerFromMac } from '@/lib/network/oui'
import { withRouter, type RouterOsSession } from '@/lib/routeros/api'
import { ROUTER_INTERFACE_NAME } from '@/lib/tunnels/wireguard'

/**
 * Finding the OLTs behind a company's routers, so adding one needs only its login.
 *
 * TWO STEPS PER ROUTER.
 *
 *   1. Pick the addresses that could be an OLT from tables the router already
 *      keeps (ARP, DHCP leases, routes). An OLT has a fixed address, so
 *      anything that got its address by DHCP is left out, as are the router's
 *      gateways, its own addresses, customers' equipment, radios and other
 *      MikroTiks, phones and laptops (their MACs are self-assigned), and OLTs
 *      already added.
 *
 *   2. Knock on each one's Telnet port and read the greeting, without logging
 *      in. Every OLT brand ISPMan supports prints a greeting it can be told
 *      apart by: "ZXAN product C320", a C-Data firmware banner, a GCOM
 *      "Username(1-32 chars):". Anything that does not answer is not listed.
 *
 * THE KNOCK GOES THROUGH TEMPORARY RULES ON THE ROUTER, all carrying the
 * comment "ISPMan OLT search", the same way an added OLT is reached. They are
 * removed when the search ends, whether it worked or not, and any left by a
 * search that was cut off are removed at the start of the next one.
 */

export type FoundOlt = {
  routerId: number
  routerName: string
  ip: string
  mac: string
  heardOn: string | null
  /** An ISPMan brand key, or null when something answered that is not recognised. */
  brand: string | null
  model: string | null
  /** A line of what the device printed, to help tell two apart. */
  greeting: string | null
}

const COMMENT = 'ISPMan OLT search'
const LIST = 'ispman-olt-search'
const FIRST_PORT = 22900
/** Most addresses knocked on per router: enough for any real network, small enough to stay quick. */
const MAX_PER_ROUTER = 60

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/
const isIp = (raw: string) => {
  const m = IPV4.exec(raw)
  return !!m && m.slice(1).every((p) => Number(p) <= 255)
}

/** A MAC its device made up for itself (phones, laptops): the second hex digit has the 2 bit set. */
const selfAssigned = (mac: string) => (parseInt(mac.replace(/[^0-9a-f]/gi, '').charAt(1) || '0', 16) & 2) === 2

/** What brand a greeting belongs to, and the model when it says. */
export function readGreeting(text: string): { brand: string | null; model: string | null } | null {
  const t = text.replace(/\r/g, '')
  if (/ZXAN|ZTE Corporation/i.test(t)) {
    return { brand: 'zte', model: /product\s+(\S+)/i.exec(t)?.[1] ?? null }
  }
  if (/Huawei|MA56\d\d|MA58\d\d|EA5800/i.test(t)) {
    return { brand: 'huawei', model: /(MA5\d{3}\S*|EA5800\S*)/i.exec(t)?.[1] ?? null }
  }
  if (/V-?SOL|V1600\S*/i.test(t)) return { brand: 'vsol', model: /(V1600\S*)/i.exec(t)?.[1] ?? null }
  if (/GCOM|OptiWay|GL5600|Username\(\d+-\d+ chars\)/i.test(t)) {
    return { brand: 'gcom', model: /(GL5600\S*)/i.exec(t)?.[1] ?? null }
  }
  if (/C-?DATA|FD1[0-9]{3}/i.test(t) || (/Firmware version/i.test(t) && /User Access Verification/i.test(t))) {
    return { brand: 'cdata', model: /(FD1[0-9]{3}\S*)/i.exec(t)?.[1] ?? null }
  }
  if (/(user ?name|login)[^:\n]*:\s*$/i.test(t) || /User Access Verification/i.test(t)) return { brand: null, model: null }
  return null
}

/** The most telling line of a greeting: the one naming the product, or the last non-empty one. */
function greetingLine(text: string): string | null {
  const lines = text.replace(/\r/g, '').split('\n').map((l) => l.replace(/\*/g, '').trim()).filter(Boolean)
  const named = lines.find((l) => /product|model|welcome|version/i.test(l))
  const line = named ?? lines[lines.length - 1] ?? null
  return line ? line.slice(0, 120) : null
}

type Candidate = { ip: string; mac: string; heardOn: string | null }

async function candidatesOn(
  session: RouterOsSession,
  skipIps: Set<string>
): Promise<Candidate[]> {
  const arp = await session.command('/ip/arp/print', '=.proplist=address,mac-address,interface')
  const leases = await session.command('/ip/dhcp-server/lease/print', '=.proplist=mac-address,active-mac-address').catch(() => [])
  const routes = await session.command('/ip/route/print', '=.proplist=gateway').catch(() => [])
  const own = await session.command('/ip/address/print', '=.proplist=address')

  const leased = new Set(leases.map((l) => (l['active-mac-address'] || l['mac-address'] || '').trim().toUpperCase()))
  const gateways = new Set(routes.map((r) => (r.gateway ?? '').trim()))
  const mine = new Set(own.map((a) => (a.address ?? '').split('/')[0]))

  const seen = new Set<string>()
  const out: Candidate[] = []
  for (const r of arp) {
    const ip = (r.address ?? '').trim()
    const mac = (r['mac-address'] ?? '').trim().toUpperCase()
    if (!ip || !mac || !isIp(ip) || seen.has(ip)) continue
    seen.add(ip)
    if (leased.has(mac) || gateways.has(ip) || mine.has(ip) || skipIps.has(ip)) continue
    if (selfAssigned(mac) || makerFromMac(mac)) continue
    out.push({ ip, mac, heardOn: (r.interface ?? '').trim() || null })
  }
  // Quiet ports first: an OLT usually sits on a management port with little
  // else on it, not in the middle of hundreds of customers.
  const count = new Map<string, number>()
  for (const c of out) count.set(c.heardOn ?? '', (count.get(c.heardOn ?? '') ?? 0) + 1)
  out.sort((a, b) => (count.get(a.heardOn ?? '') ?? 0) - (count.get(b.heardOn ?? '') ?? 0))
  return out
}

async function removeSearchRules(session: RouterOsSession): Promise<void> {
  for (const menu of ['/ip/firewall/nat', '/ip/firewall/filter', '/ip/firewall/address-list']) {
    const rows = await session.command(menu + '/print', '?comment=' + COMMENT, '=.proplist=.id')
    for (const row of rows) if (row['.id']) await session.command(menu + '/remove', '=.id=' + row['.id'])
  }
}

async function addSearchRules(session: RouterOsSession, candidates: Candidate[]): Promise<void> {
  for (const c of candidates) {
    await session.command('/ip/firewall/address-list/add', '=list=' + LIST, '=address=' + c.ip, '=comment=' + COMMENT)
  }
  for (let i = 0; i < candidates.length; i += 1) {
    await session.command(
      '/ip/firewall/nat/add',
      '=chain=dstnat',
      '=in-interface=' + ROUTER_INTERFACE_NAME,
      '=protocol=tcp',
      '=dst-port=' + (FIRST_PORT + i),
      '=action=dst-nat',
      '=to-addresses=' + candidates[i].ip,
      '=to-ports=23',
      '=comment=' + COMMENT
    )
  }
  await session.command(
    '/ip/firewall/nat/add',
    '=chain=srcnat',
    '=protocol=tcp',
    '=dst-address-list=' + LIST,
    '=dst-port=23',
    '=src-address=10.250.0.1',
    '=action=masquerade',
    '=comment=' + COMMENT
  )
  const existing = await session.command('/ip/firewall/filter/print', '=.proplist=.id')
  const words = [
    '/ip/firewall/filter/add',
    '=chain=forward',
    '=in-interface=' + ROUTER_INTERFACE_NAME,
    '=protocol=tcp',
    '=dst-address-list=' + LIST,
    '=dst-port=23',
    '=action=accept',
    '=comment=' + COMMENT,
  ]
  if (existing.length && existing[0]['.id']) words.push('=place-before=' + existing[0]['.id'])
  await session.command(...words)
}

const IAC = 255

/** Connects, refuses every Telnet option, and returns what the device printed within a few seconds. */
function readTelnetGreeting(host: string, port: number, waitMs = 5000): Promise<string | null> {
  return new Promise((resolve) => {
    let text = ''
    let done = false
    const socket = net.createConnection({ host, port })
    const finish = (value: string | null) => {
      if (done) return
      done = true
      clearTimeout(timer)
      socket.destroy()
      resolve(value)
    }
    const timer = setTimeout(() => finish(text || null), waitMs)
    socket.once('error', () => finish(text || null))
    socket.once('close', () => finish(text || null))
    socket.on('data', (chunk: Buffer) => {
      const reply: number[] = []
      for (let i = 0; i < chunk.length; i += 1) {
        const b = chunk[i]
        if (b !== IAC) {
          text += String.fromCharCode(b)
          continue
        }
        const cmd = chunk[i + 1]
        const opt = chunk[i + 2]
        if (cmd === 253) reply.push(IAC, 252, opt)
        else if (cmd === 251) reply.push(IAC, 254, opt)
        if (cmd === 250) {
          let j = i + 2
          while (j < chunk.length - 1 && !(chunk[j] === IAC && chunk[j + 1] === 240)) j += 1
          i = j + 1
        } else if (cmd !== undefined && cmd >= 251) {
          i += 2
        } else {
          i += 1
        }
      }
      if (reply.length) socket.write(Buffer.from(reply))
      if (/(user ?name|login|password)[^:\n]*:\s*$/i.test(text) || text.length > 4000) finish(text)
    })
  })
}

function target(router: PollTarget) {
  return { host: router.tunnelIp, port: router.login.port, user: router.login.user, password: router.login.password }
}

/** Search behind one router. Throws only when the router itself cannot be reached. */
export async function findOltsBehind(
  companyId: number,
  router: PollTarget,
  knownIps: Set<string>
): Promise<FoundOlt[]> {
  let candidates: Candidate[] = []
  await withRouter(target(router), async (session) => {
    await removeSearchRules(session)
    candidates = await candidatesOn(session, knownIps)
  })
  if (candidates.length === 0) return []

  // Customers' own equipment with a fixed address is not an OLT.
  const customers = await customersByMac(companyId, candidates.map((c) => c.mac)).catch(() => new Map())
  candidates = candidates.filter((c) => !customers.has(c.mac)).slice(0, MAX_PER_ROUTER)
  if (candidates.length === 0) return []

  const greetings: (string | null)[] = []
  try {
    await withRouter(target(router), (session) => addSearchRules(session, candidates))
    // A rule added a moment ago may not be carrying traffic yet.
    await new Promise((r) => setTimeout(r, 1500))
    const read = await Promise.all(candidates.map((_, i) => readTelnetGreeting(router.tunnelIp, FIRST_PORT + i)))
    greetings.push(...read)
  } finally {
    await withRouter(target(router), removeSearchRules).catch(() => undefined)
  }

  const found: FoundOlt[] = []
  candidates.forEach((c, i) => {
    const text = greetings[i]
    if (!text) return
    const kind = readGreeting(text)
    if (!kind) return
    found.push({
      routerId: router.tunnelId,
      routerName: router.name,
      ip: c.ip,
      mac: c.mac,
      heardOn: c.heardOn,
      brand: kind.brand,
      model: kind.model,
      greeting: greetingLine(text),
    })
  })
  // Recognised OLTs first.
  found.sort((a, b) => Number(b.brand !== null) - Number(a.brand !== null))
  return found
}
