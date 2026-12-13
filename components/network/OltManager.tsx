'use client'

import Link from 'next/link'
import { useActionState, useState } from 'react'
import { useFormStatus } from 'react-dom'
import { OnuSearch } from '@/components/network/OnuSearch'

import { Modal } from '@/components/settings/Modal'
import { addOlt, changeOltLogin, checkOlt, findOlts, removeOlt, type OltActionResult, type OltSearchResult } from '@/app/actions/olts'
import type { Olt } from '@/lib/data/olts'
import type { FoundOlt } from '@/lib/olt/discover'

/**
 * A company's OLTs: add one, see whether ISPMan can reach it, and what cards
 * it has.
 *
 * THE DOT IS ONE QUESTION: could ISPMan log in to this OLT the last time it
 * tried. Card state is shown separately underneath, because an OLT that
 * answers perfectly can still have a PON card that never started — and that
 * is the difference between "check the cable" and "check the card".
 */

export type OltRouterOption = { id: number; name: string; ready: boolean }

const input =
  'w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-sm text-gray-100 ' +
  'placeholder:text-gray-600 focus:border-blue-500 focus:outline-none'
const label = 'mb-1 block text-xs font-medium text-gray-400'
const smallButton =
  'inline-flex items-center gap-1 rounded-md bg-gray-800 px-2.5 py-1 text-[11px] font-medium ' +
  'text-gray-300 hover:bg-gray-700 disabled:opacity-50'

function Submit({ children, pending, small }: { children: string; pending: string; small?: boolean }) {
  const status = useFormStatus()
  return (
    <button
      type="submit"
      disabled={status.pending}
      className={
        small
          ? smallButton
          : 'rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-60'
      }
    >
      {status.pending ? pending : children}
    </button>
  )
}

function Result({ state }: { state: OltActionResult | null }) {
  if (!state) return null
  return (
    <p
      role="status"
      className={
        'mt-2 rounded-lg px-3 py-2 text-xs leading-relaxed ' +
        (state.ok ? 'bg-emerald-950/40 text-emerald-300' : 'bg-red-950/40 text-red-300')
      }
    >
      {state.ok ? state.message : state.error}
    </p>
  )
}

const BRAND_NAME: Record<string, string> = { zte: 'ZTE', huawei: 'Huawei', vsol: 'V-SOL', cdata: 'C-Data', gcom: 'GCOM' }

/** "ZTE C320", or "C-Data OLT" when the model was not printed. */
function foundTitle(f: FoundOlt): string {
  const brand = BRAND_NAME[f.brand ?? ''] ?? 'OLT'
  return f.model ? brand + ' ' + f.model : brand + ' OLT'
}

/** In service, or standing by as the spare: both are a card doing its job. */
const cardFine = (status: string) => status === 'INSERVICE' || status === 'STANDBY'

function AddForm({
  routers, brands, onDone, onFind, picked,
}: {
  routers: OltRouterOption[]
  brands: { brand: string; label: string }[]
  onDone: () => void
  /** Opens the search for OLTs behind the routers. */
  onFind?: () => void
  /** An OLT chosen from the search: only its login is asked for. */
  picked?: FoundOlt | null
}) {
  // The popup closes itself once the OLT is added and connected. A failure
  // keeps it open with the reason, so nothing has to be typed again.
  const [state, action] = useActionState(async (prev: OltActionResult | null, fd: FormData) => {
    const res = await addOlt(prev, fd)
    if (res.ok) onDone()
    return res
  }, null)
  const ready = routers.filter((r) => r.ready)

  if (routers.length === 0) {
    return (
      <p className="text-sm text-gray-400">
        Add a router first, under Settings → Router Tunnels. ISPMan reaches an OLT through the
        router it sits behind.
      </p>
    )
  }
  if (ready.length === 0) {
    return (
      <p className="text-sm text-gray-400">
        Your routers are connected, but none has given ISPMan its login yet, so ISPMan cannot
        reach anything behind them. Run the current setup command on the router this OLT sits
        behind (Settings → Router Tunnels → Get setup command). It is safe to run on a router
        that is already connected; it only adds the login. Then come back here.
      </p>
    )
  }

  if (picked) {
    const brandLabel = brands.find((b) => b.brand === picked.brand)?.label ?? 'OLT'
    return (
      <form action={action} className="space-y-4">
        <input type="hidden" name="brand" value={picked.brand ?? ''} />
        <input type="hidden" name="tunnel_id" value={picked.routerId} />
        <input type="hidden" name="mgmt_ip" value={picked.ip} />
        <div className="rounded-lg border border-gray-800 bg-gray-950 px-3 py-2 text-sm">
          <p className="font-medium text-gray-100">{foundTitle(picked)}</p>
          <p className="text-[11px] text-gray-500">{brandLabel}</p>
          <p className="text-xs text-gray-400">{picked.ip} · behind {picked.routerName}</p>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label className={label} htmlFor="olt-name">Name</label>
            <input
              id="olt-name" name="name" className={input} required maxLength={60}
              defaultValue={(picked.model ?? 'OLT') + ' ' + picked.routerName}
            />
          </div>
          <div>
            <label className={label} htmlFor="olt-user">OLT username</label>
            <input id="olt-user" name="cli_user" className={input} autoComplete="off" required autoFocus />
          </div>
          <div>
            <label className={label} htmlFor="olt-pass">OLT password</label>
            <input id="olt-pass" name="cli_password" type="password" className={input} autoComplete="new-password" required />
          </div>
          <div className="sm:col-span-2">
            <label className={label} htmlFor="olt-enable">Enable password (only if the OLT asks for one)</label>
            <input id="olt-enable" name="enable_password" type="password" className={input} autoComplete="new-password" />
          </div>
        </div>
        <Submit pending="Connecting…">Add OLT</Submit>
        <Result state={state} />
      </form>
    )
  }

  return (
    <form action={action} className="space-y-4">
      {onFind ? (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-gray-800 bg-gray-950 px-3 py-2">
          <p className="text-xs text-gray-400">Not sure of the address? ISPMan can look behind your routers.</p>
          <button type="button" onClick={onFind} className={smallButton}>
            Find OLTs
          </button>
        </div>
      ) : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className={label} htmlFor="olt-name">Name</label>
          <input id="olt-name" name="name" className={input} placeholder="Main OLT" required maxLength={60} />
        </div>
        <div>
          <label className={label} htmlFor="olt-brand">Brand</label>
          <select id="olt-brand" name="brand" className={input} defaultValue={brands[0]?.brand}>
            {brands.map((b) => (
              <option key={b.brand} value={b.brand}>{b.label}</option>
            ))}
          </select>
        </div>
        <div>
          <label className={label} htmlFor="olt-router">Router it sits behind</label>
          <select id="olt-router" name="tunnel_id" className={input} defaultValue={ready[0]?.id}>
            {routers.map((r) => (
              <option key={r.id} value={r.id} disabled={!r.ready}>
                {r.name}{r.ready ? '' : ' (needs the current setup command)'}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className={label} htmlFor="olt-ip">OLT IP address</label>
          <input id="olt-ip" name="mgmt_ip" className={input} placeholder="10.10.4.6" required inputMode="decimal" />
        </div>
        <div>
          <label className={label} htmlFor="olt-user">OLT username</label>
          <input id="olt-user" name="cli_user" className={input} autoComplete="off" required />
        </div>
        <div>
          <label className={label} htmlFor="olt-pass">OLT password</label>
          <input id="olt-pass" name="cli_password" type="password" className={input} autoComplete="new-password" required />
        </div>
        <div>
          <label className={label} htmlFor="olt-enable">Enable password (only if the OLT asks for one)</label>
          <input id="olt-enable" name="enable_password" type="password" className={input} autoComplete="new-password" />
        </div>
      </div>
      <p className="text-[11px] leading-relaxed text-gray-500">
        The router must be able to reach the OLT&apos;s address. ISPMan adds three rules to that
        router, labelled with this OLT, and removes them if you remove the OLT. Passwords are
        stored encrypted.
      </p>
      <Submit pending="Connecting…">Add OLT</Submit>
      <Result state={state} />
    </form>
  )
}

/** The search for OLTs behind the company's routers, and what it found. */
function FindOlts({ onPick }: { onPick: (olt: FoundOlt) => void }) {
  const [result, setResult] = useState<OltSearchResult | null>(null)
  const [busy, setBusy] = useState(false)

  const search = async () => {
    setBusy(true)
    setResult(null)
    try {
      setResult(await findOlts())
    } catch {
      setResult({ ok: false, error: 'The search did not finish. Try again.' })
    } finally {
      setBusy(false)
    }
  }

  if (!result && !busy) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-gray-300">
          ISPMan will look behind each of your routers for OLTs that are not added yet. It takes up to a minute.
        </p>
        <button
          type="button"
          onClick={search}
          className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-500"
        >
          Start search
        </button>
      </div>
    )
  }
  if (busy) return <p className="text-sm text-gray-400">Searching behind your routers…</p>
  if (!result) return null
  if (!result.ok) return <p className="text-sm text-red-400">{result.error}</p>

  const recognised = result.found.filter((f) => f.brand)
  const other = result.found.filter((f) => !f.brand)

  return (
    <div className="space-y-4">
      {recognised.length === 0 ? (
        <p className="text-sm text-gray-400">
          No OLTs found behind {result.routersAsked === 1 ? 'your router' : 'your ' + result.routersAsked + ' routers'}.
          If you know its address, close this and enter it on the form.
        </p>
      ) : (
        <ul className="divide-y divide-gray-800 overflow-hidden rounded-lg border border-gray-800">
          {recognised.map((f) => (
            <li key={f.routerId + f.ip} className="flex items-center justify-between gap-3 px-3 py-2.5">
              <div className="min-w-0">
                <p className="text-sm font-medium text-gray-100">
                  {foundTitle(f)}
                </p>
                <p className="truncate text-xs text-gray-400">
                  {f.ip} · behind {f.routerName}{f.heardOn ? ' (' + f.heardOn + ')' : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => onPick(f)}
                className="shrink-0 rounded-md bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-500"
              >
                Add
              </button>
            </li>
          ))}
        </ul>
      )}

      {other.length ? (
        <details className="text-xs text-gray-400">
          <summary className="cursor-pointer">
            {other.length} other device{other.length === 1 ? '' : 's'} with a login prompt (brand not recognised)
          </summary>
          <ul className="mt-2 space-y-1">
            {other.map((f) => (
              <li key={f.routerId + f.ip}>
                {f.ip} · behind {f.routerName}{f.greeting ? ' · “' + f.greeting + '”' : ''}
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      {result.failed.length ? (
        <p className="text-xs text-amber-400">
          Could not search behind {result.failed.map((f) => f.router).join(', ')}.
        </p>
      ) : null}

      <button type="button" onClick={search} className={smallButton}>
        Search again
      </button>
    </div>
  )
}

/** Replaces a saved OLT's username and password, then tries them straight away. */
function ChangeLogin({ olt, onDone }: { olt: Olt; onDone: () => void }) {
  const [state, action] = useActionState(async (prev: OltActionResult | null, fd: FormData) => {
    const res = await changeOltLogin(prev, fd)
    if (res.ok) onDone()
    return res
  }, null)
  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="id" value={olt.id} />
      <p className="text-xs text-gray-400">{olt.name} · {olt.mgmtIp}</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className={label} htmlFor={'cl-user-' + olt.id}>OLT username</label>
          <input id={'cl-user-' + olt.id} name="cli_user" className={input} defaultValue={olt.cliUser} autoComplete="off" required />
        </div>
        <div>
          <label className={label} htmlFor={'cl-pass-' + olt.id}>OLT password</label>
          <input id={'cl-pass-' + olt.id} name="cli_password" type="password" className={input} autoComplete="new-password" required autoFocus />
        </div>
        <div className="sm:col-span-2">
          <label className={label} htmlFor={'cl-enable-' + olt.id}>Enable password (leave blank to keep the saved one)</label>
          <input id={'cl-enable-' + olt.id} name="enable_password" type="password" className={input} autoComplete="new-password" />
        </div>
      </div>
      <Submit pending="Connecting…">Save and connect</Submit>
      <Result state={state} />
    </form>
  )
}

function OltRow({ olt, routerName, canManage }: { olt: Olt; routerName: string; canManage: boolean }) {
  const [checked, check] = useActionState(checkOlt, null)
  const [removed, remove] = useActionState(removeOlt, null)
  const [confirming, setConfirming] = useState(false)
  const [changing, setChanging] = useState(false)

  const dot = olt.ok === true ? 'bg-green-400' : olt.ok === false ? 'bg-red-500' : 'bg-gray-500'
  const status = olt.ok === true ? 'Connected' : olt.ok === false ? 'Not connected' : 'Not checked yet'
  const cards = olt.info?.cards ?? []
  const working = cards.filter((c) => cardFine(c.status)).length
  const pon = olt.info?.ponPorts ?? []
  const onus = pon.reduce((n, p) => n + (p.registered ?? 0), 0)
  const cell = 'px-4 py-3 text-xs text-gray-300'

  return (
    <>
      <tr className="border-t border-gray-800">
        <td className={cell}>
          <Link href={'/dashboard/network/olts/' + olt.id} className="font-semibold text-white hover:underline">
            {olt.name}
          </Link>
          <p className="mt-0.5 text-[11px] text-gray-500">behind {routerName}</p>
        </td>
        <td className={cell + ' font-mono'}>{olt.mgmtIp}</td>
        <td className={cell}>{olt.info?.model ?? '—'}</td>
        <td className={cell}>{olt.info?.version ?? '—'}</td>
        <td className={cell + (cards.length && working < cards.length ? ' text-amber-300' : '')}>
          {cards.length ? working + ' of ' + cards.length + ' working' : '—'}
        </td>
        <td className={cell + ' tabular-nums'}>{pon.length ? onus : '—'}</td>
        <td className={cell}>
          <span className="flex items-center gap-1.5">
            <span className={'h-2 w-2 rounded-full ' + dot} aria-hidden="true" />
            {status}
          </span>
        </td>
        <td className={cell}>
          <div className="flex flex-wrap items-center gap-1.5">
            <Link href={'/dashboard/network/olts/' + olt.id} className={smallButton}>
              View
            </Link>
            {canManage ? (
              <>
                <form action={check}>
                  <input type="hidden" name="id" value={olt.id} />
                  <Submit small pending="Reading…">Refresh</Submit>
                </form>
                <button type="button" onClick={() => setChanging(true)} className={smallButton}>
                  Change login
                </button>
                {confirming ? (
                  <form action={remove} className="flex items-center gap-1.5">
                    <input type="hidden" name="id" value={olt.id} />
                    <Submit small pending="Removing…">Yes, remove</Submit>
                    <button type="button" onClick={() => setConfirming(false)} className={smallButton}>
                      Cancel
                    </button>
                  </form>
                ) : (
                  <button type="button" onClick={() => setConfirming(true)} className={smallButton}>
                    Remove
                  </button>
                )}
              </>
            ) : null}
          </div>
        </td>
      </tr>
      {(olt.ok === false && olt.error) || checked || removed ? (
        <tr>
          <td colSpan={8} className="px-4 pb-3">
            {olt.ok === false && olt.error && !checked ? (
              <p className="rounded-lg bg-red-950/30 px-3 py-2 text-xs text-red-300">{olt.error}</p>
            ) : null}
            <Result state={checked} />
            <Result state={removed} />
          </td>
        </tr>
      ) : null}
      {changing ? (
        <tr>
          <td colSpan={8} className="p-0">
            <Modal title="Change OLT login" onClose={() => setChanging(false)}>
              <ChangeLogin olt={olt} onDone={() => setChanging(false)} />
            </Modal>
          </td>
        </tr>
      ) : null}
    </>
  )
}

export function OltManager({
  olts, routers, brands, canManage,
}: {
  olts: Olt[]
  routers: OltRouterOption[]
  brands: { brand: string; label: string }[]
  canManage: boolean
}) {
  const nameOf = (id: number) => routers.find((r) => r.id === id)?.name ?? 'a removed router'
  const [adding, setAdding] = useState(false)
  const [finding, setFinding] = useState(false)
  const [picked, setPicked] = useState<FoundOlt | null>(null)

  return (
    <div className="max-w-6xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-gray-500">
          The OLTs on your network, whether ISPMan can reach each one, and the cards inside it.
        </p>
        {canManage ? (
          <button
            type="button"
            onClick={() => setAdding(true)}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-500"
          >
            Add OLT
          </button>
        ) : null}
      </div>

      {olts.length ? <OnuSearch /> : null}

      <div className="overflow-hidden rounded-xl border border-gray-800 bg-gray-900">
        {olts.length === 0 ? (
          <p className="px-5 py-8 text-center text-sm text-gray-600">No OLTs yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead>
                <tr className="text-[10px] uppercase tracking-wider text-gray-500">
                  <th className="px-4 py-2 font-medium">Name</th>
                  <th className="px-4 py-2 font-medium">IP address</th>
                  <th className="px-4 py-2 font-medium">Model</th>
                  <th className="px-4 py-2 font-medium">Software</th>
                  <th className="px-4 py-2 font-medium">Cards</th>
                  <th className="px-4 py-2 font-medium">ONUs</th>
                  <th className="px-4 py-2 font-medium">Status</th>
                  <th className="px-4 py-2 font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {olts.map((o) => (
                  <OltRow key={o.id} olt={o} routerName={nameOf(o.tunnelId)} canManage={canManage} />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {adding && !finding && !picked ? (
        <Modal title="Add an OLT" onClose={() => setAdding(false)}>
          <AddForm routers={routers} brands={brands} onDone={() => setAdding(false)} onFind={() => setFinding(true)} />
        </Modal>
      ) : null}

      {finding ? (
        <Modal title="Find OLTs" wide onClose={() => setFinding(false)}>
          <FindOlts
            onPick={(f) => {
              setPicked(f)
              setFinding(false)
            }}
          />
        </Modal>
      ) : null}

      {picked ? (
        <Modal title="Add this OLT" onClose={() => setPicked(null)}>
          <AddForm
            routers={routers}
            brands={brands}
            picked={picked}
            onDone={() => {
              setPicked(null)
              setAdding(false)
            }}
          />
        </Modal>
      ) : null}
    </div>
  )
}
