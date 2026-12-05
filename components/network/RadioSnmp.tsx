'use client'

import { Fragment, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'

import {
  addExtraLoginAction, cancelRadioJobs, checkRadioAction, fixRadio, loadRadioPanel, removeExtraLoginAction, saveRadioLoginAction,
  turnOnSnmp,
  type RadioPanelData,
} from '@/app/actions/radios'
import { AccessPointPopup } from '@/components/network/AccessPointPopup'
import type { InventoryRow, SiteOption, SnmpSummary } from '@/components/network/DeviceManager'
import { Modal, portalTarget, settingsInput } from '@/components/settings/Modal'
import type { RadioStep } from '@/lib/network/radio-jobs'
import { DEFAULT_TIME_ZONE, formatInstant } from '@/lib/format'

/**
 * Radios & SNMP, from the Devices page.
 *
 *   1. The radios' login, entered once by the company, kept encrypted.
 *   2. Pick radios; check one (logs in and looks, changes nothing).
 *   3. Turn SNMP on: shown first, then done one radio at a time, now or tonight.
 *   4. What happened to each.
 */

const small = 'rounded-md bg-gray-800 px-2.5 py-1 text-[11px] font-medium text-gray-200 hover:bg-gray-700 disabled:opacity-50'
const primary = 'rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-60'
const secondary = 'rounded-lg bg-gray-800 px-4 py-2 text-sm font-semibold text-gray-100 hover:bg-gray-700 disabled:opacity-60'
const label = 'mb-1 block text-xs font-medium text-gray-400'

const STATUS: Record<string, { text: string; tone: string }> = {
  waiting: { text: 'Waiting', tone: 'text-gray-400' },
  running: { text: 'Running', tone: 'text-blue-300' },
  done: { text: 'Done', tone: 'text-emerald-300' },
  wrong_login: { text: 'Wrong login', tone: 'text-red-300' },
  unreachable: { text: 'Unreachable', tone: 'text-amber-300' },
  not_airos: { text: 'Not airOS, left alone', tone: 'text-gray-400' },
  failed: { text: 'Failed', tone: 'text-red-300' },
  cancelled: { text: 'Cancelled', tone: 'text-gray-500' },
}

function uptime(s: number | null): string | null {
  if (s == null) return null
  const d = Math.floor(s / 86400)
  const h = Math.floor((s % 86400) / 3600)
  return d ? d + 'd ' + h + 'h' : h + 'h ' + Math.floor((s % 3600) / 60) + 'm'
}

function rate(bps: number | null): string | null {
  if (bps == null) return null
  return bps >= 1e6 ? (bps / 1e6).toFixed(1) + ' Mbps' : Math.round(bps / 1e3) + ' kbps'
}

/** The one-line reading under a device's name in the list. */
export function SnmpLine({ snmp, deviceId, name }: { snmp: SnmpSummary; deviceId?: number | null; name?: string }) {
  const [open, setOpen] = useState(false)
  if (snmp.state === 'on' && deviceId) {
    return (
      <>
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="block text-left hover:underline"
          title="See the radios connected to it"
        >
          <SnmpText snmp={snmp} />
        </button>
        {open ? <AccessPointPopup deviceId={deviceId} name={name ?? 'Access point'} onClose={() => setOpen(false)} /> : null}
      </>
    )
  }
  if (snmp.state === 'failed' && deviceId) {
    return (
      <>
        <span className="flex flex-wrap items-center gap-2">
          <SnmpText snmp={snmp} />
          <button type="button" onClick={() => setOpen(true)} className={small}>Manage</button>
        </span>
        {open
          ? createPortal(
            <Modal title={'Manage ' + (name ?? 'radio')} onClose={() => setOpen(false)}>
              <ManageForm deviceId={deviceId} note={snmp.note} />
            </Modal>,
            portalTarget()
          )
          : null}
      </>
    )
  }
  return <SnmpText snmp={snmp} />
}

function SnmpText({ snmp }: { snmp: SnmpSummary }) {
  const r = snmp.reading
  const [now] = useState(() => Date.now())
  if (!r) {
    return (
      <span className={'block text-[11px] ' + (snmp.state === 'failed' ? 'text-red-300' : 'text-gray-500')}>
        SNMP: {snmp.note ?? (snmp.state === 'on' ? 'on, no reading yet' : 'not on')}
      </span>
    )
  }
  const stale = snmp.readAt ? now - new Date(snmp.readAt).getTime() > 20 * 60_000 : true
  const parts = [
    r.clients != null ? r.clients + ' connected' : null,
    r.signal != null ? 'signal ' + r.signal + ' dBm' : null,
    r.ccq != null && r.ccq <= 100 ? 'CCQ ' + r.ccq + '%' : null,
    uptime(r.uptimeSeconds) ? 'up ' + uptime(r.uptimeSeconds) : null,
    r.load1 != null ? 'load ' + r.load1 : null,
    r.inBps != null && r.outBps != null ? '↓' + rate(r.inBps) + ' ↑' + rate(r.outBps) : null,
  ].filter(Boolean)
  return (
    <span className={'block text-[11px] ' + (stale ? 'text-gray-600' : 'text-gray-400')} title={r.firmware ?? undefined}>
      {parts.join(', ')}
      {stale && snmp.readAt ? ' (last read ' + formatInstant(snmp.readAt, DEFAULT_TIME_ZONE, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) + ')' : ''}
    </span>
  )
}

function LoginForm({ data, onSaved }: { data: Extract<RadioPanelData, { ok: true }>; onSaved: () => void }) {
  const [user, setUser] = useState(data.login?.user ?? '')
  const [password, setPassword] = useState('')
  const [port, setPort] = useState(String(data.login?.port ?? 22))
  const [contact, setContact] = useState(data.login?.contact ?? '')
  const [community, setCommunity] = useState(data.login?.community ?? '')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)

  const save = async () => {
    setBusy(true)
    const res = await saveRadioLoginAction({ user, password, port: Number(port), contact, community })
    setBusy(false)
    if (res.ok) {
      setPassword('')
      onSaved()
    } else setNote(res.error)
  }

  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className={label} htmlFor="radio-user">Login name</label>
          <input id="radio-user" value={user} onChange={(e) => setUser(e.target.value)} className={settingsInput} autoComplete="off" />
        </div>
        <div>
          <label className={label} htmlFor="radio-pass">Password</label>
          <input
            id="radio-pass"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={data.login ? 'Leave empty to keep the saved one' : ''}
            className={settingsInput}
            autoComplete="new-password"
          />
        </div>
        <div>
          <label className={label} htmlFor="radio-port">SSH port</label>
          <input id="radio-port" inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value.replace(/[^0-9]/g, ''))} className={settingsInput} />
        </div>
        <div>
          <label className={label} htmlFor="radio-contact">Contact (shown in SNMP)</label>
          <input id="radio-contact" value={contact} onChange={(e) => setContact(e.target.value)} placeholder="Your company name" className={settingsInput} />
        </div>
        <div className="sm:col-span-2">
          <label className={label} htmlFor="radio-community">SNMP community</label>
          <input
            id="radio-community"
            value={community}
            onChange={(e) => setCommunity(e.target.value)}
            placeholder="Leave empty and ISPMan makes one up"
            className={settingsInput}
            autoComplete="off"
          />
          <p className="mt-1 text-[11px] text-gray-500">
            The word other programs need to read the radios. Better not “public”. The location is filled in from each radio’s site.
          </p>
        </div>
      </div>
      {note ? <p className="text-xs text-red-300">{note}</p> : null}
      <div className="flex justify-end">
        <button type="button" onClick={() => void save()} disabled={busy || !user} className={primary}>
          {busy ? 'Saving…' : 'Save login'}
        </button>
      </div>
    </div>
  )
}

/**
 * The login and SSH port for one radio that did not connect. Saved as one of
 * the other logins, remembered for this radio, and SNMP turned on straight
 * away.
 */
function ManageForm({ deviceId, note, onDone }: { deviceId: number; note: string | null; onDone?: (ok: boolean) => void }) {
  const [user, setUser] = useState('')
  const [password, setPassword] = useState('')
  const [port, setPort] = useState('22')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)

  const go = async () => {
    setBusy(true)
    setResult(null)
    try {
      const res = await fixRadio({ deviceId, user, password, port: Number(port) })
      const ok = res.ok && res.step?.outcome === 'done'
      setResult({ ok, text: res.ok ? res.message : res.error })
      if (ok) setPassword('')
      onDone?.(ok)
    } catch {
      setResult({ ok: false, text: 'Could not reach ISPMan. Reload the page and try again.' })
    }
    setBusy(false)
  }

  return (
    <div className="space-y-3">
      {note ? <p className="text-xs text-red-300">Last try: {note}</p> : null}
      <p className="text-xs text-gray-500">
        The login and SSH port that work on this radio. ISPMan keeps them encrypted, uses them for this radio from now on,
        and tries them on other radios that refuse the main login.
      </p>
      <div className="grid gap-3 sm:grid-cols-3">
        <div>
          <label className={label} htmlFor={'m-user-' + deviceId}>Login name</label>
          <input id={'m-user-' + deviceId} value={user} onChange={(e) => setUser(e.target.value)} className={settingsInput} autoComplete="off" />
        </div>
        <div>
          <label className={label} htmlFor={'m-pass-' + deviceId}>Password</label>
          <input id={'m-pass-' + deviceId} type="password" value={password} onChange={(e) => setPassword(e.target.value)} className={settingsInput} autoComplete="new-password" />
        </div>
        <div>
          <label className={label} htmlFor={'m-port-' + deviceId}>SSH port</label>
          <input id={'m-port-' + deviceId} inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value.replace(/[^0-9]/g, ''))} className={settingsInput} />
        </div>
      </div>
      <p className="text-[11px] text-gray-500">
        Still refused with the right login? On the radio’s own page, Services, tick SSH Server and save.
      </p>
      {result ? (
        <p className={'rounded-lg px-3 py-2 text-xs ' + (result.ok ? 'bg-emerald-950/40 text-emerald-300' : 'bg-red-950/30 text-red-300')}>
          {result.text}
        </p>
      ) : null}
      <div className="flex justify-end">
        <button type="button" onClick={() => void go()} disabled={busy || !user || !password || !port} className={primary}>
          {busy ? 'Trying, about half a minute…' : 'Save and turn on SNMP'}
        </button>
      </div>
    </div>
  )
}

/** Logins for radios that do not take the main one. Tried in turn when the main is refused. */
function OtherLogins({ data, onChanged }: { data: Extract<RadioPanelData, { ok: true }>; onChanged: () => void }) {
  const [adding, setAdding] = useState(false)
  const [labelText, setLabelText] = useState('')
  const [user, setUser] = useState('')
  const [password, setPassword] = useState('')
  const [port, setPort] = useState('22')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)

  const add = async () => {
    setBusy(true)
    setNote(null)
    const res = await addExtraLoginAction({ label: labelText, user, password, port: Number(port) })
    setBusy(false)
    if (!res.ok) return setNote(res.error)
    setAdding(false)
    setLabelText('')
    setUser('')
    setPassword('')
    setPort('22')
    onChanged()
  }
  const remove = async (id: number) => {
    const res = await removeExtraLoginAction(id)
    if (!res.ok) setNote(res.error)
    onChanged()
  }

  return (
    <section className="rounded-lg border border-gray-800 p-4">
      <div className="mb-1 flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-white">Other logins (optional)</h3>
        {!adding ? (
          <button type="button" onClick={() => setAdding(true)} className={small}>Add a login</button>
        ) : null}
      </div>
      <p className="mb-2 text-xs text-gray-500">
        For radios with a different password or SSH port. When a radio refuses the main login, these are tried in turn,
        and the one that works is remembered for that radio.
      </p>
      {data.extras.length ? (
        <ul className="mb-2 divide-y divide-gray-800 rounded-lg border border-gray-800 text-xs">
          {data.extras.map((x) => (
            <li key={x.id} className="flex items-center justify-between gap-2 px-3 py-2 text-gray-300">
              <span>
                <span className="font-medium text-gray-100">{x.label}</span>: {x.user}, SSH port {x.port}
              </span>
              <button type="button" onClick={() => void remove(x.id)} className={small}>Remove</button>
            </li>
          ))}
        </ul>
      ) : null}
      {adding ? (
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className={label} htmlFor="x-label">Name for it</label>
              <input id="x-label" value={labelText} onChange={(e) => setLabelText(e.target.value)} placeholder="Site 1 radios" className={settingsInput} />
            </div>
            <div>
              <label className={label} htmlFor="x-user">Login name</label>
              <input id="x-user" value={user} onChange={(e) => setUser(e.target.value)} className={settingsInput} autoComplete="off" />
            </div>
            <div>
              <label className={label} htmlFor="x-pass">Password</label>
              <input id="x-pass" type="password" value={password} onChange={(e) => setPassword(e.target.value)} className={settingsInput} autoComplete="new-password" />
            </div>
            <div>
              <label className={label} htmlFor="x-port">SSH port</label>
              <input id="x-port" inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value.replace(/[^0-9]/g, ''))} className={settingsInput} />
            </div>
          </div>
          {note ? <p className="text-xs text-red-300">{note}</p> : null}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setAdding(false)} className={secondary}>Cancel</button>
            <button type="button" onClick={() => void add()} disabled={busy || !user || !password} className={primary}>
              {busy ? 'Saving…' : 'Save login'}
            </button>
          </div>
        </div>
      ) : note ? (
        <p className="text-xs text-red-300">{note}</p>
      ) : null}
    </section>
  )
}

export function RadioSnmpPanel({
  rows, sites, onClose,
}: {
  rows: InventoryRow[]
  sites: SiteOption[]
  onClose: () => void
}) {
  const [data, setData] = useState<RadioPanelData | null>(null)
  const [editing, setEditing] = useState(false)
  const [customers, setCustomers] = useState(false)
  const [picked, setPicked] = useState<Set<number>>(new Set())
  const [checks, setChecks] = useState<Map<number, RadioStep | 'busy'>>(new Map())
  const [confirm, setConfirm] = useState<'now' | 'tonight' | null>(null)
  const [managing, setManaging] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)

  const load = async () => {
    try {
      setData(await loadRadioPanel())
    } catch {
      setData({ ok: false, error: 'Could not reach ISPMan. Reload the page and try again.' })
    }
  }
  useEffect(() => {
    loadRadioPanel()
      .then(setData)
      .catch(() => setData({ ok: false, error: 'Could not reach ISPMan. Reload the page and try again.' }))
  }, [])

  const siteName = useMemo(() => new Map(sites.map((s) => [s.id, s.name])), [sites])
  const radios = rows.filter(
    (r) =>
      r.deviceId &&
      r.ip &&
      /ubiquiti|ubnt/i.test(r.brand ?? '') &&
      (customers ? true : r.kind !== 'cpe' && r.kind !== 'onu')
  )

  const toggle = (id: number) => {
    const next = new Set(picked)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setPicked(next)
  }

  const check = async (id: number) => {
    setChecks(new Map(checks).set(id, 'busy'))
    let res: RadioStep
    try {
      res = await checkRadioAction(id)
    } catch {
      res = { outcome: 'failed', message: 'Could not reach ISPMan.' }
    }
    setChecks((m) => new Map(m).set(id, res))
  }

  const run = async () => {
    if (!confirm) return
    setBusy(true)
    setMessage(null)
    try {
      const res = await turnOnSnmp({ deviceIds: [...picked], when: confirm })
      setMessage(res.ok ? { ok: res.step ? res.step.outcome === 'done' : true, text: res.message } : { ok: false, text: res.error })
      if (res.ok) setPicked(new Set())
    } catch {
      setMessage({ ok: false, text: 'Could not reach ISPMan. Reload the page and try again.' })
    }
    setBusy(false)
    setConfirm(null)
    void load()
  }

  const pickedRows = radios.filter((r) => picked.has(r.deviceId as number))
  const waiting = data?.ok ? data.jobs.filter((j) => j.status === 'waiting').length : 0

  return (
    <Modal title="Radios & SNMP" onClose={onClose} wide>
      {!data ? <p className="text-sm text-gray-400">Loading…</p> : null}
      {data && !data.ok ? <p className="text-sm text-red-300">{data.error}</p> : null}

      {data?.ok ? (
        <div className="space-y-5">
          {/* 1. The login */}
          <section className="rounded-lg border border-gray-800 p-4">
            <h3 className="mb-1 text-sm font-semibold text-white">The radios’ login</h3>
            {!data.storage ? (
              <p className="text-xs text-amber-300">Saving logins needs ROUTER_SECRET_KEY on the server.</p>
            ) : data.login && !editing ? (
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-gray-300">
                <span>
                  {data.login.user}, SSH port {data.login.port}, community <span className="font-mono">{data.login.community}</span>
                  {data.login.contact ? ', contact ' + data.login.contact : ''}. Password saved, encrypted.
                </span>
                <button type="button" onClick={() => setEditing(true)} className={small}>Change</button>
              </div>
            ) : (
              <>
                <p className="mb-3 text-xs text-gray-500">
                  The admin login your radios share. Entered once here, kept encrypted, and used by ISPMan to log in to each radio
                  through your router. Nobody types it per radio.
                </p>
                <LoginForm
                  data={data}
                  onSaved={() => {
                    setEditing(false)
                    void load()
                  }}
                />
              </>
            )}
          </section>

          {data.login && data.storage ? <OtherLogins data={data} onChanged={() => void load()} /> : null}

          {/* 2. The radios */}
          {data.login ? (
            <section className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-white">Ubiquiti radios ({radios.length})</h3>
                <div className="flex items-center gap-3 text-xs text-gray-400">
                  <label className="flex items-center gap-1.5">
                    <input type="checkbox" checked={customers} onChange={(e) => setCustomers(e.target.checked)} />
                    Include customer radios
                  </label>
                  <button
                    type="button"
                    className={small}
                    onClick={() =>
                      setPicked(picked.size === radios.length ? new Set() : new Set(radios.map((r) => r.deviceId as number)))
                    }
                  >
                    {picked.size === radios.length && radios.length ? 'Pick none' : 'Pick all'}
                  </button>
                </div>
              </div>
              {radios.length === 0 ? (
                <p className="text-xs text-gray-500">No Ubiquiti radios with an IP address on your device list yet.</p>
              ) : (
                <div className="max-h-72 overflow-y-auto rounded-lg border border-gray-800">
                  <table className="w-full text-xs">
                    <tbody>
                      {radios.map((r) => {
                        const id = r.deviceId as number
                        const c = checks.get(id)
                        const needsHelp = r.snmp?.state !== 'on' && (r.snmp?.state === 'failed' || (c && c !== 'busy' && c.outcome !== 'checked'))
                        return (
                          <Fragment key={id}>
                          <tr className="border-t border-gray-800 first:border-t-0 align-top">
                            <td className="px-3 py-2">
                              <input type="checkbox" aria-label={'Pick ' + r.name} checked={picked.has(id)} onChange={() => toggle(id)} />
                            </td>
                            <td className="px-1 py-2 text-gray-200">
                              <span className="block font-medium">{r.name}</span>
                              <span className="block text-[11px] text-gray-500">
                                {r.ip}
                                {r.siteId ? ' · ' + (siteName.get(r.siteId) ?? '') : ''}
                              </span>
                              {c && c !== 'busy' ? (
                                <span className={'block text-[11px] ' + (c.outcome === 'checked' ? 'text-emerald-300' : 'text-red-300')}>
                                  {c.message}
                                </span>
                              ) : null}
                            </td>
                            <td className="px-3 py-2 text-[11px]">
                              {r.snmp?.state === 'on' ? (
                                <span className="text-emerald-300">SNMP on</span>
                              ) : r.snmp?.state === 'failed' ? (
                                <span className="text-red-300" title={r.snmp.note ?? undefined}>Last try failed</span>
                              ) : (
                                <span className="text-gray-500">Not yet</span>
                              )}
                            </td>
                            <td className="px-3 py-2 text-right">
                              <span className="flex justify-end gap-1.5">
                                {needsHelp ? (
                                  <button type="button" onClick={() => setManaging(managing === id ? null : id)} className={small}>
                                    {managing === id ? 'Close' : 'Manage'}
                                  </button>
                                ) : null}
                                <button type="button" onClick={() => void check(id)} disabled={c === 'busy'} className={small}>
                                  {c === 'busy' ? 'Checking…' : 'Check login'}
                                </button>
                              </span>
                            </td>
                          </tr>
                          {managing === id ? (
                            <tr>
                              <td colSpan={4} className="bg-gray-950/60 px-3 py-3">
                                <ManageForm deviceId={id} note={r.snmp?.note ?? (c && c !== 'busy' ? c.message : null)} />
                              </td>
                            </tr>
                          ) : null}
                          </Fragment>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              <p className="text-[11px] text-gray-500">
                Check login signs in and looks: firmware and whether SNMP is on. It changes nothing.
              </p>

              {/* 3. Turn it on */}
              {confirm ? (
                <div className="space-y-2 rounded-lg border border-blue-900/60 bg-blue-950/20 p-3 text-xs text-gray-300">
                  <p className="font-semibold text-white">
                    Turn on SNMP on {pickedRows.length} radio{pickedRows.length === 1 ? '' : 's'}{' '}
                    {confirm === 'now' ? (pickedRows.length === 1 ? 'now' : 'starting now') : 'tonight at 11 pm'}?
                  </p>
                  <p>
                    Each radio gets community <span className="font-mono">{data.login.community}</span>
                    {data.login.contact ? ', contact ' + data.login.contact : ''} and its site as the location. Nothing else is
                    changed. Each radio reloads its settings, so its wireless can drop for a few seconds. They are done one at a
                    time.
                  </p>
                  <p className="text-gray-400">{pickedRows.map((r) => r.name).join(', ')}</p>
                  <div className="flex justify-end gap-2">
                    <button type="button" onClick={() => setConfirm(null)} className={secondary}>Back</button>
                    <button type="button" onClick={() => void run()} disabled={busy} className={primary}>
                      {busy ? (pickedRows.length === 1 && confirm === 'now' ? 'Working, about half a minute…' : 'Queuing…') : 'Turn on SNMP'}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap justify-end gap-2">
                  <button type="button" disabled={picked.size === 0} onClick={() => setConfirm('tonight')} className={secondary}>
                    Tonight at 11 pm
                  </button>
                  <button type="button" disabled={picked.size === 0} onClick={() => setConfirm('now')} className={primary}>
                    Turn on SNMP now{picked.size ? ' (' + picked.size + ')' : ''}
                  </button>
                </div>
              )}
              {message ? (
                <p className={'rounded-lg px-3 py-2 text-xs ' + (message.ok ? 'bg-emerald-950/40 text-emerald-300' : 'bg-red-950/30 text-red-300')}>
                  {message.text}
                </p>
              ) : null}
            </section>
          ) : null}

          {/* 4. What happened */}
          {data.jobs.length ? (
            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-white">What happened</h3>
                <span className="flex gap-1.5">
                  {waiting ? (
                    <button type="button" className={small} onClick={() => void cancelRadioJobs().then(load)}>
                      Cancel {waiting} waiting
                    </button>
                  ) : null}
                  <button type="button" className={small} onClick={() => void load()}>Refresh</button>
                </span>
              </div>
              <ul className="max-h-56 divide-y divide-gray-800 overflow-y-auto rounded-lg border border-gray-800 text-xs">
                {data.jobs.map((j) => {
                  const s = STATUS[j.status] ?? { text: j.status, tone: 'text-gray-400' }
                  return (
                    <li key={j.id} className="flex flex-wrap items-baseline justify-between gap-2 px-3 py-2">
                      <span className="text-gray-200">{j.deviceName}</span>
                      <span className={s.tone}>
                        {s.text}
                        {j.status === 'waiting' ? ', from ' + formatInstant(j.runAfter, DEFAULT_TIME_ZONE, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''}
                        {j.result && j.status !== 'waiting' ? ': ' + j.result : ''}
                      </span>
                    </li>
                  )
                })}
              </ul>
            </section>
          ) : null}
        </div>
      ) : null}
    </Modal>
  )
}
