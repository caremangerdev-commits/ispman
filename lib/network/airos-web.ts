import 'server-only'

import https from 'node:https'

import {
  RadioError,
  cleanCfgValue,
  cleanCommunity,
  modeOf,
  parseStations,
  type EnableResult,
  type RadioLogin,
  type RadioLook,
  type Survey,
} from '@/lib/network/airos'

/**
 * Turning SNMP on through an airOS 8 radio's own web page, for radios with SSH
 * switched off. Same change as lib/network/airos.ts makes over SSH: the four
 * snmp.* lines of system.cfg, every other line kept as it was.
 *
 * THE STEPS ARE THE WEB PAGE'S OWN, read from airOS 8's web interface code:
 *
 *   POST /api/auth       username, password        -> session cookie + X-CSRF-ID
 *   GET  /getcfg.cgi                               -> system.cfg as text
 *   POST /writecfg.cgi   cfgData=<whole file>      -> saves it
 *   POST /apply.cgi      apply=yes                 -> applies, as the Apply button does
 *
 * The radio's page is HTTPS with its own certificate, so the certificate is not
 * checked: the connection only ever runs inside the company's tunnel, to a
 * port the router forwards to that one radio.
 *
 * NOT AN airOS RADIO, NOT TOUCHED. A file without an snmp.status line is left
 * exactly as it was.
 */

const agent = new https.Agent({ rejectUnauthorized: false, keepAlive: false })

type Res = { status: number; headers: Record<string, string | string[] | undefined>; body: string }

function request(
  login: RadioLogin,
  method: 'GET' | 'POST',
  path: string,
  form: Record<string, string> | null,
  session: { cookie: string; csrf: string | null } | null,
  timeoutMs = 20_000
): Promise<Res> {
  return new Promise((resolve, reject) => {
    const body = form ? new URLSearchParams(form).toString() : ''
    const headers: Record<string, string> = { Accept: '*/*' }
    if (form) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8'
      headers['Content-Length'] = String(Buffer.byteLength(body))
    }
    if (session?.cookie) headers.Cookie = session.cookie
    if (session?.csrf) headers['X-CSRF-ID'] = session.csrf
    const req = https.request(
      { host: login.host, port: login.port, method, path, headers, agent, timeout: timeoutMs },
      (res) => {
        let data = ''
        res.setEncoding('utf8')
        res.on('data', (c: string) => { data += c })
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: data }))
      }
    )
    req.on('timeout', () => req.destroy(new Error('ETIMEDOUT')))
    req.on('error', (err: Error & { code?: string }) => {
      reject(new RadioError('unreachable', 'Could not reach the radio’s web page (' + (err.code ?? err.message) + ').'))
    })
    if (body) req.write(body)
    req.end()
  })
}

async function signIn(login: RadioLogin): Promise<{ cookie: string; csrf: string | null }> {
  const res = await request(login, 'POST', '/api/auth', { username: login.user, password: login.password }, null)
  if (res.status === 401 || res.status === 403) throw new RadioError('wrong_login', 'The radio’s web page refused the login.')
  if (res.status !== 200) throw new RadioError('not_airos', 'The radio’s web page did not offer an airOS sign-in (HTTP ' + res.status + ').')
  const set = res.headers['set-cookie']
  const cookie = (Array.isArray(set) ? set : set ? [set] : []).map((c) => c.split(';')[0]).join('; ')
  const csrf = res.headers['x-csrf-id']
  return { cookie, csrf: typeof csrf === 'string' ? csrf : null }
}

async function readCfg(login: RadioLogin, session: { cookie: string; csrf: string | null }): Promise<string> {
  const res = await request(login, 'GET', '/getcfg.cgi', null, session)
  if (res.status !== 200) throw new RadioError('failed', 'The radio would not hand over its settings (HTTP ' + res.status + ').')
  return res.body
}

function snmpOf(cfg: string): Record<string, string> {
  const snmp: Record<string, string> = {}
  for (const line of cfg.split(/\r?\n/)) {
    const m = /^snmp\.([a-z_.]+)=(.*)$/.exec(line.trim())
    if (m) snmp[m[1]] = m[2]
  }
  return snmp
}

/** Signs in and looks. Changes nothing. */
export async function checkRadioWeb(login: RadioLogin): Promise<RadioLook> {
  const session = await signIn(login)
  const cfg = await readCfg(login, session)
  const snmp = snmpOf(cfg)
  return { firmware: null, snmp, airos: 'status' in snmp }
}

export async function enableSnmpWeb(
  login: RadioLogin,
  values: { community: string; contact: string; location: string }
): Promise<EnableResult> {
  const community = cleanCommunity(values.community)
  if (!community) throw new RadioError('failed', 'The community name has characters a radio cannot take.')
  const contact = cleanCfgValue(values.contact)
  const location = cleanCfgValue(values.location)

  const session = await signIn(login)
  const cfg = await readCfg(login, session)
  if (!('status' in snmpOf(cfg))) {
    throw new RadioError('not_airos', 'This does not look like an airOS radio, so nothing was changed.')
  }

  const kept = cfg
    .split(/\r?\n/)
    .filter((l) => !/^snmp\.(status|community|contact|location)=/.test(l) && !/^system\.cfg\.editor\./.test(l))
  while (kept.length && kept[kept.length - 1] === '') kept.pop()
  const next = [
    ...kept,
    'snmp.status=enabled',
    'snmp.community=' + community,
    'snmp.contact=' + contact,
    'snmp.location=' + location,
  ].join('\n') + '\r\nsystem.cfg.editor.webui=' + new Date().toISOString()

  const saved = await request(login, 'POST', '/writecfg.cgi', { cfgData: next }, session, 30_000)
  if (saved.status !== 200) {
    throw new RadioError('failed', 'The radio would not save the settings (HTTP ' + saved.status + '). Nothing was changed.')
  }
  // Read it back before applying, so a radio that took nothing is not restarted.
  const back = snmpOf(await readCfg(login, session))
  if (back.status !== 'enabled' || back.community !== community) {
    throw new RadioError('failed', 'The radio did not keep the new settings. Nothing was applied.')
  }
  const applied = await request(login, 'POST', '/apply.cgi', { apply: 'yes' }, session, 30_000).catch(() => null)
  return { applied: applied !== null && applied.status === 200, firmware: null }
}

/** The same survey as lib/network/airos.ts#surveyRadio, through the web page. Changes nothing. */
export async function surveyRadioWeb(login: RadioLogin): Promise<Survey> {
  const session = await signIn(login)
  const st = await request(login, 'GET', '/status.cgi', null, session)
  if (st.status !== 200) throw new RadioError('not_airos', 'The radio’s web page did not give its status (HTTP ' + st.status + ').')
  let status: Record<string, Record<string, unknown>> = {}
  try {
    status = JSON.parse(st.body)
  } catch {
    throw new RadioError('not_airos', 'The radio’s status page was not airOS.')
  }
  const host = status.host ?? {}
  const wireless = status.wireless ?? {}
  const m = modeOf(typeof wireless.mode === 'string' ? wireless.mode : null)
  let stations: Survey['stations'] = []
  if (m.mode === 'ap') {
    const sta = await request(login, 'GET', '/sta.cgi', null, session).catch(() => null)
    if (sta && sta.status === 200) {
      try {
        stations = parseStations(JSON.parse(sta.body))
      } catch {
        stations = []
      }
    }
  }
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 80) : null)
  return {
    model: str(host.devmodel),
    name: str(host.hostname),
    mode: m.mode,
    ptp: m.ptp,
    firmware: str(host.fwversion),
    stations,
  }
}
