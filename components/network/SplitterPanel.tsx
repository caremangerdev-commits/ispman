'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'

import { readPortDistances } from '@/app/actions/olts'
import { assignOnusAction, deleteSplitterAction, loadSplitters, saveSplitterAction } from '@/app/actions/splitters'
import { Modal, portalTarget, settingsInput } from '@/components/settings/Modal'
import type { Splitter, SplitterOnu, SplitterSuggestion, SplitterView } from '@/lib/data/splitters'
import { RATIOS, SPLITTER_LOSS_DB, type Ratio } from '@/lib/splitter-ratios'

/**
 * The Splitters tab of an OLT: each PON port drawn as port → splitters →
 * ONUs. Splitters are recorded here (the OLT cannot see them); ISPMan offers
 * groups that look like one splitter, flags an ONU much weaker than its
 * neighbours, and marks a splitter it has seen go down.
 */

const small = 'rounded-md bg-gray-800 px-2.5 py-1 text-[11px] font-medium text-gray-200 hover:bg-gray-700 disabled:opacity-50'
const primary = 'rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-60'
const secondary = 'rounded-lg bg-gray-800 px-4 py-2 text-sm font-semibold text-gray-100 hover:bg-gray-700 disabled:opacity-60'
const label = 'mb-1 block text-xs font-medium text-gray-400'

const portName = (p: string) => p.replace('gpon-olt_', '')
const onuName = (o: SplitterOnu) => o.customer?.name ?? o.serial

type Draft = {
  id: number | null
  name: string
  location: string
  ratio: number
  parentId: number | null
  parentOut: string
  notes: string
  /** ONUs to put on it once it is saved (from a suggestion). */
  then: string[]
}

function SplitterForm({
  oltId, port, splitters, draft, onDone, onCancel,
}: {
  oltId: number
  port: string
  splitters: Splitter[]
  draft: Draft
  onDone: (message: string) => void
  onCancel: () => void
}) {
  const [d, setD] = useState(draft)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const parents = splitters.filter((s) => s.port === port && s.id !== d.id)

  const save = async () => {
    setBusy(true)
    setError(null)
    const res = await saveSplitterAction(oltId, d.id, {
      port,
      parentId: d.parentId,
      parentOut: d.parentOut ? Number(d.parentOut) : null,
      name: d.name,
      location: d.location,
      ratio: d.ratio,
      notes: d.notes,
    })
    if (!res.ok) {
      setBusy(false)
      return setError(res.error)
    }
    if (d.then.length) await assignOnusAction(oltId, d.then, res.id, null)
    setBusy(false)
    onDone(d.id ? 'Splitter saved.' : 'Splitter added' + (d.then.length ? ' with ' + d.then.length + ' ONUs on it.' : '.'))
  }

  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className={label} htmlFor="sp-name">Name</label>
          <input id="sp-name" value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} placeholder="Malvern Rd box" className={settingsInput} />
        </div>
        <div>
          <label className={label} htmlFor="sp-ratio">Ratio</label>
          <select id="sp-ratio" value={d.ratio} onChange={(e) => setD({ ...d, ratio: Number(e.target.value) })} className={settingsInput}>
            {RATIOS.map((r) => (
              <option key={r} value={r}>1:{r} (about {SPLITTER_LOSS_DB[r]} dB loss)</option>
            ))}
          </select>
        </div>
        <div className="sm:col-span-2">
          <label className={label} htmlFor="sp-loc">Where it is (optional)</label>
          <input id="sp-loc" value={d.location} onChange={(e) => setD({ ...d, location: e.target.value })} placeholder="Pole by the church, top box" className={settingsInput} />
        </div>
        <div>
          <label className={label} htmlFor="sp-parent">Fed from</label>
          <select
            id="sp-parent"
            value={d.parentId ?? ''}
            onChange={(e) => setD({ ...d, parentId: e.target.value ? Number(e.target.value) : null, parentOut: '' })}
            className={settingsInput}
          >
            <option value="">PON port {portName(port)} directly</option>
            {parents.map((s) => (
              <option key={s.id} value={s.id}>{s.name} (1:{s.ratio})</option>
            ))}
          </select>
        </div>
        {d.parentId ? (
          <div>
            <label className={label} htmlFor="sp-out">On its output (optional)</label>
            <input id="sp-out" inputMode="numeric" value={d.parentOut} onChange={(e) => setD({ ...d, parentOut: e.target.value.replace(/[^0-9]/g, '') })} className={settingsInput} />
          </div>
        ) : null}
        <div className="sm:col-span-2">
          <label className={label} htmlFor="sp-notes">Notes (optional)</label>
          <input id="sp-notes" value={d.notes} onChange={(e) => setD({ ...d, notes: e.target.value })} className={settingsInput} />
        </div>
      </div>
      {d.then.length ? <p className="text-xs text-gray-400">{d.then.length} ONUs will be put on it.</p> : null}
      {error ? <p className="text-xs text-red-300">{error}</p> : null}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancel} className={secondary}>Cancel</button>
        <button type="button" onClick={() => void save()} disabled={busy || !d.name.trim()} className={primary}>
          {busy ? 'Saving…' : 'Save splitter'}
        </button>
      </div>
    </div>
  )
}

function OnuLine({ o, canEdit, onOff }: { o: SplitterOnu; canEdit: boolean; onOff?: () => void }) {
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-0.5 py-1 text-xs">
      <span className={'h-2 w-2 shrink-0 rounded-full ' + (o.online ? 'bg-green-400' : 'bg-red-500')} aria-label={o.online ? 'Online' : 'Offline'} />
      <span className="min-w-0 flex-1 truncate text-gray-200" title={o.serial}>
        {onuName(o)}
        {o.splitterOut ? <span className="text-gray-500"> · output {o.splitterOut}</span> : null}
      </span>
      <span className="tabular-nums text-gray-400">{o.rx !== null ? o.rx.toFixed(1) + ' dBm' : '—'}</span>
      <span className="w-16 text-right tabular-nums text-gray-500">{o.distanceM !== null ? o.distanceM + ' m' : ''}</span>
      {o.weakBy ? (
        <span className="basis-full pl-5 text-[11px] text-amber-300">
          {o.weakBy} dB weaker than the others on this splitter: check its drop cable and connectors.
        </span>
      ) : null}
      {canEdit && onOff ? (
        <button type="button" onClick={onOff} className="text-[11px] text-gray-500 hover:text-red-300" title="Take off this splitter">
          Take off
        </button>
      ) : null}
    </li>
  )
}

export function SplitterPanel({ oltId, ports }: { oltId: number; ports: string[] }) {
  const [view, setView] = useState<SplitterView | null>(null)
  const [canEdit, setCanEdit] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [port, setPort] = useState<string>('')
  const [draft, setDraft] = useState<Draft | null>(null)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [target, setTarget] = useState('')
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const apply = useCallback((r: Awaited<ReturnType<typeof loadSplitters>>) => {
    if (r.ok) {
      setView(r.view)
      setCanEdit(r.canEdit)
    } else setError(r.error)
  }, [])
  const reload = () => loadSplitters(oltId).then(apply).catch(() => setError('Could not reach ISPMan.'))
  useEffect(() => {
    loadSplitters(oltId).then(apply).catch(() => setError('Could not reach ISPMan.'))
  }, [oltId, apply])

  const allPorts = useMemo(() => {
    const set = new Set([...ports, ...(view?.onus.map((o) => o.port) ?? [])])
    return [...set].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  }, [ports, view])
  const current = port || allPorts.find((p) => view?.onus.some((o) => o.port === p)) || allPorts[0] || ''

  if (error) return <p className="text-sm text-red-300">{error}</p>
  if (!view) return <p className="text-sm text-gray-400">Loading splitters…</p>

  const splitters = view.splitters.filter((s) => s.port === current)
  const onus = view.onus.filter((o) => o.port === current)
  const free = onus.filter((o) => !o.splitterId).sort((a, b) => onuName(a).localeCompare(onuName(b)))
  const suggestions = view.suggestions.filter((s) => s.port === current)
  const bySerial = new Map(view.onus.map((o) => [o.serial, o]))

  const done = (text: string, ok = true) => {
    setNote({ ok, text })
    setDraft(null)
    setPicked(new Set())
    void reload()
  }

  const remove = async (s: Splitter) => {
    setBusy('del' + s.id)
    const res = await deleteSplitterAction(oltId, s.id, s.name)
    setBusy(null)
    done(res.ok ? res.message : res.error, res.ok)
  }
  const takeOff = async (o: SplitterOnu) => {
    const res = await assignOnusAction(oltId, [o.serial], null, null)
    done(res.ok ? res.message : res.error, res.ok)
  }
  const assign = async () => {
    if (!target) return
    setBusy('assign')
    const res = await assignOnusAction(oltId, [...picked], Number(target), null)
    setBusy(null)
    done(res.ok ? res.message : res.error, res.ok)
  }
  const distances = async () => {
    setBusy('dist')
    setNote({ ok: true, text: 'Reading each ONU’s distance from the OLT, one at a time. This can take a few minutes…' })
    try {
      const res = await readPortDistances(oltId, current)
      setNote(res.ok
        ? { ok: true, text: 'Read ' + res.read + ' distances.' + (res.left ? ' ' + res.left + ' left: press again to carry on.' : '') }
        : { ok: false, text: res.error })
    } catch {
      setNote({ ok: false, text: 'Could not reach ISPMan.' })
    }
    setBusy(null)
    void reload()
  }

  const node = (s: Splitter, depth: number): React.ReactNode => {
    const mine = onus.filter((o) => o.splitterId === s.id).sort((a, b) => (a.splitterOut ?? 99) - (b.splitterOut ?? 99) || onuName(a).localeCompare(onuName(b)))
    const kids = splitters.filter((c) => c.parentId === s.id)
    const used = mine.length + kids.length
    const down = view.down[s.id]
    return (
      <div key={s.id} className={'rounded-lg border p-3 ' + (down ? 'border-red-800 bg-red-950/20' : 'border-gray-800')} style={{ marginLeft: depth ? 16 : 0 }}>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-white">
              {s.name} <span className="font-normal text-gray-400">1:{s.ratio}</span>
              {s.parentOut ? <span className="font-normal text-gray-500"> · on output {s.parentOut}</span> : null}
            </p>
            <p className="text-[11px] text-gray-500">
              {s.location ? s.location + ' · ' : ''}
              {used} of {s.ratio} outputs used · about {SPLITTER_LOSS_DB[s.ratio as Ratio]} dB loss
              {s.notes ? ' · ' + s.notes : ''}
            </p>
            {down ? (
              <p className="mt-1 text-xs font-semibold text-red-300">
                Looks down since {new Date(down.since).toLocaleString()}: {down.count} ONUs dropped together.
              </p>
            ) : null}
          </div>
          {canEdit ? (
            <span className="flex gap-1.5">
              <button
                type="button"
                className={small}
                onClick={() => setDraft({ id: s.id, name: s.name, location: s.location ?? '', ratio: s.ratio, parentId: s.parentId, parentOut: s.parentOut ? String(s.parentOut) : '', notes: s.notes ?? '', then: [] })}
              >
                Edit
              </button>
              <button type="button" className={small} disabled={busy === 'del' + s.id} onClick={() => void remove(s)}>
                Remove
              </button>
            </span>
          ) : null}
        </div>
        {mine.length ? (
          <ul className="mt-2 divide-y divide-gray-800/60">
            {mine.map((o) => <OnuLine key={o.serial} o={o} canEdit={canEdit} onOff={() => void takeOff(o)} />)}
          </ul>
        ) : (
          <p className="mt-2 text-[11px] text-gray-500">No ONUs on it yet.</p>
        )}
        {kids.length ? <div className="mt-2 space-y-2">{kids.map((k) => node(k, depth + 1))}</div> : null}
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-1.5">
        {allPorts.map((p) => {
          const n = view.onus.filter((o) => o.port === p).length
          const s = view.splitters.filter((x) => x.port === p).length
          return (
            <button
              key={p}
              type="button"
              onClick={() => { setPort(p); setPicked(new Set()); setNote(null) }}
              className={'rounded-md px-2.5 py-1 text-xs ' + (p === current ? 'bg-blue-600 text-white' : 'bg-gray-800 text-gray-300 hover:bg-gray-700')}
            >
              {portName(p)} <span className="opacity-70">· {n} ONU{n === 1 ? '' : 's'}{s ? ', ' + s + ' splitter' + (s === 1 ? '' : 's') : ''}</span>
            </button>
          )
        })}
      </div>

      {current ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-gray-300">
              PON port <span className="font-semibold text-white">{portName(current)}</span>: {onus.length} ONUs,{' '}
              {onus.length - free.length} on a splitter.
            </p>
            <span className="flex gap-1.5">
              <button type="button" className={small} disabled={busy === 'dist'} onClick={() => void distances()}>
                {busy === 'dist' ? 'Reading distances…' : 'Read distances'}
              </button>
              {canEdit ? (
                <button
                  type="button"
                  className={small}
                  onClick={() => setDraft({ id: null, name: '', location: '', ratio: 8, parentId: null, parentOut: '', notes: '', then: [] })}
                >
                  Add splitter
                </button>
              ) : null}
            </span>
          </div>

          {note ? (
            <p className={'rounded-lg px-3 py-2 text-xs ' + (note.ok ? 'bg-emerald-950/40 text-emerald-300' : 'bg-red-950/30 text-red-300')}>{note.text}</p>
          ) : null}

          {splitters.filter((s) => s.parentId === null).length ? (
            <div className="space-y-2">{splitters.filter((s) => s.parentId === null).map((s) => node(s, 0))}</div>
          ) : (
            <p className="rounded-lg border border-dashed border-gray-800 px-3 py-4 text-sm text-gray-500">
              No splitters recorded on this port yet. Add one, or start from a suggestion below.
            </p>
          )}

          {suggestions.length && canEdit ? (
            <div className="space-y-2">
              <h4 className="text-xs font-semibold text-gray-300">Look like one splitter</h4>
              {suggestions.map((g: SplitterSuggestion, i) => (
                <div key={i} className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-blue-900/50 bg-blue-950/20 p-3">
                  <div className="min-w-0 flex-1 text-xs">
                    <p className="text-gray-200">{g.serials.map((s) => (bySerial.get(s) ? onuName(bySerial.get(s) as SplitterOnu) : s)).join(', ')}</p>
                    <p className="mt-0.5 text-gray-500">{g.reason}</p>
                  </div>
                  <button
                    type="button"
                    className={small}
                    onClick={() => setDraft({ id: null, name: '', location: '', ratio: g.serials.length <= 8 ? 8 : 16, parentId: null, parentOut: '', notes: '', then: g.serials })}
                  >
                    Make a splitter from these
                  </button>
                </div>
              ))}
            </div>
          ) : null}

          <div className="space-y-2">
            <h4 className="text-xs font-semibold text-gray-300">Not on a splitter ({free.length})</h4>
            {free.length ? (
              <>
                <ul className="divide-y divide-gray-800/60 rounded-lg border border-gray-800 px-3">
                  {free.map((o) => (
                    <li key={o.serial} className="flex items-center gap-2">
                      {canEdit ? (
                        <input
                          type="checkbox"
                          aria-label={'Pick ' + onuName(o)}
                          checked={picked.has(o.serial)}
                          onChange={() => {
                            const next = new Set(picked)
                            if (next.has(o.serial)) next.delete(o.serial)
                            else next.add(o.serial)
                            setPicked(next)
                          }}
                        />
                      ) : null}
                      <div className="min-w-0 flex-1"><ul><OnuLine o={o} canEdit={false} /></ul></div>
                    </li>
                  ))}
                </ul>
                {canEdit && splitters.length ? (
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <select aria-label="Splitter" value={target} onChange={(e) => setTarget(e.target.value)} className={settingsInput + ' w-auto'}>
                      <option value="">Pick a splitter</option>
                      {splitters.map((s) => <option key={s.id} value={s.id}>{s.name} (1:{s.ratio})</option>)}
                    </select>
                    <button type="button" className={primary} disabled={!picked.size || !target || busy === 'assign'} onClick={() => void assign()}>
                      Put {picked.size || ''} on splitter
                    </button>
                  </div>
                ) : null}
              </>
            ) : (
              <p className="text-xs text-gray-500">Every ONU on this port is on a splitter.</p>
            )}
          </div>
        </>
      ) : (
        <p className="text-sm text-gray-500">No PON ports read from this OLT yet. Press Refresh from OLT.</p>
      )}

      {draft
        ? createPortal(
          <Modal title={draft.id ? 'Edit splitter' : 'Add a splitter on port ' + portName(current)} onClose={() => setDraft(null)}>
            <SplitterForm oltId={oltId} port={current} splitters={view.splitters} draft={draft} onDone={(t) => done(t)} onCancel={() => setDraft(null)} />
          </Modal>,
          portalTarget()
        )
        : null}
    </div>
  )
}
