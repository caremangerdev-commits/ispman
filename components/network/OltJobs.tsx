'use client'

import { useCallback, useEffect, useState, useTransition } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeftRight, Cpu, Layers, Loader2, Repeat, Server, ShieldCheck, SlidersHorizontal, Wrench, type LucideIcon } from 'lucide-react'

import {
  backupOltNow, startCardPrepare, startCardSetup, startSettingsRepair,
  type OltBackupRow, type OltJobView,
} from '@/app/actions/olt-jobs'
import { cardTypeFor } from '@/lib/olt/zte-config'
import { Modal } from '@/components/settings/Modal'

const btn = 'rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white transition hover:bg-blue-500 disabled:opacity-60'
const quiet = 'rounded-lg bg-gray-800 px-3 py-2 text-xs font-semibold text-gray-200 transition hover:bg-gray-700 disabled:opacity-60'

/** Backups and jobs over plain GET, so they never wait behind a slow OLT read. */
async function fetchJobs(oltId: number, latest = false): Promise<{ backups: OltBackupRow[] | null; jobs: OltJobView[] }> {
  const res = await fetch('/api/olt-jobs/' + oltId + (latest ? '?only=latest' : ''), { cache: 'no-store' })
  if (!res.ok) throw new Error('HTTP ' + res.status)
  return res.json()
}

const when = (iso: string) =>
  new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

const KIND: Record<string, string> = {
  'card-replace': 'Setting up the replaced card',
  'card-prepare': 'Getting ready for a card replacement',
  'repair-settings': 'Putting back ONU settings',
}
const KIND_DONE: Record<string, string> = {
  'card-replace': 'Card set up',
  'card-prepare': 'Ready for the card replacement',
  'repair-settings': 'ONU settings checked',
}

/** The visible steps of each job, and which server step text belongs to each. */
const STEPS: Record<string, { label: string; match: RegExp }[]> = {
  'card-replace': [
    { label: 'Back up the OLT', match: /^(Starting|Checking the card|Backing up|Reading the settings)/ },
    { label: 'Set the new card type', match: /^(Removing the old card|Adding the new card)/ },
    { label: 'Put back customers, speeds and VLANs', match: /^Putting back \d+ ONUs and/ },
    { label: 'Fix any missing ONU settings', match: /^(Checking every ONU|Putting back settings for)/ },
    { label: 'Save and check who is back online', match: /^Checking ONUs are back/ },
  ],
  'card-prepare': [
    { label: 'Back up the OLT', match: /^(Starting|Checking the card|Backing up)/ },
    { label: 'Save every ONU’s settings on this card', match: /^Reading the settings/ },
    { label: 'Count who is online', match: /^Counting/ },
  ],
}

function elapsed(from: string, to?: string | null) {
  const s = Math.max(0, Math.round(((to ? new Date(to).getTime() : Date.now()) - new Date(from).getTime()) / 1000))
  const m = Math.floor(s / 60)
  return m ? m + ' min ' + (s % 60) + ' s' : s + ' s'
}

function Stat({ value, label, tone }: { value: number | string | null; label: string; tone?: 'good' | 'warn' }) {
  return (
    <div className="rounded-lg bg-gray-900/70 px-3 py-2">
      <p className={'text-xl font-semibold tabular-nums ' + (tone === 'good' ? 'text-green-400' : tone === 'warn' ? 'text-amber-300' : 'text-white')}>
        {value ?? '—'}
      </p>
      <p className="text-[11px] text-gray-400">{label}</p>
    </div>
  )
}

/**
 * The latest long job on this OLT: each step while it runs, what it did when it
 * finishes. Polls while running; the work itself is on the server, so leaving
 * the page does not stop it.
 */
export function OltJobBanner({ oltId, nudge }: { oltId: number; nudge: number }) {
  const [job, setJob] = useState<OltJobView | null>(null)
  const [hidden, setHidden] = useState<number | null>(null)
  const [, tick] = useState(0)

  const load = useCallback(() => {
    fetchJobs(oltId, true)
      .then((r) => r.jobs[0] ?? null)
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
    const t = setInterval(() => {
      load()
      tick((n) => n + 1)
    }, 3000)
    return () => clearInterval(t)
  }, [job?.status, load])

  if (!job || hidden === job.id) return null
  return <JobCard job={job} onClose={() => setHidden(job.id)} />
}

function JobCard({ job, onClose }: { job: OltJobView; onClose?: () => void }) {
  const pct = job.total ? Math.min(100, Math.round((job.done / job.total) * 100)) : null
  const r = job.result ?? {}
  const n = (k: string) => (typeof r[k] === 'number' ? (r[k] as number) : null)
  const steps = STEPS[job.kind]
  const at = steps ? steps.findIndex((st) => st.match.test(job.step ?? '')) : -1
  const slot = (job.params?.slot as number | undefined) ?? (r.slot as number | undefined)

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
            {job.status === 'done' ? KIND_DONE[job.kind] ?? 'Finished' : job.status === 'failed' ? (KIND[job.kind] ?? 'OLT job') + ': stopped' : KIND[job.kind] ?? 'Working on the OLT'}
            {slot ? ' · slot ' + slot : ''}
          </p>
          <p className="text-xs text-gray-400">
            {job.status === 'running' ? 'Running for ' + elapsed(job.startedAt) : elapsed(job.startedAt, job.finishedAt)}
            {job.startedBy ? ' · started by ' + job.startedBy : ''}
          </p>
        </div>
        <div className="flex gap-2">
          {job.backupId ? (
            <a href={'/api/olt-backups/' + job.backupId} className={quiet}>
              Backup from before
            </a>
          ) : null}
          {onClose && job.status !== 'running' ? (
            <button type="button" className={quiet} onClick={onClose}>
              Close
            </button>
          ) : null}
        </div>
      </div>

      {job.status === 'running' ? (
        <>
          {job.kind === 'card-replace' ? (
            <p className="mt-2 text-xs text-amber-200">Customers on this card have no internet until this finishes.</p>
          ) : null}
          {steps ? (
            <ol className="mt-3 space-y-1.5 text-xs">
              {steps.map((st, i) => (
                <li key={st.label} className="flex items-center gap-2">
                  <span
                    className={
                      'flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[10px] ' +
                      (i < at ? 'bg-green-500 text-gray-950' : i === at ? 'bg-blue-500 text-white' : 'bg-gray-800 text-gray-500')
                    }
                    aria-hidden="true"
                  >
                    {i < at ? '✓' : i + 1}
                  </span>
                  <span className={i === at ? 'text-white' : i < at ? 'text-gray-300' : 'text-gray-500'}>
                    {st.label}
                    {i === at && pct != null ? ' · ' + job.done + ' of ' + job.total : ''}
                  </span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="mt-2 text-xs text-gray-300">{job.step}</p>
          )}
          <div className="mt-3 h-1.5 w-full rounded-full bg-gray-800">
            <div className="h-1.5 rounded-full bg-blue-500 transition-all" style={{ width: (pct ?? 5) + '%' }} />
          </div>
          <p className="mt-2 text-[11px] text-gray-400">You can leave this page. ISPMan keeps working and the result shows here.</p>
        </>
      ) : null}

      {job.status === 'failed' ? <p className="mt-2 text-xs text-red-200">{job.error}</p> : null}

      {job.status === 'done' && job.kind === 'card-replace' ? (
        <div className="mt-3 space-y-2">
          <p className="text-xs text-gray-300">
            Slot {String(r.slot)} is now set up as {String(r.card)}
            {n('ports') ? ' with ' + n('ports') + ' ports' : ''}. The settings are saved and a backup from before is kept.
          </p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Stat value={n('onus')} label="ONUs put back" />
            <Stat
              value={n('online')}
              label={n('onlineBefore') != null ? 'Online now, of ' + n('onlineBefore') + ' before' : 'Online now'}
              tone="good"
            />
            <Stat value={n('offline')} label="Not back yet" tone={n('offline') ? 'warn' : undefined} />
            <Stat value={n('repaired')} label="Missing settings fixed" />
          </div>
          {n('offline') ? (
            <p className="text-[11px] text-gray-400">
              ONUs not back yet may be switched off at the customer&apos;s end. Check them again in a few minutes on the Authorized tab.
            </p>
          ) : null}
          {n('skipped') ? (
            <p className="text-[11px] text-gray-400">{n('skipped')} extra settings were not accepted by their ONU. Their internet is not affected.</p>
          ) : null}
        </div>
      ) : null}

      {job.status === 'done' && job.kind === 'card-prepare' ? (
        <div className="mt-3 space-y-2 text-xs text-gray-300">
          <ul className="space-y-1">
            <li>✓ OLT backed up, with every ONU&apos;s settings on slot {String(r.slot)} ({n('saved')} of {n('onus')})</li>
            <li>✓ {n('online')} ONUs online now, to compare with after the swap</li>
          </ul>
          <p className="text-gray-400">
            Next: swap the card. When the new one is in and its lights are on, open OLT tools and press Set up the replaced card.
          </p>
        </div>
      ) : null}

      {job.status === 'done' && job.kind === 'repair-settings' ? (
        <p className="mt-2 text-xs text-gray-300">
          {n('repaired') === 1
            ? '1 ONU had its settings put back.'
            : n('repaired')
              ? n('repaired') + ' ONUs had their settings put back.'
              : 'Every ONU already had its settings. Nothing needed changing.'}
        </p>
      ) : null}
    </section>
  )
}

/** Shown on a card whose saved type does not match the card in the slot. */
export function CardSetupButton({
  oltId, slot, from, to, ports, onus, onStarted, label = 'Set up the replaced card',
}: {
  oltId: number
  slot: number
  from: string
  to: string
  ports: number | null
  onus?: number | null
  onStarted: () => void
  label?: string
}) {
  const [open, setOpen] = useState(false)
  const [sure, setSure] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pending, start] = useTransition()
  return (
    <>
      <button type="button" className={btn} onClick={() => setOpen(true)}>
        {label}
      </button>
      {open
        ? createPortal(
            <Modal title={'Set up the replaced card in slot ' + slot} onClose={() => setOpen(false)}>
              <div className="space-y-3 text-sm text-gray-300">
                <dl className="grid grid-cols-2 gap-x-4 gap-y-1 rounded-lg bg-gray-900/70 p-3 text-xs">
                  <dt className="text-gray-400">Slot</dt>
                  <dd className="text-gray-100">{slot}</dd>
                  <dt className="text-gray-400">Set up for</dt>
                  <dd className="text-gray-100">{from}</dd>
                  <dt className="text-gray-400">Card now in it</dt>
                  <dd className="text-gray-100">
                    {to}
                    {ports ? ', ' + ports + ' ports' : ''}
                  </dd>
                  {onus != null ? (
                    <>
                      <dt className="text-gray-400">ONUs on this card</dt>
                      <dd className="text-gray-100">{onus}</dd>
                    </>
                  ) : null}
                  <dt className="text-gray-400">Time it takes</dt>
                  <dd className="text-gray-100">About 10 to 40 minutes</dd>
                </dl>
                <p className="text-gray-400">ISPMan will back up the OLT first, then set the new card type, put back every ONU with its speed and VLAN on the same port numbers, fix any missing ONU settings, save, and check who is back online.</p>
                <p className="text-gray-400">
                  Customers on this card have no internet until it finishes. Other cards are not touched and the OLT does not restart.
                  New ports on a bigger card are left free for new customers.
                </p>
                <label className="flex items-start gap-2 text-xs text-gray-200">
                  <input type="checkbox" className="mt-0.5" checked={sure} onChange={(e) => setSure(e.target.checked)} />
                  I understand customers on this card are offline until this finishes.
                </label>
                {error ? <p className="text-red-300">{error}</p> : null}
                <div className="flex gap-2 pt-1">
                  <button
                    type="button"
                    className={btn}
                    disabled={pending || !sure}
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
                    {pending ? 'Starting…' : 'Start card setup'}
                  </button>
                  <button type="button" className={quiet} onClick={() => setOpen(false)}>
                    Go back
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
export function RepairSettingsButton({
  oltId, slot, slots, label, onStarted, className,
}: {
  oltId: number
  slot: number | null
  /** When given, the person picks a card (or the whole OLT) in the pop-up. */
  slots?: number[]
  label: string
  onStarted: () => void
  className?: string
}) {
  const [open, setOpen] = useState(false)
  const [pick, setPick] = useState<number | null>(slot)
  const [error, setError] = useState<string | null>(null)
  const [pending, start] = useTransition()
  return (
    <>
      <button type="button" className={className ?? quiet} onClick={() => setOpen(true)}>
        {label}
      </button>
      {open
        ? createPortal(
            <Modal title="Repair ONU settings" onClose={() => setOpen(false)}>
              <div className="space-y-3 text-sm text-gray-300">
                <p>
                  An ONU can be registered without the settings that tell it which VLAN to use. It then shows as working but its
                  customer has no internet. This often happens after an ONU or card is moved.
                </p>
                {slots && slots.length ? (
                  <label className="block text-xs text-gray-400">
                    Check
                    <select
                      className="mt-1 block w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-sm text-gray-100"
                      value={pick ?? ''}
                      onChange={(e) => setPick(e.target.value ? Number(e.target.value) : null)}
                    >
                      <option value="">Every card</option>
                      {slots.map((x) => (
                        <option key={x} value={x}>
                          Card in slot {x}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}
                <p className="text-gray-400">
                  ISPMan backs up the OLT, checks each ONU {pick ? 'on slot ' + pick + ' ' : ''}one by one, and gives the ones with no
                  settings the settings this OLT&apos;s other ONUs use. If the ONUs here do not share one set, it changes nothing.
                  Customers who already have internet are not interrupted.
                </p>
                {error ? <p className="text-red-300">{error}</p> : null}
                <div className="flex gap-2 pt-1">
                  <button
                    type="button"
                    className={btn}
                    disabled={pending}
                    onClick={() =>
                      start(async () => {
                        const res = await startSettingsRepair(oltId, pick, null)
                        if (!res.ok) setError(res.error)
                        else {
                          setOpen(false)
                          onStarted()
                        }
                      })
                    }
                  >
                    {pending ? 'Starting…' : 'Check and repair'}
                  </button>
                  <button type="button" className={quiet} onClick={() => setOpen(false)}>
                    Go back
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

export type ToolCard = { slot: number; configured: string; actual: string | null; ports: number | null; status: string; onus: number | null }

/** A GPON card: ZTE GTGO, GTGH, GPFA and the like. */
const isGpon = (c: ToolCard) => /^G[TP]/i.test(c.actual ?? c.configured)

/** The card whose type does not match what the slot is set up for. */
export function mismatched(cards: ToolCard[]) {
  return cards.filter((c) => c.actual && /^GT/i.test(c.actual) && (c.status === 'TYPEMISMATCH' || cardTypeFor(c.actual) !== c.configured.toUpperCase()))
}

/** Before a planned swap: backup with every ONU's settings, and who is online. Changes nothing. */
function PrepareCardButton({ oltId, cards, onStarted }: { oltId: number; cards: ToolCard[]; onStarted: () => void }) {
  const gpon = cards.filter(isGpon)
  const [open, setOpen] = useState(false)
  const [slot, setSlot] = useState<number | null>(gpon[0]?.slot ?? null)
  const [error, setError] = useState<string | null>(null)
  const [pending, start] = useTransition()
  const card = gpon.find((c) => c.slot === slot)
  return (
    <>
      <button type="button" className={big} onClick={() => setOpen(true)} disabled={!gpon.length}>
        Prepare card replacement
      </button>
      {open
        ? createPortal(
            <Modal title="Prepare card replacement" onClose={() => setOpen(false)}>
              <div className="space-y-3 text-sm text-gray-300">
                <label className="block text-xs text-gray-400">
                  Card you are replacing
                  <select
                    className="mt-1 block w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-sm text-gray-100"
                    value={slot ?? ''}
                    onChange={(e) => setSlot(Number(e.target.value))}
                  >
                    {gpon.map((c) => (
                      <option key={c.slot} value={c.slot}>
                        Slot {c.slot} · {c.actual ?? c.configured}
                        {c.ports ? ' · ' + c.ports + ' ports' : ''}
                        {c.onus != null ? ' · ' + c.onus + ' ONUs' : ''}
                      </option>
                    ))}
                  </select>
                </label>
                <p className="text-gray-400">ISPMan will:</p>
                <ul className="list-disc space-y-1 pl-5 text-gray-400">
                  <li>Back up the OLT.</li>
                  <li>Save the settings of every ONU on {card ? 'slot ' + card.slot : 'this card'}, one by one.</li>
                  <li>Count who is online, so you can see who came back after the swap.</li>
                </ul>
                <p className="text-gray-400">Nothing is changed and no one goes offline. It takes a few minutes.</p>
                <p className="text-gray-400">
                  Then swap the card, any card of the same kind with the same or more ports. When it is in, press Set up the replaced
                  card. Customers keep their port numbers; extra ports are left free.
                </p>
                {error ? <p className="text-red-300">{error}</p> : null}
                <div className="flex gap-2 pt-1">
                  <button
                    type="button"
                    className={btn}
                    disabled={pending || slot == null}
                    onClick={() =>
                      start(async () => {
                        const res = await startCardPrepare(oltId, Number(slot))
                        if (!res.ok) setError(res.error)
                        else {
                          setOpen(false)
                          onStarted()
                        }
                      })
                    }
                  >
                    {pending ? 'Starting…' : 'Get ready'}
                  </button>
                  <button type="button" className={quiet} onClick={() => setOpen(false)}>
                    Go back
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

function AlreadyReplaced({ onRefresh }: { onRefresh?: () => void }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" className={bigQuiet} onClick={() => setOpen(true)}>
        Already replaced the card?
      </button>
      {open
        ? createPortal(
            <Modal title="Already replaced the card?" onClose={() => setOpen(false)}>
              <div className="space-y-3 text-sm text-gray-300">
                <p>ISPMan does not see a new card that needs setting up on this OLT yet.</p>
                <p className="text-gray-400">
                  A new card takes a minute or two to start after it is pushed in. Once its lights are on, press Refresh from OLT at
                  the top of this page. A Set up the replaced card button then shows at the top of OLT tools.
                </p>
                <div className="flex gap-2 pt-1">
                  {onRefresh ? (
                    <button
                      type="button"
                      className={btn}
                      onClick={() => {
                        setOpen(false)
                        onRefresh()
                      }}
                    >
                      Read the OLT again
                    </button>
                  ) : null}
                  <button type="button" className={quiet} onClick={() => setOpen(false)}>
                    Close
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

const SOON: { title: string; text: string; icon: LucideIcon }[] = [
  { title: 'Replace a customer’s ONU', text: 'Swap in a new ONU and keep the customer’s speed and settings.', icon: Repeat },
  { title: 'Move ONUs', text: 'Move customers to another port or OLT.', icon: ArrowLeftRight },
  { title: 'Move a PON port', text: 'Move every customer on a port at once.', icon: Layers },
  { title: 'Port actions', text: 'Restart every ONU on a port, or change their speed or VLAN.', icon: SlidersHorizontal },
  { title: 'Set up a new OLT', text: 'Get a new OLT ready for customers.', icon: Server },
]

function IconBox({ icon: Icon, muted }: { icon: LucideIcon; muted?: boolean }) {
  return (
    <span
      className={
        'flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ' +
        (muted ? 'bg-gray-800/60 text-gray-500' : 'bg-blue-900 text-blue-300')
      }
      aria-hidden="true"
    >
      <Icon className="h-5 w-5" />
    </span>
  )
}

const big = 'inline-flex h-10 items-center rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white transition hover:bg-blue-500 disabled:opacity-60'
const bigQuiet = 'inline-flex h-10 items-center rounded-lg border border-gray-700 bg-gray-900 px-4 text-sm font-semibold text-gray-200 transition hover:bg-gray-800 disabled:opacity-60'

/** The Tools tab: everything ISPMan can do to this OLT, shown whether or not it is needed today. */
export function OltTools({
  oltId, cards, canManage, nudge, onStarted, onBackups,
}: {
  oltId: number
  cards: ToolCard[]
  canManage: boolean
  nudge: number
  onStarted: () => void
  onBackups: () => void
}) {
  const [backups, setBackups] = useState<OltBackupRow[] | null>(null)
  const [jobs, setJobs] = useState<OltJobView[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pending, start] = useTransition()

  const load = useCallback(() => {
    fetchJobs(oltId)
      .then((r) => {
        setBackups(r.backups ?? [])
        setJobs(r.jobs)
      })
      .catch(() => {
        setBackups([])
        setJobs([])
      })
  }, [oltId])
  useEffect(() => {
    load()
  }, [load, nudge])

  const last = backups?.[0]
  const wrong = mismatched(cards)
  const gponSlots = cards.filter(isGpon).map((c) => c.slot)
  const started = () => {
    onStarted()
    setTimeout(load, 1500)
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-semibold text-white">OLT tools</h2>
        <p className="mt-1 text-sm text-gray-400">Replace cards, repair ONUs and keep this OLT backed up.</p>
      </div>

      {wrong.map((c) => (
        <section key={c.slot} className="rounded-xl border border-amber-900 bg-amber-950 p-5">
          <p className="text-base font-semibold text-amber-100">Slot {c.slot} has a new card that is not set up yet</p>
          <p className="mt-1 text-sm text-amber-200">
            The slot is set up for a {c.configured} but a {c.actual} is in it. Customers on this card have no internet until it is set up.
          </p>
          {canManage ? (
            <div className="mt-4">
              <CardSetupButton
                oltId={oltId}
                slot={c.slot}
                from={c.configured}
                to={cardTypeFor(c.actual as string)}
                ports={c.ports}
                onus={c.onus}
                onStarted={started}
              />
            </div>
          ) : null}
        </section>
      ))}

      <section className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-gray-800 bg-gray-900 p-5">
        <div className="flex min-w-0 items-center gap-4">
          <span
            className={
              'flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ' +
              (backups == null ? 'bg-gray-800/60 text-gray-500' : last ? 'bg-emerald-950 text-emerald-300' : 'bg-amber-950 text-amber-300')
            }
            aria-hidden="true"
          >
            {backups == null ? <Loader2 className="h-5 w-5 animate-spin" /> : <ShieldCheck className="h-5 w-5" />}
          </span>
          <div className="min-w-0">
            <p className="text-base font-semibold text-white">
              {backups == null ? 'Checking backups' : last ? 'Automatic backups on' : 'No backup yet'}
            </p>
            <p className="text-sm text-gray-400">
              {backups == null
                ? 'One moment.'
                : last
                  ? 'Last backup ' + when(last.takenAt) + '. Backed up every day and before every change.'
                  : 'The first one is taken within a day, or press Back up now.'}
            </p>
            {error ? <p className="text-sm text-red-300">{error}</p> : null}
          </div>
        </div>
        <div className="flex gap-2">
          <button type="button" className={bigQuiet} onClick={onBackups}>
            View backups
          </button>
          {canManage ? (
            <button
              type="button"
              className={bigQuiet}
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
      </section>

      <section className="rounded-xl border border-blue-900 bg-blue-950 p-6">
        <div className="flex items-start gap-4">
          <IconBox icon={Cpu} />
          <div className="min-w-0">
            <h3 className="text-xl font-semibold text-white">Replacing a card?</h3>
            <p className="mt-0.5 text-sm font-medium text-blue-300">Card replacement with every customer put back</p>
            <p className="mt-2 max-w-2xl text-sm leading-relaxed text-gray-400">
              Replace or upgrade a GPON card. ISPMan puts every customer back on it with their speed and settings, and shows
              who is back online.
            </p>
            {canManage ? (
              <div className="mt-4 flex flex-wrap gap-2">
                <PrepareCardButton oltId={oltId} cards={cards} onStarted={started} />
                {wrong.length === 0 ? <AlreadyReplaced /> : null}
              </div>
            ) : (
              <p className="mt-3 text-sm text-gray-500">Ask an admin to run this.</p>
            )}
          </div>
        </div>
      </section>

      <section>
        <h3 className="mb-3 text-lg font-semibold text-white">Maintenance and repair</h3>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
          <div className="flex min-h-[170px] flex-col justify-between gap-4 rounded-xl border border-gray-800 bg-gray-900 p-5">
            <div className="flex items-start gap-3">
              <IconBox icon={Wrench} />
              <div>
                <p className="text-base font-semibold text-white">Repair ONU settings</p>
                <p className="mt-1 text-sm text-gray-400">Find ONUs that show online but whose customer has no internet, and fix them.</p>
              </div>
            </div>
            {canManage ? (
              <RepairSettingsButton oltId={oltId} slot={null} slots={gponSlots} label="Open tool" onStarted={started} className={bigQuiet + ' self-start'} />
            ) : null}
          </div>
        </div>
      </section>

      <section>
        <h3 className="mb-3 text-sm font-semibold text-gray-400">Coming soon</h3>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {SOON.map((t) => (
            <div key={t.title} className="flex items-start gap-3 rounded-xl bg-gray-800/30 p-4">
              <IconBox icon={t.icon} muted />
              <div>
                <p className="text-sm font-semibold text-gray-300">{t.title}</p>
                <p className="mt-0.5 text-xs text-gray-500">{t.text}</p>
              </div>
            </div>
          ))}
        </div>
      </section>

      <section>
        <h3 className="mb-3 text-lg font-semibold text-white">History</h3>
        {jobs == null ? <p className="text-sm text-gray-400">Loading…</p> : null}
        {jobs && jobs.length === 0 ? <p className="text-sm text-gray-400">Nothing has been run on this OLT yet.</p> : null}
        {jobs && jobs.length ? (
          <ul className="space-y-2">
            {jobs.map((j) => (
              <li key={j.id}>
                <JobCard job={j} />
              </li>
            ))}
          </ul>
        ) : null}
      </section>
    </div>
  )
}

/** The Backups tab. */
export function OltBackups({ oltId, canManage }: { oltId: number; canManage: boolean }) {
  const [rows, setRows] = useState<OltBackupRow[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pending, start] = useTransition()

  const load = useCallback(() => {
    fetchJobs(oltId)
      .then((r) => setRows(r.backups ?? []))
      .catch(() => setRows([]))
  }, [oltId])
  useEffect(() => {
    load()
  }, [load])

  const label = (reason: string) =>
    reason === 'daily' ? 'Daily' : reason === 'manual' ? 'Backed up by hand' : 'Before ' + reason.replace(/^before /, '') + ' · kept'

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-gray-400">
          ISPMan backs up this OLT&apos;s settings once a day and keeps the last 30. Backups taken before a change are kept.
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
