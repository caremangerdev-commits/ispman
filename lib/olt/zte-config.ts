/**
 * Reading a ZTE C3xx running configuration, for putting parts of it back.
 *
 * Learned on a real C320 (21 Dec 2026), replacing an 8-port card with a
 * 16-port one:
 *
 *  - The OLT WRAPS LONG LINES at about 80 characters, and the rest of the line
 *    starts at the left edge with no indent. A long ONU description is the
 *    usual one, but a long security-mgmt line wraps too. Read naively, that
 *    tail looks like the start of a new section, and every line after it in
 *    the ONU's block is lost — its speed and VLAN settings, so no internet.
 *    Here such a line is joined back onto the line before.
 *
 *  - ONU-SIDE SETTINGS (`pon-onu-mng`) ARE NOT ALWAYS IN THE CONFIGURATION.
 *    ONUs set up long ago carried them in their own memory; once registered
 *    again on a new card they come up with none and pass no traffic. The
 *    OLT's other ONUs almost always share one set, which `onuTemplate` finds.
 */

export type Block = { header: string; lines: string[] }

/** Headers that open a section, so a line starting with one is never a wrapped tail. */
const HEADER = /^(interface |pon-onu-mng |pon$|vlan |onu-|gpon-|igmp|ip |snmp|line |end$|hostname|add-|set-|username|enable|ntp|logging|clock|service|system|alarm|ssh|tacacs|radius|aaa|dhcp|port-|lacp|spanning|loopback|mac |acl|qos|traffic|profile|gemport|tcont|pon-|card|rack|shelf|crtv|load-balance|operator-mode|config-version|timestamp_write|Building)/

export function parseConfig(text: string): Block[] {
  const blocks: Block[] = []
  let cur: Block | null = null
  // Lines keep their trailing spaces until the end: a wrap usually falls just
  // after a space, and joining the halves must keep it.
  const join = (tail: string) => {
    if (!cur) return
    if (cur.lines.length) cur.lines[cur.lines.length - 1] += tail
    else cur.header += tail
  }
  for (const raw of text.replace(/\r/g, '').split('\n')) {
    if (raw.trim() === '!' || raw.trim() === '') {
      if (cur) blocks.push(cur)
      cur = null
      continue
    }
    // A block's own lines are indented by two spaces. A line indented by one
    // is the tail of a wrapped line that broke just before a space.
    if (raw.startsWith('  ')) {
      if (cur) cur.lines.push(raw.slice(2))
      continue
    }
    if (raw.startsWith(' ')) {
      join(raw)
      continue
    }
    if (cur && !HEADER.test(raw)) {
      // A wrapped line's tail at the left edge.
      join(raw)
      continue
    }
    if (cur) blocks.push(cur)
    cur = { header: raw.trimEnd(), lines: [] }
  }
  if (cur) blocks.push(cur)
  for (const b of blocks) {
    b.header = b.header.trim()
    b.lines = b.lines.map((l) => l.trim()).filter(Boolean)
  }
  return blocks
}

const slotOf = (header: string) => /_1\/(\d+)\/\d+/.exec(header)?.[1]

/** The ONUs registered on a slot, by port: "2/3:14" → type. */
export function onusOn(blocks: Block[], slot?: number): Map<string, string> {
  const out = new Map<string, string>()
  for (const b of blocks) {
    const m = /^interface gpon-olt_1\/(\d+)\/(\d+)$/.exec(b.header)
    if (!m || (slot != null && Number(m[1]) !== slot)) continue
    for (const l of b.lines) {
      const o = /^onu (\d+) type (\S+) sn /.exec(l)
      if (o) out.set(m[1] + '/' + m[2] + ':' + o[1], o[2])
    }
  }
  return out
}

/**
 * Commands that put a slot's ports, ONUs and ONU settings back, in the order
 * the OLT needs: ports with their ONU registrations first, then each ONU's
 * speed and VLAN, then its own settings. Run inside `configure terminal`.
 */
export function slotRestore(blocks: Block[], slot: number): string[] {
  const mine = blocks.filter((b) => slotOf(b.header) === String(slot))
  const order = (h: string) =>
    h.startsWith('interface gpon-olt_') ? 0 : h.startsWith('interface gpon-onu_') ? 1 : h.startsWith('pon-onu-mng ') ? 2 : 3
  const out: string[] = []
  for (const b of [...mine].sort((a, z) => order(a.header) - order(z.header))) {
    out.push(b.header, ...b.lines, 'exit')
  }
  return out
}

/** Lines in an ONU's own settings that are extras, not what gets it online. */
const EXTRA = /^(tr069-mgmt|security-mgmt|dhcp-ip|veip \d+ port|wifi|ssid|mvlan|igmp)/

/**
 * The ONU-side settings most of this OLT's ONUs share, and how many share it.
 * Only offered when nearly all of them agree; a mixed OLT is left alone.
 */
export function onuTemplate(blocks: Block[]): { lines: string[]; share: number; count: number } | null {
  const shapes = new Map<string, number>()
  let total = 0
  for (const b of blocks) {
    if (!b.header.startsWith('pon-onu-mng ')) continue
    const core = b.lines.filter((l) => !EXTRA.test(l))
    if (core.length === 0) continue
    total += 1
    const key = core.join('\n')
    shapes.set(key, (shapes.get(key) ?? 0) + 1)
  }
  if (total === 0) return null
  const [key, n] = [...shapes.entries()].sort((a, z) => z[1] - a[1])[0]
  return { lines: key.split('\n'), share: n / total, count: total }
}

/** ONUs (as "slot/port:n") that have no ONU-side settings in this configuration. */
export function onusWithoutSettings(blocks: Block[], slot?: number, port?: number): string[] {
  const have = new Set(
    blocks
      .filter((b) => b.header.startsWith('pon-onu-mng gpon-onu_1/'))
      .map((b) => b.header.replace('pon-onu-mng gpon-onu_1/', ''))
  )
  return [...onusOn(blocks, slot).keys()].filter(
    (k) => !have.has(k) && (port == null || k.split(':')[0] === slot + '/' + port)
  )
}

/** The card type to configure for what is running: GTGHK → GTGH, GTGOG → GTGO. */
export function cardTypeFor(actual: string): string {
  return actual.trim().toUpperCase().slice(0, 4)
}
