/** "10.5.0.1/24" → network, pool range and prefix, or an error. */
export function parseGateway(raw: string): { ip: string; network: string; prefix: number; first: string; last: string } | { error: string } {
  const m = raw.trim().match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/)
  if (!m) return { error: 'Write the hotspot address with its size, like 10.5.0.1/24.' }
  const o = m.slice(1, 5).map(Number)
  const prefix = Number(m[5])
  if (o.some((x) => x > 255)) return { error: 'That address is not valid.' }
  if (prefix < 16 || prefix > 29) return { error: 'Use a network size between /16 and /29.' }
  const ipNum = ((o[0] << 24) >>> 0) + (o[1] << 16) + (o[2] << 8) + o[3]
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0
  const net = (ipNum & mask) >>> 0
  const bcast = (net | (~mask >>> 0)) >>> 0
  if (ipNum === net || ipNum === bcast) return { error: 'Use a router address inside the network, like 10.5.0.1/24.' }
  const str = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.')
  // The pool is everything after the router's own address.
  const first = ipNum + 1 < bcast ? ipNum + 1 : net + 1
  return { ip: str(ipNum), network: str(net), prefix, first: str(first), last: str(bcast - 1) }
}

const PORT = /^[A-Za-z0-9._\-]{1,40}$/

export function portProblem(name: string, what: string): string | null {
  return PORT.test(name.trim()) ? null : 'Write the ' + what + ' as the router names it, like ether5.'
}

