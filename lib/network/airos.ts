import 'server-only'

import { Client } from 'ssh2'

/**
 * Logging in to a Ubiquiti airOS radio over SSH: to look (checkRadio) and to
 * turn SNMP on (enableSnmp).
 *
 * WHAT IT CHANGES, AND NOTHING ELSE. airOS keeps its settings as key=value
 * lines in /tmp/system.cfg and writes them to flash with cfgmtd. The four SNMP
 * lines the web page's Services > SNMP Agent sets are replaced:
 *
 *   snmp.status=enabled
 *   snmp.community=<the company's>
 *   snmp.contact=<the company's>
 *   snmp.location=<the radio's site>
 *
 * Every other line is copied as it was. A copy of the old file is kept in
 * /tmp/system.cfg.ispman-bak until the radio restarts, and a failed save puts
 * the old file straight back.
 *
 * NOT AN airOS RADIO, NOT TOUCHED. A file without an snmp.status line, or a
 * radio without cfgmtd, is something else (LTU, UniFi, a MikroTik), and is
 * left exactly as it was.
 *
 * APPLYING. rc.softrestart reloads the settings the way the web page's Apply
 * does. Wireless may blink for a few seconds, which is why the batch offers to
 * run after hours. It runs in the background on the radio so the SSH session
 * can close cleanly first.
 */

export type RadioLogin = { host: string; port: number; user: string; password: string }

export type RadioOutcome =
  | 'done'
  | 'wrong_login'
  | 'unreachable'
  | 'not_airos'
  | 'failed'

export class RadioError extends Error {
  constructor(public outcome: RadioOutcome, message: string) {
    super(message)
  }
}

/** Old radios run old SSH: keep the old algorithms on offer after the modern ones. */
const ALGORITHMS = {
  kex: [
    'curve25519-sha256', 'curve25519-sha256@libssh.org', 'ecdh-sha2-nistp256',
    'diffie-hellman-group14-sha256', 'diffie-hellman-group14-sha1', 'diffie-hellman-group1-sha1',
  ],
  serverHostKey: ['ssh-ed25519', 'ecdsa-sha2-nistp256', 'rsa-sha2-256', 'ssh-rsa', 'ssh-dss'],
  cipher: ['aes128-ctr', 'aes192-ctr', 'aes256-ctr', 'aes128-gcm@openssh.com', 'aes128-cbc', '3des-cbc'],
  hmac: ['hmac-sha2-256', 'hmac-sha1'],
} as const

function run(login: RadioLogin, script: string, timeoutMs = 25_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const conn = new Client()
    let out = ''
    let settled = false
    const finish = (err: RadioError | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      conn.end()
      if (err) reject(err)
      else resolve(out)
    }
    const timer = setTimeout(
      () => finish(new RadioError('unreachable', 'The radio did not finish answering in time.')),
      timeoutMs
    )
    conn
      .on('ready', () => {
        conn.exec(script, (err, stream) => {
          if (err) return finish(new RadioError('failed', 'The radio would not run commands: ' + err.message))
          stream
            .on('data', (d: Buffer) => { out += d.toString('utf8') })
            .on('close', () => finish(null))
          stream.stderr.on('data', () => {})
        })
      })
      .on('error', (err: Error & { level?: string; code?: string }) => {
        if (err.level === 'client-authentication') {
          finish(new RadioError('wrong_login', 'The radio refused the login.'))
        } else if (err.level === 'client-timeout' || /ETIMEDOUT|ECONNREFUSED|EHOSTUNREACH|ECONNRESET/.test(err.code ?? err.message)) {
          finish(new RadioError('unreachable', 'Could not reach the radio (' + (err.code ?? err.message) + ').'))
        } else {
          finish(new RadioError('failed', err.message))
        }
      })
      .connect({
        host: login.host,
        port: login.port,
        username: login.user,
        password: login.password,
        readyTimeout: 15_000,
        tryKeyboard: true,
        algorithms: ALGORITHMS as unknown as Record<string, string[]>,
      })
    conn.on('keyboard-interactive', (_n, _i, _l, prompts, reply) => reply(prompts.map(() => login.password)))
  })
}

export type RadioLook = { firmware: string | null; snmp: Record<string, string>; airos: boolean; model?: string | null }

/** Logs in and looks. Changes nothing. */
export async function checkRadio(login: RadioLogin): Promise<RadioLook> {
  const out = await run(
    login,
    'echo ISPMAN_B; grep "^board.name=" /etc/board.info 2>/dev/null; ' +
      'echo ISPMAN_V; cat /etc/version 2>/dev/null; echo; echo ISPMAN_S; grep "^snmp\\." /tmp/system.cfg 2>/dev/null; ' +
      'which cfgmtd >/dev/null 2>&1 && echo ISPMAN_CFGMTD; echo ISPMAN_END'
  )
  const v = /ISPMAN_V\s*([^\n]*)/.exec(out)?.[1]?.trim()
  const version = v && !v.startsWith('ISPMAN_') ? v : null
  const snmp: Record<string, string> = {}
  const block = out.split('ISPMAN_S')[1]?.split('ISPMAN_END')[0] ?? ''
  for (const line of block.split('\n')) {
    const m = /^snmp\.([a-z_.]+)=(.*)$/.exec(line.trim())
    if (m) snmp[m[1]] = m[2]
  }
  // The radio's own model name, e.g. "LiteBeam 5AC Gen2", from /etc/board.info.
  const b = /board\.name=([^\n]+)/.exec(out.split('ISPMAN_V')[0] ?? '')?.[1]?.trim()
  return { firmware: version, snmp, airos: 'status' in snmp && out.includes('ISPMAN_CFGMTD'), model: b || null }
}

/** Letters, digits and a few marks: nothing a shell or system.cfg reads specially. */
export function cleanCfgValue(raw: string, max = 60): string {
  return raw.replace(/[^A-Za-z0-9 .,_@#()/:+-]/g, '').replace(/\s+/g, ' ').trim().slice(0, max)
}

export function cleanCommunity(raw: string): string | null {
  const v = raw.trim()
  return /^[A-Za-z0-9_.-]{4,32}$/.test(v) ? v : null
}

export type EnableResult = { applied: boolean; firmware: string | null; model?: string | null }

export async function enableSnmp(
  login: RadioLogin,
  values: { community: string; contact: string; location: string }
): Promise<EnableResult> {
  const community = cleanCommunity(values.community)
  if (!community) throw new RadioError('failed', 'The community name has characters a radio cannot take.')
  const contact = cleanCfgValue(values.contact)
  const location = cleanCfgValue(values.location)

  const look = await checkRadio(login)
  if (!look.airos) {
    throw new RadioError('not_airos', 'This does not look like an airOS radio, so nothing was changed.')
  }

  // Values hold no single quotes (cleaned above), so single-quoting is safe.
  const lines = [
    'snmp.status=enabled',
    'snmp.community=' + community,
    'snmp.contact=' + contact,
    'snmp.location=' + location,
  ].map((l) => "'" + l + "'").join(' ')
  const script = [
    'C=/tmp/system.cfg',
    'cp $C /tmp/system.cfg.ispman-bak || { echo ISPMAN_FAIL; exit 0; }',
    "grep -v -e '^snmp.status=' -e '^snmp.community=' -e '^snmp.contact=' -e '^snmp.location=' $C > /tmp/ispman.cfg",
    'printf "%s\\n" ' + lines + ' >> /tmp/ispman.cfg',
    'cat /tmp/ispman.cfg > $C && rm -f /tmp/ispman.cfg',
    'if cfgmtd -w -p /etc/ >/dev/null 2>&1; then echo ISPMAN_SAVED; else cp /tmp/system.cfg.ispman-bak $C; echo ISPMAN_FAIL; exit 0; fi',
    'if [ -x /usr/etc/rc.d/rc.softrestart ]; then ( trap "" HUP; sleep 2; /usr/etc/rc.d/rc.softrestart save ) </dev/null >/dev/null 2>&1 & echo ISPMAN_APPLYING; else echo ISPMAN_RESTART_NEEDED; fi',
  ].join('\n')

  const out = await run(login, script)
  if (!out.includes('ISPMAN_SAVED')) {
    throw new RadioError('failed', 'The radio would not save the settings. Nothing was changed.')
  }
  return { applied: out.includes('ISPMAN_APPLYING'), firmware: look.firmware, model: look.model ?? null }
}

/* ----------------------------------------------------------------------------
 * A survey: what the radio is, and who is connected to it. Changes nothing.
 * ------------------------------------------------------------------------- */

export type SurveyStation = {
  mac: string
  ip: string | null
  /** The connected radio's own name (its hostname). */
  name: string | null
  /** The connected radio's model, as it told the access point. */
  model: string | null
  signal: number | null
  noise: number | null
  ccq: number | null
  distance: number | null
  txRate: number | null
  rxRate: number | null
  connectedSeconds: number | null
  /** The rest is what the connected radio reports about itself through the
   *  access point. Older firmware sends less, so each may be missing. */
  firmware?: string | null
  /** The access point's signal as the connected radio hears it. */
  remoteSignal?: number | null
  /** Per-antenna signal at the access point, dBm. */
  chains?: number[] | null
  txPower?: number | null
  /** How long the connected radio has been running, seconds. */
  radioUptime?: number | null
  /** 'router' or 'bridge'. */
  netRole?: string | null
  /** Its cable port: "100 Mbps full", or 'unplugged'. */
  lan?: string | null
  cpu?: number | null
}

export type Survey = {
  model: string | null
  name: string | null
  /** 'ap' for an access point, 'station' for a customer radio or a link's far end. */
  mode: 'ap' | 'station' | null
  /** Point to point (a link) rather than point to multipoint. */
  ptp: boolean
  firmware: string | null
  stations: SurveyStation[]
}

const n = (v: unknown): number | null => {
  const x = typeof v === 'string' ? Number(v) : v
  return typeof x === 'number' && Number.isFinite(x) ? x : null
}
const s = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 80) : null)
const macOf = (v: unknown): string | null => {
  const t = typeof v === 'string' ? v.trim().toUpperCase() : ''
  return /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(t) ? t : null
}

/** Rates as airOS gives them: Mbps on airOS 8, sometimes kbps on older ones. To bps. */
const rate = (v: unknown): number | null => {
  const x = n(v)
  if (x === null) return null
  return x > 10_000 ? x * 1000 : x * 1_000_000
}

/** The station list airOS prints (wstalist) or serves (/sta.cgi), into one shape. */
/** The connected radio's cable port, from its ethlist: "100 Mbps full", or 'unplugged'. */
function lanOf(raw: unknown): string | null {
  if (!Array.isArray(raw)) return null
  const ports = (raw as Record<string, unknown>[]).filter((e) => e && typeof e === 'object' && e.enabled !== false)
  const up = ports.find((e) => e.plugged === true || Number(e.plugged) === 1)
  if (!up) return ports.length ? 'unplugged' : null
  const speed = Number(up.speed)
  const duplex = up.duplex === true || Number(up.duplex) === 1 ? 'full' : up.duplex === false || Number(up.duplex) === 0 ? 'half' : ''
  return Number.isFinite(speed) && speed > 0 ? (speed + ' Mbps ' + duplex).trim() : 'plugged in'
}

export function parseStations(raw: unknown): SurveyStation[] {
  if (!Array.isArray(raw)) return []
  const out: SurveyStation[] = []
  for (const r of raw as Record<string, unknown>[]) {
    if (!r || typeof r !== 'object') continue
    const mac = macOf(r.mac)
    if (!mac) continue
    const remote = (r.remote && typeof r.remote === 'object' ? r.remote : {}) as Record<string, unknown>
    const airmax = (r.airmax && typeof r.airmax === 'object' ? r.airmax : {}) as Record<string, unknown>
    const ip = s(r.lastip)
    out.push({
      mac,
      ip: ip && ip !== '0.0.0.0' ? ip : null,
      name: s(remote.hostname) ?? s(r.name),
      model: s(remote.platform) ?? s(remote.devmodel) ?? s(r.platform) ?? null,
      signal: n(r.signal),
      noise: n(r.noisefloor) ?? n(remote.noisefloor),
      ccq: n(r.ccq) ?? n(airmax.quality),
      distance: n(r.distance),
      txRate: rate(r.tx_rate ?? r.tx),
      rxRate: rate(r.rx_rate ?? r.rx),
      connectedSeconds: n(r.uptime),
      firmware: s(remote.version),
      remoteSignal: n(remote.signal),
      chains: Array.isArray(r.chainrssi) ? (r.chainrssi as unknown[]).map(Number).filter((x) => Number.isFinite(x) && x !== 0).map((x) => (x > 0 ? x - 96 : x)) : null,
      txPower: n(remote.tx_power),
      radioUptime: n(remote.uptime),
      netRole: s(remote.netrole),
      lan: lanOf(remote.ethlist),
      cpu: n(remote.cpuload),
    })
  }
  return out.sort((a, b) => (b.signal ?? -999) - (a.signal ?? -999))
}

/** "ap-ptmp", "sta-ptp", "master", "managed"... to what the radio is. */
export function modeOf(raw: string | null): { mode: 'ap' | 'station' | null; ptp: boolean } {
  const t = (raw ?? '').toLowerCase()
  const ptp = /ptp(?!mp)/.test(t)
  if (/^ap|master|repeater/.test(t)) return { mode: 'ap', ptp }
  if (/^sta|managed|station/.test(t)) return { mode: 'station', ptp }
  return { mode: null, ptp }
}

/** Logs in and reads what the radio is and who is connected. Changes nothing. */
export async function surveyRadio(login: RadioLogin): Promise<Survey> {
  const out = await run(
    login,
    'echo ISPMAN_B; grep "^board.name=" /etc/board.info 2>/dev/null; ' +
      'echo ISPMAN_V; cat /etc/version 2>/dev/null; echo; ' +
      'echo ISPMAN_C; grep -E "^(radio\\.1\\.mode|wireless\\.1\\.mode|resolv\\.host\\.1\\.name)=" /tmp/system.cfg 2>/dev/null; ' +
      'echo ISPMAN_M; mca-status 2>/dev/null | grep -E "^(deviceName|wlanOpmode)"; ' +
      'echo ISPMAN_W; wstalist 2>/dev/null; echo; echo ISPMAN_END',
    40_000
  )
  const part = (a: string, b: string) => out.split(a)[1]?.split(b)[0] ?? ''
  const board = /board\.name=([^\n]+)/.exec(part('ISPMAN_B', 'ISPMAN_V'))?.[1]?.trim() || null
  const fw = part('ISPMAN_V', 'ISPMAN_C').trim().split('\n')[0]?.trim() || null
  const cfg = part('ISPMAN_C', 'ISPMAN_M')
  const mca = part('ISPMAN_M', 'ISPMAN_W')
  const opmode = /wlanOpmode=([^\s,]+)/.exec(mca)?.[1] ?? /radio\.1\.mode=(\S+)/.exec(cfg)?.[1] ?? /wireless\.1\.mode=(\S+)/.exec(cfg)?.[1] ?? null
  const platform = /platform=([^,\n]+)/.exec(mca)?.[1]?.trim() || null
  const name = /deviceName=([^,\n]+)/.exec(mca)?.[1]?.trim() || /resolv\.host\.1\.name=(\S+)/.exec(cfg)?.[1] || null
  let stations: SurveyStation[] = []
  const w = part('ISPMAN_W', 'ISPMAN_END').trim()
  if (w.startsWith('[')) {
    try {
      stations = parseStations(JSON.parse(w))
    } catch {
      stations = []
    }
  }
  if (!board && !platform && !opmode && !w) {
    throw new RadioError('not_airos', 'Logged in, but this is not an airOS radio.')
  }
  const m = modeOf(opmode)
  return { model: board || platform, name, mode: m.mode, ptp: m.ptp, firmware: fw && !fw.startsWith('ISPMAN') ? fw : null, stations }
}
