'use client'

import { useCallback, useEffect, useState, useTransition } from 'react'
import { createPortal } from 'react-dom'

import {
  backupOltNow, latestOltJob, listOltBackups, startCardSetup, startSettingsRepair,
  type OltBackupRow, type OltJobView,
} from '@/app/actions/olt-jobs'
import { Modal } from '@/components/settings/Modal'

const btn = 'rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white transition hover:bg-blue-500 disabled:opacity-60'
const quiet = 'rounded-lg bg-gray-800 px-3 py-2 text-xs font-semibold text-gray-200 transition hover:bg-gray-700 disabled:opacity-60'

const when = (iso: string) =>
  new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

const KIND: Record<string, string> = {
  'card-replace': 'Setting up the new card',
  'repair-settings': 'Putting back ONU settings',
}

/**
 * The latest long job on this OLT: progress while it runs, what it did when it
 * finishes. Polls while running; the work itself is on the server, so leaving
 * the page does not stop it.
 */
export function OltJobBanner({ oltId, nudge }: { oltId: number; nudge: number }) {
  const [job, setJob] = useState<OltJobView | null>(null)
  const [hidden, setHidden] = useState<number | null>(null)

  const load = useCallback(() => {
    latestOltJob(oltId)
      .then((j) => {
        // Finished jobs older than a day stay out of the way.
        const old = j && j.status !== 'running' && j.finishedAt && Date.now() - new Date(j.finishedAt).getTime() > 86_400_000
        setJob(old ? null : j)
      })
      .catch(() => undefined)
  }, [oltId])

  useEffect(() => {
    load()
  }, [load, nudge])
  useEffect(() => {
    if (job?.status !== 'running') return
    const t = setInterval(load, 3000)
    return () => clearInterval(t)
  }, [job?.status, load])

  if (!job || hidden === job.id) return null

  const pct = job.total ? Math.min(100, Math.round((job.done / job.total) * 100)) : null
  const r = job.result ?? {}
  const n = (k: string) => (typeof r[k] === 'number' ? (r[k] as number) : null)

  return (
    <section
      className={
        'rounded-xl border px-4 py-3 ' +
        (job.status === 'failed'
          ? 'border-red-900/60 bg-red-950/30'
          : job.status === 'done'
            ? 'border-green-900/60 bg-green-950/20'
            : 'border-blue-900/60 bg-blue-950/30')
      }
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-white">
            {KIND[job.kind] ?? 'Working on the OLT'}
            {job.status === 'done' ? ': finished' : job.status === 'failed' ? ': stopped' : ''}
          </p>
          {job.status === 'running' ? (
            <p className="text-xs text-gray-300">
              {job.step}
              {pct != null ? ' · ' + pct + '%' : ''} · You can leave this page; it carries on.
            </p>
          ) : null}
          {job.status === 'failed' ? <p className="text-xs text-red-200">{job.error}</p> : null}
          {job.status === 'done' && job.kind === 'card-replace' ? (
            <p className="text-xs text-gray-300">
              Slot {String(r.slot)} is now set up as {String(r.card)}
              {n('ports') ? ' (' + n('ports') + ' ports)' : ''}. {n('onus')} ONUs put back, {n('online')} online now
              {n('offline') ? ', ' + n('offline') + ' offline' : ''}
              {n('repaired') ? '. ' + n('repaired') + ' ONUs had missing settings put back' : ''}
              {n('skipped') ? '. ' + n('skipped') + ' extra settings were not accepted by their ONU' : ''}.
            </p>
          ) : null}
          {job.status === 'done' && job.kind === 'repair-settings' ? (
            <p className="text-xs text-gray-300">
              {n('repaired') ? n('repaired') + ' ONUs had their settings put back.' : 'Every ONU already had its settings. Nothing needed changing.'}
            </p>
          ) : null}
        </div>
        <div className="flex gap-2">
          {job.backupId ? (
            <a href={'/api/olt-backups/' + job.backupId} className={quiet}>
              Backup from before
            </a>
          ) : null}
          {job.status !== 'running' ? (
            <button type="button" className={quiet} onClick={() => setHidden(job.id)}>
              Close
            </button>
          ) : null}
        </div>
      </div>
      {job.status === 'running' ? (
        <div className="mt-2 h-1.5 w-full rounded-full bg-gray-800">
          <div className="h-1.5 rounded-full bg-blue-500 transition-all" style={{ width: (pct ?? 5) + '%' }} />
        </div>
      ) : null}
    </section>
  )
}

/** Shown on a card whose saved type does not match the card in the slot. */
export function CardSetupButton({
  oltId, slot, from, to, ports, onStarted,
}: {
  oltId: number
  slot: number
  from: string
  to: string
  ports: number | null
  onStarted: () => void
}) {
  const [open, setOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pending, start] = useTransition()
  return (
    <>
      <button type="button" className={btn} onClick={() => setOpen(true)}>
        Set up new card
      </button>
      {open
        ? createPortal(
            <Modal title={'Set up the new card in slot ' + slot} onClose={() => setOpen(false)}>
              <div className="space-y-3 text-sm text-gray-300">
                <p>
                  Slot {slot} is set up for a {from} card, but a {to} card{ports ? ' with ' + ports + ' ports' : ''} is in it.
                  Customers on this card stay offline until it is set up.
                </p>
                <p className="text-gray-400">ISPMan will:</p>
                <ol className="list-decimal space-y-1 pl-5 text-gray-400">
                  <li>Back up the OLT, so it can be checked or put back.</li>
                  <li>Swap the slot from {from} to {to}.</li>
                  <li>Put back every ONU on this card with its speed and VLAN, on the same port numbers.</li>
                  <li>Put back any ONU settings that are missing, using the settings this OLT&apos;s other ONUs use.</li>
                  <li>Save, and check how many ONUs are back online.</li>
                </ol>
                <p className="text-gray-400">
                  Other cards are not touched and the OLT does not restart. It takes about 10 to 40 minutes for a full card. You
                  can leave the page while it runs.
                </p>
                {error ? <p className="text-red-300">{error}</p> : null}
                <div className="flex gap-2 pt-1">
                  <button
                    type="button"
                    className={btn}
                    disabled={pending}
                    onClick={() =>
                      start(async () => {
                        const res = await startCardSetup(oltId, slot)
                        if (!res.ok) setError(res.error)
                        else {
                          setOpen(false)
                          onStarted()
                        }
                      })
                    }
                  >
                    {pending ? 'Starting…' : 'Set up the card'}
                  </button>
                  <button type="button" className={quiet} onClick={() => setOpen(false)}>
                    Cancel
                  </button>
                </div>
              </div>
            </Modal>,
            document.body
          )
        : null}
    </>
  )
}

/** Puts the OLT's common ONU settings on ONUs that have none, on one card or the whole OLT. */
export function RepairSettingsButton({ oltId, slot, label, onStarted }: { oltId: number; slot: number | null; label: string; onStarted: () => void }) {
  const [open, setOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pending, start] = useTransition()
  return (
    <>
      <button type="button" className={quiet} onClick={() => setOpen(true)}>
        {label}
      </button>
      {open
        ? createPortal(
            <Modal title="Put back missing ONU settings" onClose={() => setOpen(false)}>
              <div className="space-y-3 text-sm text-gray-300">
                <p>
                  Some ONUs can be registered but have no settings telling them which VLAN to use, so they show as working but
                  pass no traffic. This often happens after an ONU or card is moved.
                </p>
                <p className="text-gray-400">
                  ISPMan backs up the OLT, finds the ONUs {slot ? 'on slot ' + slot + ' ' : ''}with no settings, and gives them the
                  settings this OLT&apos;s other ONUs use. If the ONUs here do not share one set, it changes nothing.
                </p>
                {error ? <p className="text-red-300">{error}</p> : null}
                <div className="flex gap-2 pt-1">
                  <button
                    type="button"
                    className={btn}
                    disabled={pending}
                    onClick={() =>
                      start(async () => {
                        const res = await startSettingsRepair(oltId, slot, null)
                        if (!res.ok) setError(res.error)
                        else {
                          setOpen(false)
                          onStarted()
                        }
                      })
                    }
                  >
                    {pending ? 'Starting…' : 'Put back settings'}
                  </button>
                  <button type="button" className={quiet} onClick={() => setOpen(false)}>
                    Cancel
                  </button>
                </div>
              </div>
            </Modal>,
            document.body
          )
        : null}
    </>
  )
}

/** The Backups tab. */
export function OltBackups({ oltId, canManage }: { oltId: number; canManage: boolean }) {
  const [rows, setRows] = useState<OltBackupRow[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pending, start] = useTransition()

  const load = useCallback(() => {
    listOltBackups(oltId).then(setRows).catch(() => setRows([]))
  }, [oltId])
  useEffect(() => {
    load()
  }, [load])

  const label = (reason: string) => (reason === 'daily' ? 'Daily' : reason === 'manual' ? 'Backed up by hand' : 'Before ' + reason.replace(/^before /, ''))

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-gray-400">
          ISPMan backs up this OLT&apos;s settings once a day and before any large change, and keeps the last 30 days.
        </p>
        {canManage ? (
          <button
            type="button"
            className={btn}
            disabled={pending}
            onClick={() =>
              start(async () => {
                setError(null)
                const res = await backupOltNow(oltId)
                if (!res.ok) setError(res.error)
                load()
              })
            }
          >
            {pending ? 'Backing up…' : 'Back up now'}
          </button>
        ) : null}
      </div>
      {error ? <p className="text-xs text-red-300">{error}</p> : null}
      {rows == null ? <p className="text-sm text-gray-400">Loading…</p> : null}
      {rows && rows.length === 0 ? <p className="text-sm text-gray-400">No backups yet. The first daily one is taken within a day.</p> : null}
      {rows && rows.length ? (
        <ul className="divide-y divide-gray-800 rounded-lg border border-gray-800">
          {rows.map((b) => (
            <li key={b.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
              <span>
                <span className="text-gray-100">{when(b.takenAt)}</span>
                <span className="ml-2 text-xs text-gray-400">
                  {label(b.reason)}
                  {b.by ? ' · ' + b.by : ''} · {Math.round(b.bytes / 1024)} KB
                </span>
              </span>
              <a href={'/api/olt-backups/' + b.id} className={quiet}>
                Download
              </a>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}
