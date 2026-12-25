import 'server-only'

import { routerLoginFor } from '@/lib/data/router-logins'
import { isDemoCompany } from '@/lib/demo'
import type {
  LearnedSetup,
  OltAuthoriseResult,
  OltChangePlan,
  OltConfigChange,
  OltDriver,
  OltInfo,
  OltOnu,
  OltOnuAction,
  OltOnuDetail,
  OltOnuLists,
  OltPendingOnu,
  OltSpeedProfile,
  OltVlan,
  OnuServiceSetup,
} from '@/lib/olt/types'
import { CliError, type CliTarget } from '@/lib/olt/telnet'

/**
 * THE DEMO COMPANY'S OLT (owner, 25 Dec 2026: "Northwind is one of the big
 * decision things for potential tenants"). Northwind's ZTE C320 does not
 * exist, so every OLT screen there is answered from here instead of over
 * telnet: the same shapes a real C320 gives, with ONUs tied to Northwind's
 * fibre customers by their routers' addresses.
 *
 * Changes a visitor makes (authorising, renaming, a new VLAN) are kept in this
 * process, so they show for the rest of the visit; a restart or the nightly
 * demo reset puts it back. Nothing here ever opens a connection.
 */

/** The address the OLT code is handed for the demo OLT, so it is never mistaken for a real one. */
export const DEMO_OLT_HOST = 'demo-olt.invalid'

export const isDemoTarget = (t: CliTarget) => t.host === DEMO_OLT_HOST

/** The router an OLT sits behind, or, for the demo company, a stand-in that leads here. */
export async function oltRouterLogin(companyId: number, tunnelId: number) {
  if (await isDemoCompany(companyId)) {
    return { id: tunnelId, companyId, name: 'Core router', tunnelIp: DEMO_OLT_HOST } as unknown as NonNullable<Awaited<ReturnType<typeof routerLoginFor>>>
  }
  return routerLoginFor(companyId, tunnelId)
}

type DemoOnu = OltOnu & { name: string; description: string | null; setup: OnuServiceSetup; distance: number; upSince: number }

const DAY = 86_400_000
const SETUP: OnuServiceSetup = { onuVlan: 100, vlan: 100, upProfile: 'UP-20M', downProfile: 'DOWN-50M' }

/** Northwind's fibre customers' routers: 02:DE:00:00:01:01 to :08. */
const mac = (n: number) => '02:DE:00:00:01:0' + n

function startingOnus(): DemoOnu[] {
  const now = Date.now()
  const o = (
    port: number, index: number, sn: string, type: string, rx: number | null, macN: number, name: string,
    extra: Partial<DemoOnu> = {}
  ): DemoOnu => ({
    id: 'gpon-onu_1/1/' + port + ':' + index,
    port: 'gpon-olt_1/1/' + port,
    index,
    type,
    sn,
    phase: rx == null ? 'LOS' : 'working',
    online: rx != null,
    rx,
    tx: rx == null ? null : Math.round((rx - 4.1) * 10) / 10,
    macs: [mac(macN)],
    name,
    description: null,
    setup: { ...SETUP },
    distance: 600 + ((port * 7 + index * 13) % 9) * 410,
    upSince: now - (3 + ((port + index) % 9)) * DAY - index * 3_600_000,
    ...extra,
  })
  return [
    o(1, 1, 'ZTEGC8A31F01', 'ZTE-F670L', -19.2, 1, 'Paulette Gordon'),
    o(1, 2, 'HWTC4B7E2A11', 'HG8546M', -21.6, 2, 'Courtney Lawrence'),
    o(1, 3, 'ZTEGC8A31F07', 'ZTE-F660', -23.4, 3, 'Blue Mahoe Cafe'),
    o(2, 1, 'ZTEGC9B02C14', 'ZTE-F670L', -20.1, 4, 'Marlon Edwards', { setup: { ...SETUP, upProfile: 'UP-50M', downProfile: 'DOWN-100M' } }),
    o(2, 2, 'HWTC7D90AC33', 'HG8546M', -27.9, 5, 'Shanice Morgan'),
    o(2, 3, 'VSOL1A2B3C4D', 'V2801SG', null, 6, 'Dwayne Clarke'),
    o(3, 1, 'ZTEGCA1D55E2', 'ZTE-F663', -22.0, 7, 'Hilltop Pharmacy', { setup: { ...SETUP, upProfile: 'UP-10M', downProfile: 'DOWN-25M' } }),
    o(3, 2, 'ZTEGCA1D5612', 'ZTE-F670L', -18.6, 8, 'Garfield Henry'),
  ]
}

const startingPending = (): OltPendingOnu[] => [
  { port: 'gpon-olt_1/1/3', sn: 'ZTEGCB7731AA', model: 'F670L' },
  { port: 'gpon-olt_1/1/1', sn: 'HWTC88F1D2E0', model: 'HG8546M' },
]

const startingVlans = (): OltVlan[] => [
  { id: 100, name: 'Internet', description: 'Customer internet', untagged: null, tagged: 'xgei_1/3/1' },
  { id: 200, name: 'IPTV', description: null, untagged: null, tagged: 'xgei_1/3/1' },
  { id: 999, name: 'Management', description: 'OLT management', untagged: 'gei_1/3/2', tagged: 'xgei_1/3/1' },
]

const startingProfiles = (): OltSpeedProfile[] => [
  { name: 'UP-10M', direction: 'up', kbps: 10240, raw: 'type 4 maximum 10240' },
  { name: 'UP-20M', direction: 'up', kbps: 20480, raw: 'type 4 maximum 20480' },
  { name: 'UP-50M', direction: 'up', kbps: 51200, raw: 'type 4 maximum 51200' },
  { name: 'DOWN-25M', direction: 'down', kbps: 25600, raw: 'sir 25600 pir 25600' },
  { name: 'DOWN-50M', direction: 'down', kbps: 51200, raw: 'sir 51200 pir 51200' },
  { name: 'DOWN-100M', direction: 'down', kbps: 102400, raw: 'sir 102400 pir 102400' },
]

type State = {
  onus: DemoOnu[]
  pending: OltPendingOnu[]
  vlans: OltVlan[]
  profiles: OltSpeedProfile[]
  ponOff: Set<string>
  descriptions: Map<string, string>
  uplinkMode: Map<string, 'trunk' | 'hybrid' | 'access'>
}

const g = globalThis as unknown as { __ispmanDemoOlt?: State }
function state(): State {
  if (!g.__ispmanDemoOlt) {
    g.__ispmanDemoOlt = {
      onus: startingOnus(),
      pending: startingPending(),
      vlans: startingVlans(),
      profiles: startingProfiles(),
      ponOff: new Set(),
      descriptions: new Map([['gpon-olt_1/1/1', 'Riverside Road'], ['gpon-olt_1/1/2', 'Hilltop Estate'], ['gpon-olt_1/1/3', 'Oak Street shops']]),
      uplinkMode: new Map([['xgei_1/3/1', 'trunk'], ['gei_1/3/2', 'access']]),
    }
  }
  return g.__ispmanDemoOlt
}

/** Put the demo OLT back as it started (the nightly demo reset). */
export function resetDemoOlt() {
  g.__ispmanDemoOlt = undefined
}

/** A steady wobble so readings move a little between visits but never jump. */
const wobble = (seed: number, size: number) => Math.round(Math.sin(Date.now() / 600_000 + seed) * size * 10) / 10

function liveOnu(o: DemoOnu, i: number): DemoOnu {
  if (!o.online || o.rx == null) return o
  const rx = Math.round((o.rx + wobble(i, 0.3)) * 10) / 10
  return { ...o, rx, tx: Math.round((rx - 4.1) * 10) / 10 }
}

function info(): OltInfo {
  const s = state()
  const ports = (slot: number, n: number) =>
    Array.from({ length: n }, (_, i) => {
      const name = 'gpon-olt_1/' + slot + '/' + (i + 1)
      const on = s.onus.filter((o) => o.port === name)
      const enabled = !s.ponOff.has(name)
      return {
        name,
        enabled,
        up: enabled && on.some((o) => o.online),
        description: s.descriptions.get(name) ?? null,
        capacity: 128,
        registered: on.length,
        inBps: on.length ? 4_000_000 + on.length * 1_900_000 : 0,
        outBps: on.length ? 21_000_000 + on.length * 9_400_000 : 0,
      }
    })
  return {
    name: 'Northwind-C320',
    model: 'ZXA10 C320',
    version: 'V2.1.0',
    uptime: '87 days, 4:12:33',
    cards: [
      { slot: 1, configured: 'GTGH', actual: 'GTGHK', ports: 16, hardware: 'V1.0.0', software: 'V2.1.0', status: 'INSERVICE' },
      { slot: 2, configured: 'GTGO', actual: 'GTGOG', ports: 8, hardware: 'V1.0.0', software: 'V2.1.0', status: 'INSERVICE' },
      { slot: 3, configured: 'SMXA', actual: 'SMXA', ports: 3, hardware: 'V2.0.0', software: 'V2.1.0', status: 'INSERVICE', cpu: 14, memory: 41 },
      { slot: 4, configured: 'SMXA', actual: 'SMXA', ports: 3, hardware: 'V2.0.0', software: 'V2.1.0', status: 'STANDBY', cpu: 3, memory: 37 },
      { slot: 5, configured: 'PRAM', actual: 'PRAM', ports: null, hardware: null, software: null, status: 'INSERVICE' },
    ],
    uplinks: [
      { name: 'xgei_1/3/1', enabled: true, up: true, medium: 'fibre', duplex: 'full', description: 'To core router', inBps: 38_400_000 + wobble(1, 2) * 1e6, outBps: 186_000_000 + wobble(2, 9) * 1e6, linkKnown: true, mode: s.uplinkMode.get('xgei_1/3/1') ?? 'trunk', pvid: 1 },
      { name: 'gei_1/3/2', enabled: true, up: true, medium: 'copper', duplex: 'full', description: 'Management', inBps: 41_000, outBps: 63_000, linkKnown: true, mode: s.uplinkMode.get('gei_1/3/2') ?? 'access', pvid: 999 },
      { name: 'xgei_1/4/1', enabled: false, up: false, medium: 'fibre', duplex: null, description: null, inBps: 0, outBps: 0, linkKnown: true, mode: 'trunk', pvid: 1 },
    ],
    ponPorts: [...ports(1, 16), ...ports(2, 8)],
    vlans: s.vlans,
    speedProfiles: s.profiles,
    onus: {
      authorised: s.onus.length,
      unauthorised: s.pending.length,
      offline: s.onus.filter((o) => !o.online).length,
    },
  }
}

function find(id: string): DemoOnu {
  const o = state().onus.find((x) => x.id === id)
  if (!o) throw new CliError('There is no ONU ' + id + ' on this OLT.')
  return o
}

function detail(id: string): OltOnuDetail {
  const i = state().onus.findIndex((x) => x.id === id)
  const o = liveOnu(find(id), i)
  const hours = Math.floor((Date.now() - o.upSince) / 3_600_000)
  const fmt = (t: number) => new Date(t).toISOString().slice(0, 19).replace('T', ' ')
  return {
    id: o.id,
    name: o.name,
    description: o.description,
    type: o.type,
    sn: o.sn,
    phase: o.disabled ? 'disable' : o.phase,
    online: o.online && !o.disabled,
    distance: o.distance + 'm',
    onlineFor: o.online ? Math.floor(hours / 24) + 'd ' + (hours % 24) + 'h' : null,
    onuRx: o.rx ?? null,
    onuTx: o.online ? 2.1 : null,
    oltRx: o.tx ?? null,
    oltTx: o.online ? 5.3 : null,
    vendor: (o.sn ?? '').slice(0, 4),
    model: o.type,
    firmware: (o.sn ?? '').startsWith('HWTC') ? 'V5R020C10S115' : (o.sn ?? '').startsWith('VSOL') ? 'V2.1.08' : 'V9.0.11P1N8',
    history: o.online
      ? [
          { up: fmt(o.upSince), down: null, cause: null },
          { up: fmt(o.upSince - 9 * DAY), down: fmt(o.upSince - 2 * 3_600_000), cause: 'DyingGasp' },
          { up: fmt(o.upSince - 31 * DAY), down: fmt(o.upSince - 9 * DAY - 600_000), cause: 'LOS' },
        ]
      : [{ up: fmt(Date.now() - 12 * DAY), down: fmt(Date.now() - 5 * 3_600_000), cause: 'LOS' }],
    traffic: o.online
      ? { downBps: 6_200_000 + wobble(i, 3) * 1e6, upBps: 900_000 + wobble(i + 3, 0.4) * 1e6, downBytes: 412_884_221_331, upBytes: 38_201_447_902 }
      : null,
    disabled: o.disabled ?? false,
    setup: o.setup,
  }
}

/* ---------------------------------------------- settings changes, as a C320 -- */

function plan(change: OltConfigChange): OltChangePlan {
  const s = state()
  switch (change.kind) {
    case 'vlan-add':
      if (s.vlans.some((v) => v.id === change.vlan)) throw new CliError('VLAN ' + change.vlan + ' already exists.')
      return {
        summary: 'Add VLAN ' + change.vlan + (change.name ? ' (' + change.name + ')' : ''),
        commands: ['vlan ' + change.vlan, ...(change.name ? ['name ' + change.name] : []), 'exit'],
        undo: ['no vlan ' + change.vlan],
      }
    case 'vlan-remove': {
      if (change.vlan === 999) throw new CliError('VLAN 999 carries this OLT\'s management. Removing it would cut ISPMan off from the OLT.')
      const users = s.onus.filter((o) => o.setup.vlan === change.vlan).length
      if (users) throw new CliError(users + ' ONUs carry their customers on VLAN ' + change.vlan + '. Move them first.')
      return { summary: 'Remove VLAN ' + change.vlan, commands: ['no vlan ' + change.vlan], undo: ['vlan ' + change.vlan, 'exit'] }
    }
    case 'uplink-vlan-add':
      return {
        summary: 'Carry VLAN ' + change.vlan + ' on ' + change.port + (change.tagged ? ' (tagged)' : ' (untagged)'),
        commands: ['interface ' + change.port, 'switchport vlan ' + change.vlan + (change.tagged ? ' tag' : ' untag'), 'exit'],
        undo: ['interface ' + change.port, 'no switchport vlan ' + change.vlan, 'exit'],
      }
    case 'uplink-vlan-remove':
      if (change.vlan === 999 && change.port === 'xgei_1/3/1') throw new CliError('That would cut ISPMan off from the OLT.')
      return {
        summary: 'Stop carrying VLAN ' + change.vlan + ' on ' + change.port,
        commands: ['interface ' + change.port, 'no switchport vlan ' + change.vlan, 'exit'],
        undo: ['interface ' + change.port, 'switchport vlan ' + change.vlan + ' tag', 'exit'],
      }
    case 'port-description':
      return {
        summary: 'Name ' + change.port + ' "' + change.text + '"',
        commands: ['interface ' + change.port, 'description ' + change.text, 'exit'],
        undo: ['interface ' + change.port, s.descriptions.get(change.port) ? 'description ' + s.descriptions.get(change.port) : 'no description', 'exit'],
      }
    case 'pon-enable':
      return { summary: 'Switch on ' + change.port, commands: ['interface ' + change.port, 'no shutdown', 'exit'], undo: ['interface ' + change.port, 'shutdown', 'exit'] }
    case 'pon-disable': {
      const n = s.onus.filter((o) => o.port === change.port && o.online).length
      return {
        summary: 'Switch off ' + change.port,
        commands: ['interface ' + change.port, 'shutdown', 'exit'],
        undo: ['interface ' + change.port, 'no shutdown', 'exit'],
        warning: n ? n + ' customers on this port lose service until it is switched back on.' : undefined,
      }
    }
    case 'uplink-mode':
      return {
        summary: 'Set ' + change.port + ' to ' + change.mode,
        commands: ['interface ' + change.port, 'switchport mode ' + change.mode, 'exit'],
        undo: ['interface ' + change.port, 'switchport mode ' + (s.uplinkMode.get(change.port) ?? 'trunk'), 'exit'],
      }
    case 'uplink-pvid':
      return {
        summary: 'Untagged traffic on ' + change.port + ' goes to VLAN ' + change.vlan,
        commands: ['interface ' + change.port, 'switchport default vlan ' + change.vlan, 'exit'],
        undo: ['interface ' + change.port, 'switchport default vlan 1', 'exit'],
      }
    case 'speed-add': {
      const kbps = Math.round(change.mbps * 1024)
      const line = change.direction === 'up'
        ? 'profile tcont ' + change.name + ' type 4 maximum ' + kbps
        : 'profile traffic ' + change.name + ' sir ' + kbps + ' pir ' + kbps
      return {
        summary: 'Add ' + (change.direction === 'up' ? 'upload' : 'download') + ' speed ' + change.name + ' (' + change.mbps + ' Mbps)',
        commands: ['gpon', line, 'exit'],
        undo: ['gpon', 'no profile ' + (change.direction === 'up' ? 'tcont ' : 'traffic ') + change.name, 'exit'],
      }
    }
    case 'speed-remove': {
      const users = s.onus.filter((o) => (change.direction === 'up' ? o.setup.upProfile : o.setup.downProfile) === change.name).length
      if (users) throw new CliError(users + ' ONUs use ' + change.name + '. Give them another speed first.')
      return {
        summary: 'Remove speed ' + change.name,
        commands: ['gpon', 'no profile ' + (change.direction === 'up' ? 'tcont ' : 'traffic ') + change.name, 'exit'],
        undo: [],
      }
    }
  }
}

/** Takes effect the commands this module wrote (it reads back only its own wording). */
function run(commands: string[]): number {
  const s = state()
  let port: string | null = null
  for (const c of commands) {
    let m: RegExpExecArray | null
    if ((m = /^interface (\S+)$/.exec(c))) port = m[1]
    else if (c === 'exit') port = port && port.startsWith('vlan') ? null : port
    else if ((m = /^vlan (\d+)$/.exec(c)) && !s.vlans.some((v) => v.id === Number(m![1]))) s.vlans.push({ id: Number(m[1]), name: null, description: null, untagged: null, tagged: null })
    else if ((m = /^name (.+)$/.exec(c)) && s.vlans.length) s.vlans[s.vlans.length - 1].name = m[1]
    else if ((m = /^no vlan (\d+)$/.exec(c))) s.vlans = s.vlans.filter((v) => v.id !== Number(m![1]))
    else if ((m = /^description (.+)$/.exec(c)) && port) s.descriptions.set(port, m[1])
    else if (c === 'no description' && port) s.descriptions.delete(port)
    else if (c === 'shutdown' && port) s.ponOff.add(port)
    else if (c === 'no shutdown' && port) s.ponOff.delete(port)
    else if ((m = /^switchport mode (trunk|hybrid|access)$/.exec(c)) && port) s.uplinkMode.set(port, m[1] as 'trunk')
    else if ((m = /^profile tcont (\S+) type 4 maximum (\d+)$/.exec(c))) s.profiles.push({ name: m[1], direction: 'up', kbps: Number(m[2]), raw: 'type 4 maximum ' + m[2] })
    else if ((m = /^profile traffic (\S+) sir (\d+) pir (\d+)$/.exec(c))) s.profiles.push({ name: m[1], direction: 'down', kbps: Number(m[3]), raw: 'sir ' + m[2] + ' pir ' + m[3] })
    else if ((m = /^no profile (tcont|traffic) (\S+)$/.exec(c))) s.profiles = s.profiles.filter((p) => p.name !== m![2])
  }
  return commands.length
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))

export const demoOltDriver: OltDriver = {
  brand: 'zte',
  label: 'ZTE',
  async inspect() {
    await pause(400)
    return info()
  },
  async listOnus(): Promise<OltOnuLists> {
    await pause(300)
    const s = state()
    return {
      pending: s.pending.map((p) => ({ ...p })),
      onus: s.onus.map((o, i) => {
        const l = liveOnu(o, i)
        return { id: l.id, port: l.port, index: l.index, type: l.type, sn: l.sn, phase: l.disabled ? 'disable' : l.phase, online: l.online && !l.disabled, rx: l.rx, tx: l.tx, macs: l.macs, disabled: l.disabled }
      }),
    }
  },
  async onuDetail(_t, _c, id) {
    await pause(300)
    return detail(id)
  },
  async onuModels(_t, _c, ids) {
    const out: Record<string, string | null> = {}
    for (const id of ids) out[id] = state().onus.find((o) => o.id === id)?.type ?? null
    return out
  },
  async connectAcs() {
    return null
  },
  async setWifiPassword() {
    await pause(600)
    return null
  },
  async onuAction(_t, _c, id, action: OltOnuAction) {
    await pause(500)
    const s = state()
    const o = find(id)
    switch (action.kind) {
      case 'reboot':
        o.upSince = Date.now()
        break
      case 'remove':
        s.onus = s.onus.filter((x) => x.id !== id)
        if (o.sn) s.pending.push({ port: o.port, sn: o.sn, model: (o.type ?? '').replace(/^ZTE-/, '') || null })
        break
      case 'disable':
        o.disabled = true
        break
      case 'enable':
        o.disabled = false
        break
      case 'rename':
        o.name = action.name
        o.description = action.description || null
        break
      case 'service':
        o.setup = { ...o.setup, ...action.setup }
        break
      case 'speed':
        if (action.up !== null) o.setup.upProfile = action.up || null
        if (action.down !== null) o.setup.downProfile = action.down || null
        break
      case 'vsol-fix':
        break
    }
  },
  async authorise(_t, _c, items, vlan): Promise<OltAuthoriseResult[]> {
    await pause(800)
    const s = state()
    return items.map((it) => {
      const waiting = s.pending.find((p) => p.sn === it.sn && p.port === it.port)
      if (!waiting) return { sn: it.sn, port: it.port, ok: false, error: 'It is no longer waiting on ' + it.port + '.' }
      const used = s.onus.filter((o) => o.port === it.port).map((o) => o.index)
      const index = Math.max(0, ...used) + 1
      const setup: OnuServiceSetup = it.setup && it.setup !== 'learn' ? it.setup : { ...SETUP, vlan }
      s.pending = s.pending.filter((p) => p !== waiting)
      const id = it.port.replace('gpon-olt_', 'gpon-onu_') + ':' + index
      s.onus.push({
        id, port: it.port, index, type: waiting.model ? (waiting.sn.startsWith('ZTE') ? 'ZTE-' : '') + waiting.model : null, sn: it.sn,
        phase: 'working', online: true, rx: -20.4, tx: -24.5, macs: [], name: 'New customer', description: null,
        setup, distance: 1840, upSince: Date.now(),
      })
      return { sn: it.sn, port: it.port, ok: true, id, setup, learnedFrom: it.setup === 'learn' ? it.port.replace('gpon-olt_', 'gpon-onu_') + ':1' : undefined }
    })
  },
  async learnSetup(_t, _c, port): Promise<LearnedSetup | null> {
    await pause(500)
    const on = state().onus.filter((o) => o.port === port && o.online)
    if (!on.length) return null
    const first = on[0]
    const agreeing = on.filter((o) => o.setup.vlan === first.setup.vlan && o.setup.onuVlan === first.setup.onuVlan).length
    return {
      ...first.setup,
      from: first.id,
      agreeing,
      read: on.length,
      lines: [
        'tcont 1 profile ' + (first.setup.upProfile ?? 'UP-20M'),
        'gemport 1 tcont 1',
        'service-port 1 vport 1 user-vlan ' + (first.setup.onuVlan ?? first.setup.vlan) + ' vlan ' + first.setup.vlan,
      ],
    }
  },
  async planChange(_t, _c, change) {
    await pause(400)
    return plan(change)
  },
  async runCommands(_t, _c, commands) {
    await pause(700)
    return run(commands)
  },
}

/* ------------------------------------------------------- backups and jobs -- */

/** What a C320 prints for `show running-config`, for the demo OLT's backups. */
export function demoOltConfig(): string {
  const s = state()
  const lines = [
    '!<config-version>V2.1.0</config-version>',
    'hostname Northwind-C320',
    '!',
    'add-card rackno 1 shelfno 1 slotno 1 GTGH',
    'add-card rackno 1 shelfno 1 slotno 2 GTGO',
    'add-card rackno 1 shelfno 1 slotno 3 SMXA',
    'add-card rackno 1 shelfno 1 slotno 4 SMXA',
    '!',
    ...s.vlans.flatMap((v) => ['vlan ' + v.id, ...(v.name ? ['  name ' + v.name] : []), '!']),
    'gpon',
    ...s.profiles.map((p) => '  profile ' + (p.direction === 'up' ? 'tcont ' : 'traffic ') + p.name + ' ' + p.raw),
    '!',
    ...[...s.descriptions.entries()].flatMap(([port, d]) => ['interface ' + port, '  description ' + d, '!']),
    ...s.onus.flatMap((o) => [
      'interface ' + o.port,
      '  onu ' + o.index + ' type ' + (o.type ?? 'ZTE-F660') + ' sn ' + o.sn,
      '!',
      'interface ' + o.id,
      '  name ' + o.name,
      '  tcont 1 profile ' + (o.setup.upProfile ?? 'UP-20M'),
      '  gemport 1 tcont 1',
      '  service-port 1 vport 1 user-vlan ' + (o.setup.onuVlan ?? o.setup.vlan) + ' vlan ' + o.setup.vlan,
      '!',
      'pon-onu-mng ' + o.id,
      '  service internet gemport 1 vlan ' + (o.setup.onuVlan ?? o.setup.vlan),
      '!',
    ]),
    'end',
  ]
  return lines.join('\n')
}

/** A card job on the demo OLT, stepped through as a real one reports itself. */
export async function runDemoJob(
  kind: 'card-replace' | 'card-prepare' | 'repair-settings',
  params: { slot?: number; port?: number },
  update: (patch: Record<string, unknown>) => Promise<void>,
  storeBackup: (config: string, reason: string) => Promise<number>
): Promise<void> {
  const slot = params.slot ?? 1
  const onus = state().onus.filter((o) => o.port.startsWith('gpon-olt_1/' + slot + '/'))
  const step = async (patch: Record<string, unknown>, ms = 1500) => {
    await update(patch)
    await pause(ms)
  }
  if (kind === 'card-prepare') {
    await step({ step: 'Checking the card' })
    await step({ step: 'Backing up the OLT' })
    await step({ step: 'Reading the settings of ' + onus.length + ' ONUs', done: onus.length, total: onus.length })
    const backupId = await storeBackup(demoOltConfig(), 'before card replacement (slot ' + slot + ')')
    await step({ backup_id: backupId, step: 'Counting who is online' }, 800)
    const result = { slot, card: slot === 2 ? 'GTGO' : 'GTGH', ports: slot === 2 ? 8 : 16, onus: onus.length, saved: onus.length, online: onus.filter((o) => o.online).length }
    await update({ status: 'done', step: 'Finished', result, finished_at: new Date().toISOString() })
    return
  }
  if (kind === 'card-replace') {
    await step({ step: 'Checking the card' })
    await step({ step: 'Backing up the OLT' })
    await step({ step: 'Reading the settings of ' + onus.length + ' ONUs', done: onus.length, total: onus.length })
    const backupId = await storeBackup(demoOltConfig(), 'before card setup (slot ' + slot + ')')
    await step({ backup_id: backupId, step: 'Removing the old card setting' })
    await step({ step: 'Adding the new card' })
    await step({ step: 'Putting back ' + onus.length + ' ONUs and their settings', done: onus.length, total: onus.length }, 2500)
    await step({ step: 'Switching on the new ports' })
    await step({ step: 'Checking ONUs are back' }, 2500)
    const online = onus.filter((o) => o.online).length
    const result = {
      onlineBefore: online, fromPrepared: false, slot, card: slot === 2 ? 'GTGO' : 'GTGH', ports: slot === 2 ? 8 : 16,
      onus: onus.length, online, offline: onus.length - online, repaired: 0, skipped: 0, skippedSample: [],
    }
    await update({ status: 'done', step: 'Finished', result, finished_at: new Date().toISOString() })
    return
  }
  const scope = params.port ? onus.filter((o) => o.port.endsWith('/' + params.port)) : onus
  await step({ step: 'Backing up the OLT' })
  const backupId = await storeBackup(demoOltConfig(), 'before settings repair')
  await step({ backup_id: backupId, step: 'Checking ' + scope.length + ' ONUs for their settings', done: scope.length, total: scope.length })
  await update({ status: 'done', step: 'Finished', result: { repaired: 0, skipped: 0 }, finished_at: new Date().toISOString() })
}
