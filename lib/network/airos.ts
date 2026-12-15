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
