import 'server-only'

import snmp, { type Session, type Varbind } from 'net-snmp'

/**
 * Reading a radio over SNMP (v1, read-only: all airMAX radios answer it).
 *
 * EACH VALUE ASKED FOR ON ITS OWN. In SNMP v1 one missing value fails the
 * whole request, and not every firmware has every value (CPU load, say). So
 * every value is its own small request, all at once, and whatever answers is
 * kept.
 *
 * Index 1 of Ubiquiti's tables is the radio's first wireless interface, which
 * on an airMAX radio is the only one.
 */

const OID = {
  sysDescr: '1.3.6.1.2.1.1.1.0',
  sysUpTime: '1.3.6.1.2.1.1.3.0',
  sysName: '1.3.6.1.2.1.1.5.0',
  // UBNT-AirMAX-MIB, ubntWlStatTable
  ssid: '1.3.6.1.4.1.41112.1.4.5.1.2.1',
  signal: '1.3.6.1.4.1.41112.1.4.5.1.5.1',
  ccq: '1.3.6.1.4.1.41112.1.4.5.1.7.1',
  noise: '1.3.6.1.4.1.41112.1.4.5.1.8.1',
  txRate: '1.3.6.1.4.1.41112.1.4.5.1.9.1',
  rxRate: '1.3.6.1.4.1.41112.1.4.5.1.10.1',
  clients: '1.3.6.1.4.1.41112.1.4.5.1.15.1',
  // ubntRadioTable
  frequency: '1.3.6.1.4.1.41112.1.4.1.1.4.1',
  txPower: '1.3.6.1.4.1.41112.1.4.1.1.6.1',
  // UCD-SNMP-MIB
  load1: '1.3.6.1.4.1.2021.10.1.3.1',
  memTotal: '1.3.6.1.4.1.2021.4.5.0',
  memFree: '1.3.6.1.4.1.2021.4.6.0',
} as const

const IF_DESCR = '1.3.6.1.2.1.2.2.1.2'
const IF_IN = '1.3.6.1.2.1.2.2.1.10.'
const IF_OUT = '1.3.6.1.2.1.2.2.1.16.'

export type RadioReading = {
  name: string | null
  firmware: string | null
  uptimeSeconds: number | null
  ssid: string | null
  signal: number | null
  noise: number | null
  ccq: number | null
  clients: number | null
  txRate: number | null
  rxRate: number | null
  frequency: number | null
  txPower: number | null
  load1: number | null
  memUsedPercent: number | null
  /** The wireless interface's byte counters, and when they were read. */
  wlan: { name: string; inOctets: number; outOctets: number; at: number } | null
  /** Bits per second since the reading before, when there was one. */
  inBps: number | null
  outBps: number | null
}

function open(host: string, port: number, community: string) {
  const s = snmp.createSession(host, community, { port, retries: 1, timeout: 2500, version: snmp.Version1 })
  s.on('error', () => {})
  return s
}

function getOne(s: Session, oid: string): Promise<unknown> {
  return new Promise((resolve) => {
    s.get([oid], (err: Error | null, vbs: Varbind[]) => {
      if (err || !vbs?.length || snmp.isVarbindError(vbs[0])) return resolve(undefined)
      resolve(vbs[0].value)
    })
  })
}

function walk(s: Session, oid: string): Promise<{ oid: string; value: unknown }[]> {
  return new Promise((resolve) => {
    const rows: { oid: string; value: unknown }[] = []
    s.subtree(
      oid,
      20,
      (vbs: Varbind[]) => {
        for (const vb of vbs) if (!snmp.isVarbindError(vb)) rows.push({ oid: vb.oid, value: vb.value })
      },
      () => resolve(rows)
    )
  })
}

const text = (v: unknown): string | null =>
  v == null ? null : Buffer.isBuffer(v) ? v.toString('utf8').trim() || null : String(v).trim() || null
const num = (v: unknown): number | null => {
  const t = text(v)
  if (t == null) return null
  const n = Number(t)
  return Number.isFinite(n) ? n : null
}

const WRAP = 2 ** 32

/** Just "does it answer": the radio's name, or null. For checking right after turning SNMP on. */
export async function snmpAnswers(host: string, port: number, community: string): Promise<string | null> {
  const s = open(host, port, community)
  try {
    const v = await getOne(s, OID.sysName)
    return v === undefined ? null : text(v) ?? ''
  } finally {
    s.close()
  }
}

/* ----------------------------------------------------------------------------
 * Who is connected to an access point
 *
 * UBNT-AirMAX-MIB ubntStaTable, one row per connected radio, indexed by the
 * wireless interface and the station's MAC (six numbers on the end of each
 * OID). Read when someone opens the access point, not on every pass.
 * ------------------------------------------------------------------------- */

const STA = '1.3.6.1.4.1.41112.1.4.7.1.'
const STA_COLUMNS: Record<string, keyof Station> = {
  '2': 'name',
  '3': 'signal',
  '4': 'noise',
  '5': 'distance',
  '6': 'ccq',
  '10': 'ip',
  '11': 'txRate',
  '12': 'rxRate',
  '15': 'connectedSeconds',
}
const PRODUCT_NAME = '1.2.840.10036.3.1.2.1.3'

export type Station = {
  mac: string
  name: string | null
  signal: number | null
  noise: number | null
  distance: number | null
  ccq: number | null
  ip: string | null
  txRate: number | null
  rxRate: number | null
  connectedSeconds: number | null
}

function ipText(v: unknown): string | null {
  if (Buffer.isBuffer(v) && v.length === 4) return Array.from(v).join('.')
  const t = text(v)
  return t && /^\d+\.\d+\.\d+\.\d+$/.test(t) ? t : null
}

/** The access point's model (from the 802.11 MIB airOS fills in) and everyone connected to it. */
export async function readStations(
  host: string,
  port: number,
  community: string
): Promise<{ model: string | null; stations: Station[] } | null> {
  const s = open(host, port, community)
  try {
    const name = await getOne(s, OID.sysName)
    if (name === undefined) return null
    // Only the columns shown, each walked at the same time: SNMP v1 fetches
    // one value per round trip, and the whole table would take a minute.
    const [columns, product] = await Promise.all([
      Promise.all(Object.keys(STA_COLUMNS).map((c) => walk(s, STA + c))),
      walk(s, PRODUCT_NAME),
    ])
    const rows = columns.flat()
    const byMac = new Map<string, Station>()
    for (const r of rows) {
      const rest = r.oid.slice(STA.length).split('.')
      const column = STA_COLUMNS[rest[0]]
      if (!column || rest.length < 7) continue
      const mac = rest.slice(-6).map((n) => Number(n).toString(16).padStart(2, '0').toUpperCase()).join(':')
      const st = byMac.get(mac) ?? {
        mac, name: null, signal: null, noise: null, distance: null, ccq: null, ip: null,
        txRate: null, rxRate: null, connectedSeconds: null,
      }
      if (column === 'name') st.name = text(r.value)
      else if (column === 'ip') st.ip = ipText(r.value)
      else if (column === 'connectedSeconds') {
        const t = num(r.value)
        st.connectedSeconds = t == null ? null : Math.floor(t / 100)
      } else st[column] = num(r.value) as never
      byMac.set(mac, st)
    }
    return {
      model: product.length ? text(product[0].value) : null,
      stations: [...byMac.values()].sort((a, b) => (b.signal ?? -999) - (a.signal ?? -999)),
    }
  } finally {
    s.close()
  }
}

/**
 * One full reading. Null when the radio does not answer at all (wrong
 * community, SNMP off, or not reachable).
 */
export async function readRadio(
  host: string,
  port: number,
  community: string,
  previous: RadioReading | null
): Promise<RadioReading | null> {
  const s = open(host, port, community)
  try {
    const name = await getOne(s, OID.sysName)
    if (name === undefined) return null
    const keys = Object.keys(OID) as (keyof typeof OID)[]
    const values = await Promise.all(keys.map((k) => (k === 'sysName' ? Promise.resolve(name) : getOne(s, OID[k]))))
    const v = Object.fromEntries(keys.map((k, i) => [k, values[i]])) as Record<keyof typeof OID, unknown>

    // The wireless interface: ath0 on airOS 6 and 8, wlan0 on some.
    let wlan: RadioReading['wlan'] = null
    const ifs = await walk(s, IF_DESCR)
    const hit = ifs.find((r) => /^(ath0|wlan0)$/.test(text(r.value) ?? ''))
    if (hit) {
      const idx = hit.oid.split('.').pop() as string
      const [i, o] = await Promise.all([getOne(s, IF_IN + idx), getOne(s, IF_OUT + idx)])
      const inO = num(i)
      const outO = num(o)
      if (inO != null && outO != null) wlan = { name: text(hit.value) as string, inOctets: inO, outOctets: outO, at: Date.now() }
    }

    let inBps: number | null = null
    let outBps: number | null = null
    const before = previous?.wlan
    if (wlan && before && before.name === wlan.name) {
      const secs = (wlan.at - before.at) / 1000
      if (secs > 30 && secs < 3600) {
        const d = (a: number, b: number) => (a >= b ? a - b : a + WRAP - b)
        inBps = Math.round((d(wlan.inOctets, before.inOctets) * 8) / secs)
        outBps = Math.round((d(wlan.outOctets, before.outOctets) * 8) / secs)
      }
    }

    const memTotal = num(v.memTotal)
    const memFree = num(v.memFree)
    const ticks = num(v.sysUpTime)
    return {
      name: text(name),
      firmware: text(v.sysDescr),
      uptimeSeconds: ticks == null ? null : Math.floor(ticks / 100),
      ssid: text(v.ssid),
      signal: num(v.signal),
      noise: num(v.noise),
      ccq: num(v.ccq),
      clients: num(v.clients),
      txRate: num(v.txRate),
      rxRate: num(v.rxRate),
      frequency: num(v.frequency),
      txPower: num(v.txPower),
      load1: num(v.load1),
      memUsedPercent: memTotal && memFree != null ? Math.round(((memTotal - memFree) / memTotal) * 100) : null,
      wlan,
      inBps,
      outBps,
    }
  } finally {
    s.close()
  }
}
