'use client'

import { CheckCircle2, Loader2, Search, TriangleAlert, X } from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  useActionState, useEffect, useRef, useState, useSyncExternalStore,
} from 'react'
import { useFormStatus } from 'react-dom'

import {
  loadPaymentContext, recordPayment, type PaymentContext, type PaymentResult,
} from '@/app/actions/payments'
import { ReceiptModal } from '@/components/payments/ReceiptModal'
import type { SearchHit } from '@/lib/data/customer-search'
import { StatusBadge } from '@/components/customers/StatusBadge'
import {
  amountDue as computeAmountDue, amountDueForMonths, billingPeriod, billingPeriodLabel,
  calendarMonthSettled, effectiveBillDay, isPartialPayment, monthsCovered, outstandingBalance, parseYmd,
  periodAlreadyGranted, periodCompletion, prepaymentCredit, PREPAY_MONTH_OPTIONS,
  proportionalDate, renewalExpiry, ymd, type AccessDecision, type ExpiryRule,
} from '@/lib/billing'
import {
  calendarExpiry, forwardLines, laterYmd, round100, tillBreakdown,
} from '@/lib/prepaid-calendar'
import {
  backdateNotice, BACKDATE_FREE_DAYS, isBackdated, needsBackdateReason,
} from '@/lib/payments/backdate'
import {
  PAYMENT_METHODS, PAYMENT_METHOD_LABELS, PAYMENT_REFERENCE_LABELS,
  PAYMENT_REFERENCE_MAX, type PaymentMethod,
} from '@/lib/data/checkoff'
import { SEARCH_INPUT_CLASS_LG, SEARCH_INPUT_PROPS } from '@/lib/search-input'
import {
  CATEGORY_NAME_MAX, type PaymentCategory,
} from '@/lib/data/payment-categories'
import { currencySymbol } from '@/lib/format'
import { canExtend, STATUS_DOT } from '@/lib/status'

/** What the Purpose dropdown submits for its "+ Add new category" row. */
const NEW_CATEGORY = '__new__'

/** The two kinds of payment the form can record. */
type PaymentKind = 'service' | 'other'

// --- today, without a hydration mismatch -----------------------------------
// The date is read from the clock rather than held in state: "today" on the
// server that renders this and "today" in the cashier's browser are not
// necessarily the same date. The server snapshot is empty, so the first client
// render matches it and the real date arrives on hydration.
const subscribeToClock = () => () => {}
const todayOnClient = () => ymd(new Date())
const todayOnServer = () => ''

/**
 * How long the amount field has to be quiet before the partial-payment prompt
 * decides. Long enough that typing "3500" does not flash the prompt at "3",
 * "35" and "350" on the way.
 */
const PARTIAL_DEBOUNCE_MS = 600

// PHONE FIRST, DESK SECOND. Below the `sm` breakpoint every field is at least
// 44px tall — a thumb's worth — and its text is 16px, which is the size below
// which iOS Safari zooms the whole page in on focus. The desk gets the
// tighter 36px / 14px it always had.
const inputBase =
  'w-full min-h-11 rounded-lg border bg-gray-800 px-3 py-2.5 text-base text-white placeholder:text-gray-500 outline-none transition focus:ring-2 sm:min-h-0 sm:py-2 sm:text-sm'
const inputOk = ' border-gray-700 focus:border-blue-500 focus:ring-blue-500/30'
const inputBad = ' border-red-700 focus:border-red-500 focus:ring-red-500/30'

const DOTS = STATUS_DOT

const fmtDate = (d: Date) =>
  d.toLocaleDateString('en-US', { day: 'numeric', month: 'short', year: 'numeric' })

/**
 * THE DATE, SAID OUT LOUD WHEN IT IS NOT TODAY.
 *
 * The form already showed the resolved bill period — Vernon's #17432 carried
 * "Billed July 2026" on screen while the cashier typed September into a date
 * field and saved. Small grey text among a dozen fields is information, not a
 * warning, and it did not stop a J$9,000 payment landing in the wrong month.
 *
 * So a date that is not today becomes a coloured block that names the date,
 * how far back it is, and the period it will settle. Past the free window it
 * also carries the confirmation the server demands, with the same threshold
 * from the same module — the cashier is never refused by a rule the screen
 * did not show them first.
 *
 * ONE COMPONENT, BOTH LAYOUTS. The phone and desk date fields are two render
 * sites; a warning written twice is a warning that will differ.
 */
function BackdateNotice({
  paidOn, today, periodLabel,
}: {
  paidOn: string
  today: string
  periodLabel: string | null
}) {
  // `today` is empty on the server render, where the clock is not yet known.
  if (!today || !isBackdated(paidOn, today)) return null
  const mustConfirm = needsBackdateReason(paidOn, today)

  return (
    <div
      className={
        'rounded-lg border px-3 py-2 text-xs leading-relaxed ' +
        (mustConfirm
          ? 'border-amber-500/70 bg-amber-500/15 text-amber-100'
          : 'border-amber-500/30 bg-amber-500/5 text-amber-200/90')
      }
    >
      <p>
        {backdateNotice(paidOn, today)}
        {periodLabel ? ' It will settle ' + periodLabel + '.' : ''}
      </p>
      {mustConfirm ? (
        <label className="mt-2 flex items-start gap-2 text-amber-100">
          <input
            type="checkbox"
            name="backdate_ack"
            className="mt-0.5 h-4 w-4 shrink-0 accent-amber-500"
          />
          <span>
            {'I mean to backdate this, more than ' + BACKDATE_FREE_DAYS +
              ' days back. Say why in the notes.'}
          </span>
        </label>
      ) : null}
    </div>
  )
}

/** `date`, or `limit` when that is earlier. No limit, no cap. */
const capAt = (date: Date, limit: Date | null) =>
  limit && limit.getTime() < date.getTime() ? limit : date

/**
 * The network expiry a search hit carries, as a LOCAL-midnight Date.
 *
 * THE ONE PLACE THIS FORM READS IT. `network_expiry` is a calendar date,
 * "YYYY-MM-DD", and parseYmd is the only correct reader. It used to be an ISO
 * instant read with `new Date()`, in three places, and a browser west of the
 * server saw every midnight expiry as the day before — displayed it that way
 * and anchored the cut-off walk on it, so the preview promised one month while
 * the server wrote another. See SearchHit.network_expiry.
 */
const networkExpiry = (hit: { network_expiry: string | null }): Date | null =>
  parseYmd(hit.network_expiry)

/** The same date, for display: what the cashier reads is what the walk starts from. */
const networkExpiryLabel = (hit: { network_expiry: string | null }): string => {
  const held = networkExpiry(hit)
  return held ? fmtDate(held) : '—'
}

/**
 * What the Amount field should start at.
 *
 * One month is the carried balance alone — what the bill run charged and the
 * only thing actually owed. Each further month adds a whole monthly charge,
 * which is prepayment: money for periods that have not been billed yet. With
 * nothing owed there is no balance month, so one month is one charge: the seed
 * used to ask a square customer for J$0, and the figure the cashier then typed
 * over it was priced as a renewal AND a month of prepayment.
 *
 * Only a seed. The cashier can type over it, and what they take is what the
 * server prices the access from — see lib/billing.ts#monthsCovered.
 */
function seedAmount(hit: SearchHit | null, months: number): string {
  if (!hit) return ''
  return String(amountDueForMonths(hit.carried_balance, hit.total_monthly, months))
}

/**
 * The seed for a customer returning under calendar-month prepaid (migration
 * 0028): this month recomputed for the return, plus whole months ahead at the
 * full rate rounded — the same figure the server prices. Null when the model
 * is off or the customer still has service, and the ordinary seed applies.
 */
function calendarSeed(
  hit: SearchHit,
  calendar: PaymentContext['calendar'],
  months: number,
  todayYmd: string
): string | null {
  // A first payment: the balance provisioning charged, plus months ahead at
  // the full rate rounded.
  if (calendar?.firstPayment) {
    return String(amountDueForMonths(hit.carried_balance, round100(hit.total_monthly), months))
  }
  if (!calendar?.returning) return null
  const { due } = tillBreakdown({
    today: todayYmd,
    monthlyCharge: hit.total_monthly,
    carriedBefore: hit.carried_balance,
    charges: calendar.monthCharges,
    disconnected: true,
    forwardMonths: 0,
    billedThrough: calendar.billedThrough,
  })
  return String(amountDueForMonths(due, round100(hit.total_monthly), months))
}

/** Today in the browser, YYYY-MM-DD — the till's own date, as the date field uses. */
function browserToday(): string {
  const d = new Date()
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0')
}

function SubmitButton() {
  const { pending } = useFormStatus()
  return (
    <button
      type="submit"
      disabled={pending}
      className="w-full min-h-12 rounded-lg bg-green-600 px-4 py-3 text-base font-semibold text-white transition hover:bg-green-500 disabled:cursor-not-allowed disabled:opacity-60 sm:min-h-0 sm:text-sm"
    >
      {pending ? 'Recording…' : 'Record Payment'}
    </button>
  )
}

export function RecordPaymentForm({
  initialCustomer,
  currency,
  companyBillDate,
  paymentCategories,
  otherPaymentsAvailable,
  hasReference,
  onCustomerChange,
}: {
  initialCustomer: SearchHit | null
  currency: string
  /** settings.bill_date — the bill day of a customer who has none of their
   *  own, which is most of them. See lib/billing.ts#effectiveBillDay. */
  companyBillDate: number | null
  /** The Purpose list for "other" payments. Empty until 0013 is applied. */
  paymentCategories: PaymentCategory[]
  /** False until migration 0013 is applied; the type toggle is then not shown
   *  at all and the form behaves exactly as it did before. */
  otherPaymentsAvailable: boolean
  /** False until migration 0044 is applied; the reference field is then not
   *  shown at all and the cashier goes on using the notes. */
  hasReference: boolean
  /** Fires whenever the picked customer changes, so the page can switch
   *  between the browsing and focused layouts. */
  onCustomerChange?: (hit: SearchHit | null) => void
}) {
  const router = useRouter()
  const [state, formAction] = useActionState<PaymentResult | null, FormData>(recordPayment, null)

  const [selected, setSelected] = useState<SearchHit | null>(initialCustomer)
  // The most recent payment that moved this customer's expiry, for the
  // one-month-per-period guard. Null for a customer with none, and null until
  // the same lookup returns, so the preview shows ordinary pricing for the
  // moment before it lands; the server always has the evidence and decides
  // for real. See lib/billing.ts#periodAlreadyGranted.
  const [priorGrant, setPriorGrant] = useState<PaymentContext['grant']>(null)
  // Migration 0028. Null unless calendar-month prepaid applies to the company.
  // When the customer is RETURNING (their service has ended), this month is
  // recomputed for the return.
  const [calendar, setCalendar] = useState<PaymentContext['calendar']>(null)
  // The reconnection fee offered to this customer, or 0: any company's fee,
  // prepaid or postpaid, when the customer's service has ended. Ticked ON by
  // default whenever it is offered; the cashier may leave it off, and the
  // server logs which.
  const [reconnectionFee, setReconnectionFee] = useState(0)
  // The engine bills this company by calendar month (prepaid or postpaid):
  // payments are named by the month they settle, as the server stamps them.
  const [calendarMonths, setCalendarMonths] = useState(false)
  const [feeTicked, setFeeTicked] = useState(true)
  // One-off charges the customer can pay against (migration 0025), and what the
  // cashier is taking against each, keyed by charge id. Empty for almost
  // everybody. Nothing here is trusted on submit: the server re-reads every
  // charge, and the database refuses an overpayment outright.
  const [openCharges, setOpenCharges] = useState<PaymentContext['charges']>([])
  const [chargePay, setChargePay] = useState<Record<number, string>>({})
  // Who is selected RIGHT NOW, for the lookup callback to check against. State
  // would be a render behind by the time a response lands.
  const selectedIdRef = useRef<number | null>(initialCustomer?.id ?? null)
  const [term, setTerm] = useState('')
  const [hits, setHits] = useState<SearchHit[]>([])
  const [open, setOpen] = useState(false)
  const [searching, setSearching] = useState(false)

  // Seeds the amount field and nothing else. How many months the payment
  // actually buys is derived from the money on the server.
  const [months, setMonths] = useState(1)
  const [amount, setAmount] = useState(seedAmount(initialCustomer, 1))
  const [method, setMethod] = useState<PaymentMethod>('cash')
  const [notes, setNotes] = useState('')

  // Named for the method chosen, and absent for cash, which has no reference.
  const referenceLabel = PAYMENT_REFERENCE_LABELS[method] ?? null

  // --- payment kind ---
  // Service is the default and is what the form has always done. Everything
  // billing-related is keyed off this being 'service'.
  const [kind, setKind] = useState<PaymentKind>('service')
  const isOther = otherPaymentsAvailable && kind === 'other'

  const [categoryId, setCategoryId] = useState('')
  const [newCategory, setNewCategory] = useState('')

  // --- payment date ---
  // Only the cashier's override is state; the default is today, derived. A
  // blank value submits fine — the server defaults it to today as well.
  const todayYmd = useSyncExternalStore(subscribeToClock, todayOnClient, todayOnServer)
  const [pickedPaidOn, setPickedPaidOn] = useState<string | null>(null)
  const paidOn = pickedPaidOn ?? todayYmd
  const setPaidOn = setPickedPaidOn

  // --- receipt ---
  // Derived from the action result rather than pushed into state by an effect.
  // Recording a payment opens the receipt; closing it records the dismissal,
  // and the View Receipt button reopens the same id.
  const [dismissedReceipt, setDismissedReceipt] = useState<number | null>(null)
  const [reopenedReceipt, setReopenedReceipt] = useState<number | null>(null)
  const recordedId = (state?.ok && state.paymentId) || null
  const receiptFor =
    reopenedReceipt ?? (recordedId && recordedId !== dismissedReceipt ? recordedId : null)

  const closeReceipt = () => {
    if (receiptFor) setDismissedReceipt(receiptFor)
    setReopenedReceipt(null)
  }

  // --- partial payment ---
  // The prompt is driven by the DEBOUNCED amount, never the live one, so it
  // appears once the cashier stops typing rather than flickering per keystroke.
  const [debouncedAmount, setDebouncedAmount] = useState(amount)
  const [accessChoice, setAccessChoice] = useState<AccessDecision>('full_period')
  const [pickedDate, setPickedDate] = useState('')
  // Until the cashier touches the picker it tracks the proportional date, so
  // changing the amount re-suggests. Once touched, their date stands.
  const [dateTouched, setDateTouched] = useState(false)

  const wrapRef = useRef<HTMLDivElement>(null)
  const symbol = currencySymbol(currency)
  const errors = (state && !state.ok && state.fieldErrors) || {}
  const succeeded = Boolean(state?.ok)

  const money = (n: number) => symbol + fmtNum(n)

  // "Record Another Payment" clears the panel without a round trip. Tracked by
  // identity so a later success shows its own panel again.
  const [dismissed, setDismissed] = useState<PaymentResult | null>(null)
  const showSuccess = Boolean(state?.ok) && state !== dismissed

  // The collections panel beside this form is a server component, so a
  // successful payment has to re-render the route to bring it up to date.
  useEffect(() => {
    if (succeeded) router.refresh()
  }, [succeeded, router])


  useEffect(() => {
    const id = setTimeout(() => setDebouncedAmount(amount), PARTIAL_DEBOUNCE_MS)
    return () => clearTimeout(id)
  }, [amount])

  // --- customer search ---
  // Nothing is cleared synchronously here: a short term simply derives an
  // empty result list below, which keeps this effect free of setState calls.
  useEffect(() => {
    const q = term.trim()
    if (q.length < 2) return

    const id = setTimeout(async () => {
      setSearching(true)
      try {
        const res = await fetch('/api/search?q=' + encodeURIComponent(q))
        const body = await res.json()
        setHits(body.results ?? [])
        setOpen(true)
      } catch {
        setHits([])
      } finally {
        setSearching(false)
      }
    }, 300)

    return () => clearTimeout(id)
  }, [term])

  // A term under two characters shows nothing, regardless of what the last
  // completed search returned.
  const visibleHits = term.trim().length >= 2 ? hits : []

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [])

  /** Resets everything that describes how a short payment is being handled. */
  function resetPartial() {
    setAccessChoice('full_period')
    setPickedDate('')
    setDateTouched(false)
  }

  /** Clears the fields that belong to an "other" payment. */
  function resetOther() {
    setCategoryId('')
    setNewCategory('')
  }

  // --- Per-customer context: first period (0017) and prior grant -------------
  //
  // Asked ON SELECTION rather than carried on every search hit: answering it
  // costs history queries and a radcheck read per customer, which is a
  // per-row cost on a search and a one-off cost here. See
  // app/actions/payments.ts#loadPaymentContext.
  //
  // Both halves are null for almost everybody, and null while the lookup is in
  // flight, so the form shows ordinary pricing until it hears otherwise.
  // Picking a customer is an EVENT, so the lookup is fired from the handler
  // rather than from an effect watching the selection.
  function lookupContext(customer: SearchHit, monthsNow: number) {
    loadPaymentContext(customer.id)
      .then((context) => {
        // A response for a customer who is no longer selected is dropped. Read
        // in a callback, never during render.
        if (selectedIdRef.current !== customer.id) return
        setPriorGrant(context.grant)
        setOpenCharges(context.charges)
        setCalendar(context.calendar)
        setReconnectionFee(context.reconnectionFee)
        setCalendarMonths(context.calendarMonths)

        // A returning calendar-month customer: seed with this month recomputed
        // for the return, unless the cashier has already typed over the seed.
        const calendarNext = calendarSeed(customer, context.calendar, monthsNow, browserToday())
        if (calendarNext !== null) {
          const untouched = seedAmount(customer, monthsNow)
          setAmount((current) => (current === untouched ? calendarNext : current))
          setDebouncedAmount((current) => (current === untouched ? calendarNext : current))
        }
      })
      .catch(() => {
        // Leaves both null, which prices the payment the ordinary way. The
        // server decides for real on submit regardless.
      })
  }

  // The customer this form was opened on, if any. The amount starts seeded at
  // one month for them (see the useState above), so that is the seed compared
  // against. setState happens only in the callback, never in the effect body.
  useEffect(() => {
    const customer = initialCustomer
    if (!customer) return

    let live = true
    loadPaymentContext(customer.id)
      .then((context) => {
        if (!live) return
        setPriorGrant(context.grant)
        setOpenCharges(context.charges)
        setCalendar(context.calendar)
        setReconnectionFee(context.reconnectionFee)
        setCalendarMonths(context.calendarMonths)

        const calendarNext = calendarSeed(customer, context.calendar, 1, browserToday())
        if (calendarNext !== null) {
          const untouched = seedAmount(customer, 1)
          setAmount((current) => (current === untouched ? calendarNext : current))
          setDebouncedAmount((current) => (current === untouched ? calendarNext : current))
        }
      })
      .catch(() => {})

    return () => {
      live = false
    }
  }, [initialCustomer])

  function pick(hit: SearchHit) {
    const next = seedAmount(hit, months)
    setSelected(hit)
    // Cleared before the lookup so the previous customer’s context cannot sit
    // on screen against this one.
    selectedIdRef.current = hit.id
    setPriorGrant(null)
    setCalendar(null)
    setReconnectionFee(0)
    setCalendarMonths(false)
    setFeeTicked(true)
    setOpenCharges([])
    setChargePay({})
    lookupContext(hit, months)
    setAmount(next)
    // Seeded rather than debounced-into, so a preloaded short amount does not
    // sit for 600ms showing a prompt built from the previous customer.
    setDebouncedAmount(next)
    resetPartial()
    setTerm('')
    setHits([])
    setOpen(false)
    onCustomerChange?.(hit)
  }

  function chooseMonths(m: number) {
    setMonths(m)
    // Re-seeds the amount so the field matches what was just asked for. The
    // cashier may still type over it; the money is what gets priced.
    if (selected) {
      const next = calendarSeed(selected, calendar, m, paidOn) ?? seedAmount(selected, m)
      setAmount(next)
      setDebouncedAmount(next)
    }
  }

  /** Clears the customer and every field that belongs to their payment. */
  function clearCustomer() {
    setSelected(null)
    selectedIdRef.current = null
    setPriorGrant(null)
    setCalendar(null)
    setReconnectionFee(0)
    setCalendarMonths(false)
    setFeeTicked(true)
    setOpenCharges([])
    setChargePay({})
    setTerm('')
    setAmount('')
    setDebouncedAmount('')
    setMonths(1)
    setMethod('cash')
    setNotes('')
    resetPartial()
    resetOther()
    onCustomerChange?.(null)
  }

  // --- success state ---
  if (state?.ok && showSuccess) {
    return (
      <>
      {receiptFor ? (
        <ReceiptModal
          paymentId={receiptFor}
          subtitle={
            money(state.amount ?? 0) + ' from ' + (state.customerName ?? 'customer')
          }
          onClose={closeReceipt}
        />
      ) : null}
      <div className="rounded-xl border border-green-900/50 bg-green-950/20 p-8 text-center">
        <CheckCircle2 className="mx-auto h-16 w-16 text-green-400" aria-hidden />
        <p className="mt-4 text-lg font-semibold text-white">
          Payment of {symbol}
          {new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(state.amount ?? 0)}
          {' '}recorded for {state.customerName}
        </p>

        {/* A visit that paid one-off charges says where the money went, and
            what each charge still owes — the figures the cashier repeats to
            the customer. The service lines below are about service only. */}
        {state.oneOff && state.oneOff.length > 0 ? (
          <div className="mx-auto mt-2 max-w-md space-y-0.5 text-sm text-gray-300">
            {state.servicePaid ? <p>{money(state.servicePaid)} to service</p> : null}
            {state.oneOff.map((c, i) => (
              <p key={i}>
                {money(c.paid)} to {c.category}
                <span className={c.owing > 0 ? ' text-orange-400' : ' text-gray-500'}>
                  {c.owing > 0 ? ' · ' + money(c.owing) + ' still owing' : ' · paid off'}
                </span>
              </p>
            ))}
          </div>
        ) : null}

        {/* The payment always saved. Whether access moved is a separate fact,
            and is never implied. */}
        {state.networkExtended && state.newExpiryIso ? (
          <p className="mt-1 text-sm text-green-400">
            Access extended to {fmtDate(new Date(state.newExpiryIso))}
          </p>
        ) : null}

        {/* Bought no months: said in the same words the preview and the
            receipt use, so nobody reads a saved payment as an extension. */}
        {state.accessUnchanged ? (
          <p className="mt-1 text-sm text-amber-300">
            Access unchanged
            {state.newExpiryIso ? ': expiry stays ' + fmtDate(new Date(state.newExpiryIso)) : ''}
            {state.creditHeld ? '. ' + money(state.creditHeld) + ' held as credit' : ''}
          </p>
        ) : null}

        {/* A short payment leaves money owing, so the cashier is told the
            figure they need to repeat back to the customer. */}
        {state.carriedBalance ? (
          <p className="mt-1 text-sm text-orange-400">
            Outstanding balance of {money(state.carriedBalance)} carried to their next bill
          </p>
        ) : null}

        {state.warning ? (
          <div className="mx-auto mt-4 max-w-md rounded-lg border border-amber-800/60 bg-amber-950/40 px-4 py-3 text-left">
            <p className="flex gap-2 text-sm text-amber-300">
              <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              <span>{state.warning}</span>
            </p>
          </div>
        ) : null}

        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <button
            type="button"
            onClick={() => {
              setDismissed(state)
              clearCustomer()
            }}
            className="inline-flex min-h-11 items-center rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-blue-500 sm:min-h-0"
          >
            Record Another Payment
          </button>
          {state.customerId ? (
            <Link
              href={'/dashboard/customers/' + state.customerId}
              className="inline-flex min-h-11 items-center rounded-lg bg-gray-800 px-4 py-2.5 text-sm font-semibold text-gray-200 transition hover:bg-gray-700 sm:min-h-0"
            >
              View Customer
            </Link>
          ) : null}
          {/* The modal is dismissable, so the receipt has to stay reachable
              from the panel behind it. */}
          {state.paymentId ? (
            <button
              type="button"
              onClick={() => setReopenedReceipt(state.paymentId ?? null)}
              className="inline-flex min-h-11 items-center rounded-lg bg-gray-800 px-4 py-2.5 text-sm font-semibold text-gray-200 transition hover:bg-gray-700 sm:min-h-0"
            >
              View Receipt
            </button>
          ) : null}
        </div>
      </div>
      </>
    )
  }

  // -------------------------------------------------------------------------
  // Derived billing figures.
  //
  // Every one of these mirrors a calculation app/actions/payments.ts repeats
  // server side against the database. Nothing computed here is trusted on
  // submit — only the cashier's two decisions (how much, and which date) are.
  // -------------------------------------------------------------------------
  const today = new Date()

  // The customer's full monthly charge — their rate plus every active add-on.
  // No longer part of what is OWED; it prices the proportional-access maths.
  const monthlyCharge = selected ? selected.total_monthly : 0
  const carried = selected ? selected.carried_balance : 0

  // What is owed IS the carried balance. The bill run has already added this
  // month's charge to it, so adding one here would bill the same month twice —
  // see lib/billing.ts#amountDue. There is no first period (11 Oct 2026).
  // CALENDAR-MONTH PREPAID, A RETURNING CUSTOMER (migration 0028): this month is
  // recomputed for the return — its days so far plus the payment date to the
  // month's end — exactly as the server will write it (lib/prepaid-calendar.ts
  // #tillBreakdown). That figure replaces the carried balance as what is owed.
  const calendarReturning = Boolean(calendar?.returning) && selected !== null
  const returnYmd = paidOn
  const calendarBreakdown = calendarReturning && calendar && selected
    ? tillBreakdown({
        today: returnYmd,
        monthlyCharge,
        carriedBefore: carried,
        charges: calendar.monthCharges,
        disconnected: true,
        forwardMonths: 0,
        billedThrough: calendar.billedThrough,
      })
    : null
  // A new customer's first payment since provisioning is counted the same way
  // (app/actions/payments.ts#recordPayment).
  const calendarFirst = Boolean(calendar?.firstPayment) && selected !== null && !calendarReturning
  const calendarCounted = calendarReturning || calendarFirst
  // A month ahead is the full rate ROUNDED under this model.
  const monthUnit = calendarCounted ? round100(monthlyCharge) : monthlyCharge
  const owed = calendarBreakdown ? calendarBreakdown.due : carried
  const feeOffered = selected !== null && reconnectionFee > 0
  const feeAmount = feeOffered && feeTicked ? reconnectionFee : 0

  const due = computeAmountDue(owed)
  // What the dropdown is asking for, which is what the Amount field was seeded
  // with. Shown as "Amount due" whenever more than one month is selected.
  const askingFor = amountDueForMonths(owed, monthUnit, months)

  const paid = Number(debouncedAmount)

  // ONE-OFF CHARGES (migration 0025). With any on file the service amount may
  // be left at zero — the visit pays charges only — and then none of the
  // service questions below apply: nothing is short, and access does not move.
  // With none on file this is always true and the form behaves as it always did.
  const hasCharges = !isOther && openCharges.length > 0
  const chargeTotal = hasCharges
    ? openCharges.reduce((s, c) => {
        const v = Number(chargePay[c.id] || 0)
        return s + (Number.isFinite(v) && v > 0 ? v : 0)
      }, 0)
    : 0
  const serviceIncluded = !hasCharges || paid > 0

  const partial =
    serviceIncluded &&
    selected !== null && Number.isFinite(paid) && isPartialPayment(owed, paid)

  const currentExpiry = selected ? networkExpiry(selected) : null

  // The date the payment is being entered as, which is what the server names
  // the period from. Today until the cashier changes it; a payment backdated
  // across the bill day settles a different month, and the label has to say
  // the one the row will carry.
  const paidOnDate = parseYmd(paidOn) ?? today
  // Billed by calendar month: the company's bill day, as the engine uses;
  // otherwise the customer's own (app/actions/payments.ts#recordPayment).
  const model = calendarMonths
  const billDay = selected
    ? effectiveBillDay(model ? null : selected.bill_date, companyBillDate)
    : 1

  // The billed month this payment settles, or null when it settles none —
  // nothing carried means a prepayment, and a prepayment names no month. Under
  // the model it is the CALENDAR MONTH the charge covers. The server stamps the
  // payment row from the same function and the same balance.
  const billPeriod = selected ? billingPeriod(paidOnDate, billDay, carried, model) : null
  const billPeriodLabel = selected ? billingPeriodLabel(paidOnDate, billDay, carried, model) : null

  // ONE MONTH PER PERIOD. If the customer's last extending payment already
  // granted the month this one settles, the money settles the debt and the
  // expiry does not move — the same test, on the same row data, that the
  // server runs before it writes. Never for a first payment, whose period no
  // earlier payment can have granted.
  // THE EXPIRY RULE IN EFFECT, decided as the server decides it
  // (lib/payments/service-payment.ts): anniversary only for a customer set to it
  // whose company the prepaid calendar model does not apply to. `calendar` is
  // non-null exactly when the model applies (loadPaymentContext).
  // From Payment Date: months start on the day they pay (the server's rule).
  const fromPayment = selected?.expiry_mode === 'from_payment' && calendar === null
  const expiryRule: ExpiryRule =
    fromPayment || (selected?.expiry_rule === 'anniversary' && calendar === null) ? 'anniversary' : 'company'
  const anniversaryDay = fromPayment ? null : selected?.anniversary_day ?? null

  const periodGranted =
    selected !== null && !calendarCounted &&
    periodAlreadyGranted({
      periodStart: billPeriod?.start ?? null,
      carriedBefore: carried,
      // Under the model a prior grant is compared by the month its own payment
      // date settled, as the server does.
      grant: model && priorGrant
        ? { ...priorGrant, periodStart: calendarMonthSettled(priorGrant.paidOn, billDay) }
        : priorGrant,
    })

  // Where a guarded payment may COMPLETE the open month to, or null when there
  // is nothing to complete. Only a picked date leaves a month open; a Full
  // Period grant already ran to the cut-off, and a picked date past its
  // cut-off is a manager's decision that is left where it is.
  const completion =
    periodGranted && priorGrant && selected
      ? periodCompletion({
          grant: priorGrant,
          anchorThen: parseYmd(priorGrant.anchorThen),
          registryExpiry: currentExpiry,
          cutOffDay: selected.cut_off_date,
          rule: expiryRule,
          anniversaryDay,
        })
      : null

  // Priced off the MONEY, exactly as the server does it, so the preview and the
  // written expiry cannot disagree. monthsCovered: the answer can be ZERO —
  // nothing owed and less than a month's money, or a period that already has
  // its month — previewed below as access unchanged.
  const monthsBought =
    selected && Number.isFinite(paid)
      ? monthsCovered(owed, monthUnit, paid, periodGranted)
      : 1
  const creditAdded =
    selected && Number.isFinite(paid) ? prepaymentCredit(owed, paid) : 0

  // Where the cut-off walk starts: the registry expiry, or for a completion
  // the end of the month already paid for — that hop is not one this money
  // bought.
  const walkFrom = completion ?? currentExpiry

  // Full payment, and the "Full Period" branch of a short one, land on the
  // same date — the period the customer would have got had they paid in full.
  //
  // ZERO MONTHS MOVES NOTHING. serviceExpiry floors its months at 1, so the
  // branch is taken here rather than by passing it a zero it would ignore —
  // the same rule app/actions/payments.ts applies before it writes. A
  // completion is the one zero-month payment that moves, to the end of the
  // open month.
  //
  // A returning calendar-month customer lands on the cut-off day of the month
  // after the last month paid, as the server writes it; a first payment the
  // same, never short of the date provisioning gave.
  const calendarExpiryDate =
    calendarCounted && selected?.cut_off_date && monthsBought > 0
      ? parseYmd(laterYmd(
          calendarExpiry(returnYmd, monthsBought, selected.cut_off_date),
          calendarFirst && currentExpiry ? ymd(currentExpiry) : null
        ))
      : null
  const fullPeriodExpiry = selected
    ? monthsBought === 0
      ? walkFrom
      : calendarExpiryDate ?? renewalExpiry({
        // The company rule: cut_off_date, not bill_date — the bill day raises
        // the charge, the cut-off day ends access. Anchored on the registry
        // expiry so paying rolls the customer past the cut-off the bill was due
        // at. The anniversary rule anchors the same way (lib/billing.ts).
          rule: expiryRule,
          cutOffDay: selected.cut_off_date,
          anniversaryDay,
          currentExpiry: fromPayment ? null : walkFrom,
          from: today,
          months: monthsBought,
        })
    : null

  // Capped at the completion date when there is one: the suggestion for
  // finishing a month cannot lie past the end of that month.
  const proportional = selected
    ? capAt(
        proportionalDate({
          amountPaid: paid,
          monthlyCharge,
          currentExpiry,
          from: today,
        }),
        completion
      )
    : null

  const proportionalYmd = proportional ? ymd(proportional) : ''
  const accessDate = dateTouched && pickedDate ? pickedDate : proportionalYmd

  // Always what is owed less what was handed over, whatever date the cashier
  // picks. The date decides access; it never changes what is owed.
  const outstanding = selected ? outstandingBalance(owed, paid) : 0

  // The short-payment choice is offered when there is a choice to make. A
  // guarded payment with nothing to complete has none: both options leave the
  // expiry where it is, so the till says so once, in the amber block below,
  // and asks nothing.
  const offerDecision = partial && !(periodGranted && !completion)

  const dateChosen = offerDecision && accessChoice === 'date_selected'
  // ISO dates compare correctly as strings, so no parsing is needed here.
  const beyondProportional = Boolean(
    dateChosen && accessDate && proportionalYmd && accessDate > proportionalYmd
  )
  // The second picker is bounded at the end of the month it is completing;
  // the server refuses a later date. The first picker stays unbounded.
  const completionYmd = completion ? ymd(completion) : ''
  const beyondCompletion = Boolean(dateChosen && completionYmd && accessDate > completionYmd)

  const newExpiry = dateChosen ? parseYmd(accessDate) : fullPeriodExpiry

  // The money bought no months, so the preview must say so BEFORE the cashier
  // commits: the expiry stays where it is and the money is held as credit or
  // settles the debt. A payment of nothing is not this — there is nothing to
  // hold. Nor is a completion, which moves the expiry.
  const accessUnchanged =
    selected !== null && monthsBought === 0 && !completion && paid > 0

  return (
    <form action={formAction} className="space-y-4">
      {state && !state.ok ? (
        <p role="alert" className="rounded-lg border border-red-900/60 bg-red-950/50 px-3 py-2 text-sm text-red-300">
          {state.error}
        </p>
      ) : null}

      {/* ---------------- Payment type ----------------
          Only rendered once migration 0013 is applied. Without it the form is
          exactly what it was before: a service payment, with no toggle. */}
      {otherPaymentsAvailable ? (
        <section className="rounded-xl border border-gray-800 bg-gray-900 p-4 sm:p-5">
          <fieldset>
            <legend className="mb-3 text-sm font-semibold text-white">Payment Type</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              <KindOption
                id="kind-service"
                checked={!isOther}
                onSelect={() => setKind('service')}
                title="Service"
                hint="Monthly internet service"
              />
              <KindOption
                id="kind-other"
                checked={isOther}
                onSelect={() => {
                  setKind('other')
                  // The amount was seeded from the customer's monthly charge,
                  // which has nothing to do with a one-off fee. Clearing it
                  // stops the cashier accepting a service figure by reflex.
                  setAmount('')
                  setDebouncedAmount('')
                  resetPartial()
                }}
                title="Other"
                hint="Installation, hardware, fees"
              />
            </div>
          </fieldset>
        </section>
      ) : null}

      {/* ---------------- Customer ---------------- */}
      <section className="rounded-xl border border-gray-800 bg-gray-900 p-4 sm:p-5">
        <h2 className="mb-3 text-sm font-semibold text-white">Customer</h2>

        {/* Hidden once a customer is picked: the card below then reads as a
            summary of the payment being taken, and Clear is how you change
            who it is for. */}
        <div className={selected ? 'hidden' : ''}>
          <label
            htmlFor="payment-search"
            className="mb-1.5 block text-xs font-medium text-gray-400"
          >
            Customer Lookup
          </label>
        </div>

        <div ref={wrapRef} className={'relative' + (selected ? ' hidden' : '')}>
          {searching ? (
            <Loader2 className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 animate-spin text-blue-600" aria-hidden />
          ) : (
            <Search className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-gray-500" aria-hidden />
          )}
          <input
            id="payment-search"
            {...SEARCH_INPUT_PROPS}
            value={term}
            onChange={(e) => setTerm(e.target.value)}
            onFocus={() => visibleHits.length > 0 && setOpen(true)}
            placeholder="Search by name, phone, address, MAC or #id..."
            className={SEARCH_INPUT_CLASS_LG}
          />

          {open && visibleHits.length > 0 ? (
            <div className="absolute left-0 right-0 top-14 z-50 overflow-hidden rounded-lg bg-gray-800 shadow-xl ring-1 ring-black/40">
              <ul className="max-h-80 overflow-y-auto">
                {visibleHits.map((r) => (
                  <li key={r.id}>
                    <button
                      type="button"
                      onClick={() => pick(r)}
                      className="flex min-h-14 w-full items-center gap-3 px-4 py-3 text-left transition hover:bg-gray-700 active:bg-gray-700 sm:min-h-0 sm:py-2.5"
                    >
                      <span className={'h-2 w-2 shrink-0 rounded-full ' + DOTS[r.status]} aria-hidden />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-semibold text-white">
                          {[r.first_name, r.last_name].filter(Boolean).join(' ')}
                        </span>
                        {/* Address is shown because the search matches on it —
                            a hit returned for a district name has to say which
                            district, or the cashier cannot tell two customers
                            of the same name apart. */}
                        <span className="block truncate text-xs text-gray-400">
                          {[r.phone, r.address].filter(Boolean).join(' · ') || 'No phone or address'}
                        </span>
                        {/* On a phone the expiry sits under the name rather
                            than beside it: a badge AND a date on the right
                            left a 390px row about 150px for the name, and
                            "Christopher Thompson-Williams" became "Christoph…". */}
                        <span className="block text-xs text-gray-500 sm:hidden">
                          Expires {networkExpiryLabel(r)}
                        </span>
                      </span>
                      <StatusBadge status={r.status} />
                      <span className="hidden shrink-0 text-xs text-gray-400 sm:inline">
                        {/* Registry expiry, matching the card and detail page.
                            expires_at is billing-derived and never shown. */}
                        {networkExpiryLabel(r)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>

        {selected ? (
          <div className="rounded-lg bg-gray-800 p-4">
            <input type="hidden" name="customer_id" value={selected.id} />

            {/* Clear is in the flow beside the name, not pinned to the corner:
                pinned, it sat on top of a long name at phone width, and the
                name's right padding that kept it clear was 64px the name
                needed. A flex row gives each its own space at every width. */}
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                {/* Name leads the card so the cashier can confirm who they are
                    serving at a glance; the expiry they are about to change
                    sits directly under it. Both come from the registry, never
                    from the billing dates. */}
                <p className="text-2xl font-bold tracking-tight text-white">
                  {[selected.first_name, selected.last_name].filter(Boolean).join(' ')}
                </p>

                {/* An "other" payment moves no expiry, so the date the customer
                    currently holds is not part of the transaction and showing
                    it would invite the cashier to think it will change. */}
                {isOther ? null : (
                  <p className="mt-1 text-xs text-gray-400">
                    Current Expiry:{' '}
                    <span className="font-medium text-gray-200">
                      {networkExpiryLabel(selected)}
                    </span>
                  </p>
                )}
              </div>

              <button
                type="button"
                onClick={clearCustomer}
                aria-label="Clear selected customer"
                className="inline-flex min-h-11 shrink-0 items-center gap-1 rounded-md bg-gray-700 px-3 text-xs font-semibold text-gray-300 transition hover:bg-gray-600 active:bg-gray-600 sm:min-h-0 sm:px-2 sm:py-1 sm:text-[11px]"
              >
                <X className="h-3.5 w-3.5 sm:h-3 sm:w-3" aria-hidden />
                Clear
              </button>
            </div>

            <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-gray-400">
              <span>{selected.phone ?? 'No phone'}</span>
              <span className="text-gray-700">|</span>
              <StatusBadge status={selected.status} />
              {false ? (
                <>
                  <span className="text-gray-700">|</span>
                  <span className="rounded bg-purple-500/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-purple-300">
                    Postpaid
                  </span>
                </>
              ) : null}
            </div>

            {/* Everything below this point on the card is billing: the plan
                and add-ons that make up the monthly charge, and the amount due
                built from them. None of it describes an "other" payment, which
                settles a one-off fee and nothing on the account. */}
            {isOther ? null : (
              <>
                <div className="my-3 border-t border-gray-700" />

                <dl className="space-y-1.5 text-sm">
                  <Line
                    label="Service Plan"
                    value={selected.service_plan ? selected.service_plan.name : 'No plan'}
                  />
                  {/* Add-ons are itemised because they are part of the amount due;
                      dropping them would leave the total unexplainable. */}
                  {selected.addons.map((a) => (
                    <Line key={a.id} label={a.name} value={money(a.price) + '/mo'} muted />
                  ))}
                </dl>

                <div className="my-3 border-t border-gray-700" />

                <dl className="space-y-1.5 text-sm">
                  {/* Calendar-month prepaid, a returning customer (0028): one
                      line per month with its days, then whole months ahead —
                      the same lines the receipt prints. */}
                  {calendarBreakdown ? (
                    <>
                      {[
                        ...calendarBreakdown.lines,
                        ...forwardLines(returnYmd, Math.max(0, months - 1), monthlyCharge),
                      ].map((l, i) => (
                        <Line
                          key={l.kind + l.month + i}
                          label={
                            l.label +
                            (l.days !== null
                              ? ' (' + l.days + ' day' + (l.days === 1 ? '' : 's') + ')'
                              : l.kind === 'forward' ? ' (full month)' : '')
                          }
                          value={money(l.amount)}
                        />
                      ))}
                    </>
                  ) : null}
                  <Line
                    label={months > 1 ? 'Amount Due (' + months + ' months)' : 'Amount Due'}
                    value={money(months > 1 ? askingFor : due)}
                    emphasis
                  />
                  {/* The reconnection fee: offered only to a customer whose
                      service has ended, prepaid or postpaid; ticked by default,
                      never part of their balance. Unticked, nothing is posted
                      and the server logs it as waived. */}
                  {feeOffered ? (
                    <>
                      <label className="flex min-h-11 cursor-pointer items-start justify-between gap-3 rounded-lg border border-blue-900/60 bg-blue-950/30 px-3 py-2.5 sm:min-h-0 sm:py-2">
                        <span className="text-xs text-blue-200/90">
                          Reconnection fee
                          <span className="mt-0.5 block text-[11px] text-blue-200/60">
                            Taken with this payment as a one-off. Untick to leave it off.
                          </span>
                        </span>
                        <span className="flex shrink-0 items-center gap-2">
                          <span className="font-mono text-sm text-blue-100">
                            {money(reconnectionFee)}
                          </span>
                          <input
                            type="checkbox"
                            name="reconnection_fee"
                            value="1"
                            checked={feeTicked}
                            onChange={(e) => setFeeTicked(e.target.checked)}
                            className="h-5 w-5 accent-blue-500 sm:h-4 sm:w-4"
                          />
                        </span>
                      </label>
                      {feeAmount > 0 ? (
                        <Line
                          label="Total to Collect"
                          value={money((months > 1 ? askingFor : due) + feeAmount)}
                          emphasis
                        />
                      ) : null}
                    </>
                  ) : null}
                  {/* Shown whenever anything is carried, so the customer is never
                      asked for a figure larger than their plan without being told
                      where the difference came from. */}
                  {billPeriodLabel ? (
                    <p className="text-right text-xs text-gray-500">
                      {'Billed ' + billPeriodLabel}
                    </p>
                  ) : null}
                  {/* Prepayment is money collected, not a discount — it is shown
                      as its own line so nobody reads it as one. */}
                  {creditAdded > 0 ? (
                    <Line label="Account Credit" value={'+ ' + money(creditAdded)} />
                  ) : null}
                  <Line
                    label="Current Balance"
                    value={money(carried)}
                    tone={carried > 0 ? 'text-orange-400' : undefined}
                  />
                </dl>

                {/* Owed separately: none of it is in the balance above, and
                    none of it decides access. */}
                {hasCharges ? (
                  <>
                    <div className="my-3 border-t border-gray-700" />
                    <dl className="space-y-1.5 text-sm">
                      {openCharges.map((c) => (
                        <Line
                          key={c.id}
                          label={c.category + ' (one-off)'}
                          value={money(c.outstanding)}
                          tone="text-orange-400"
                        />
                      ))}
                    </dl>
                  </>
                ) : null}
              </>
            )}

            {/* Warned before the payment is taken, not after: the cashier can
                tell the customer what will and will not happen up front. The
                server re-checks and repeats this on the receipt. */}
            {!isOther && !canExtend(selected.status) ? (
              <div className="mt-3 rounded-lg border border-amber-800/60 bg-amber-950/40 px-3 py-2.5">
                <p className="flex gap-2 text-xs leading-snug text-amber-300">
                  <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                  <span>
                    {selected.status === 'unknown'
                      ? 'The network could not be reached, so access may not be extended by this payment.'
                      : 'This customer is not activated on the network. Payment will be recorded but internet access will not be extended until the customer is provisioned.'}
                  </span>
                </p>
              </div>
            ) : null}
          </div>
        ) : (
          <p className="mt-3 text-xs text-gray-600">Search and select a customer to continue.</p>
        )}
      </section>

      {/* ---------------- Payment ---------------- */}
      {selected ? (
        <section className="rounded-xl border border-gray-800 bg-gray-900 p-4 sm:p-5">
          <h2 className="mb-4 text-sm font-semibold text-white">Payment Details</h2>

          {/* ---------------- Other payment ----------------
              Purpose, amount, method, date, notes. No months, no expiry
              preview, no partial-payment prompt and no amount due: an "other"
              payment does not settle a bill, so none of those questions
              apply to it. */}
          {isOther ? (
            <div className="space-y-4">
              <input type="hidden" name="payment_kind" value="other" />

              <div className="space-y-1.5">
                <label
                  htmlFor="payment_category_id"
                  className="block text-xs font-medium text-gray-400"
                >
                  Purpose
                </label>
                <select
                  id="payment_category_id"
                  name="payment_category_id"
                  required
                  value={categoryId}
                  onChange={(e) => setCategoryId(e.target.value)}
                  className={inputBase + (errors.payment_category_id ? inputBad : inputOk)}
                >
                  <option value="">Select a purpose…</option>
                  {paymentCategories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                  {/* Always last, so the list of real purposes reads as a list
                      and the way to extend it sits at the end of it. */}
                  <option value={NEW_CATEGORY}>+ Add new category</option>
                </select>
                {errors.payment_category_id ? (
                  <p role="alert" className="text-xs text-red-400">
                    {errors.payment_category_id}
                  </p>
                ) : null}

                {/* Revealed inline rather than in a dialog: the cashier is
                    mid-transaction with a customer waiting, and a category is
                    one short field. It is saved with the payment. */}
                {categoryId === NEW_CATEGORY ? (
                  <div className="space-y-1.5 pt-1.5">
                    <label
                      htmlFor="new_payment_category"
                      className="block text-xs font-medium text-gray-400"
                    >
                      New category name
                    </label>
                    <input
                      id="new_payment_category"
                      name="new_payment_category"
                      type="text"
                      required
                      autoFocus
                      maxLength={CATEGORY_NAME_MAX}
                      value={newCategory}
                      onChange={(e) => setNewCategory(e.target.value)}
                      placeholder="e.g. Installation"
                      className={
                        inputBase + (errors.new_payment_category ? inputBad : inputOk)
                      }
                    />
                    <p className="text-right text-xs text-gray-500 tabular-nums">
                      {newCategory.length}/{CATEGORY_NAME_MAX}
                    </p>
                    {errors.new_payment_category ? (
                      <p role="alert" className="text-xs text-red-400">
                        {errors.new_payment_category}
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </div>

              {/* The same loud amount control the service form uses — it is the
                  figure the cashier and the customer both check. */}
              <div className="space-y-1.5">
                <label
                  htmlFor="amount"
                  className="block text-xs font-semibold uppercase tracking-wider text-gray-400"
                >
                  Amount
                </label>
                <div className="relative">
                  <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-xl font-semibold text-gray-500">
                    {symbol}
                  </span>
                  <input
                    id="amount"
                    name="amount"
                    type="number"
                    // Whole units, so the digit keypad — not the full keyboard
                    // a phone shows for type="number" — opens under the thumb.
                    inputMode="numeric"
                    min="1"
                    step="1"
                    required
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    className={
                      'w-full rounded-xl border-2 bg-gray-950 py-3 pl-14 pr-4 text-2xl font-bold tabular-nums text-white outline-none transition focus:ring-4 ' +
                      (errors.amount
                        ? 'border-red-700 focus:border-red-500 focus:ring-red-500/20'
                        : 'border-gray-700 focus:border-blue-500 focus:ring-blue-500/20')
                    }
                  />
                </div>
                {errors.amount ? (
                  <p role="alert" className="text-xs text-red-400">{errors.amount}</p>
                ) : null}
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label
                    htmlFor="payment_method"
                    className="block text-xs font-medium text-gray-400"
                  >
                    Method
                  </label>
                  <select
                    id="payment_method"
                    name="payment_method"
                    value={method}
                    onChange={(e) => setMethod(e.target.value as PaymentMethod)}
                    className={inputBase + inputOk}
                  >
                    {PAYMENT_METHODS.map((m) => (
                      <option key={m} value={m}>{PAYMENT_METHOD_LABELS[m]}</option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="paid_on" className="block text-xs font-medium text-gray-400">
                    Date
                  </label>
                  <input
                    id="paid_on"
                    name="paid_on"
                    type="date"
                    value={paidOn}
                    max={todayYmd || undefined}
                    onChange={(e) => setPaidOn(e.target.value)}
                    className={
                      inputBase + (errors.paid_on ? inputBad : inputOk) + ' [color-scheme:dark]'
                    }
                  />
                  {errors.paid_on ? (
                    <p role="alert" className="text-xs text-red-400">{errors.paid_on}</p>
                  ) : null}
                  <BackdateNotice
                    paidOn={paidOn}
                    today={todayYmd}
                    periodLabel={billPeriodLabel}
                  />
                </div>

                {/* The number the other side of the payment knows it by, so a
                    line on a bank statement can be tied back to this payment.
                    Cash has none, and the column may not exist yet (0044). */}
                {referenceLabel && hasReference ? (
                  <div className="space-y-1.5 sm:col-span-2">
                    <label htmlFor="reference" className="block text-xs font-medium text-gray-400">
                      {referenceLabel} <span className="text-gray-500">(optional)</span>
                    </label>
                    <input
                      id="reference"
                      name="reference"
                      type="text"
                      autoComplete="off"
                      maxLength={PAYMENT_REFERENCE_MAX}
                      placeholder="From the customer's receipt"
                      className={inputBase + inputOk}
                    />
                  </div>
                ) : null}
              </div>

              <div className="space-y-1.5">
                <label htmlFor="notes" className="block text-xs font-medium text-gray-400">
                  Notes {method === 'other' ? '(required)' : '(optional)'}
                </label>
                <textarea
                  id="notes"
                  name="notes"
                  rows={2}
                  required={method === 'other'}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder={
                    method === 'other'
                      ? 'Describe the payment method…'
                      : 'Anything worth recording about this payment…'
                  }
                  className={inputBase + (errors.notes ? inputBad : inputOk)}
                />
                {errors.notes ? (
                  <p role="alert" className="text-xs text-red-400">{errors.notes}</p>
                ) : null}
              </div>
            </div>
          ) : (
          <>
          <div className="grid gap-4 sm:grid-cols-2">
            {/* Applies to EVERY customer — there is one billing model, so
                there is no type to gate this on. One month collects the
                balance; more than one is prepayment, and the excess becomes
                account credit that later bill runs draw down. With nothing
                owed there is no balance month, so every month picked is a
                charge paid forward — one month asks for one charge.

                The dropdown seeds the amount. It does not decide what the
                customer gets: the server prices access off the money actually
                taken (lib/billing.ts#monthsCovered), so editing the amount
                down after picking 3 months buys fewer months, not three. */}
            <div className="space-y-1.5">
              <label htmlFor="months_paid" className="block text-xs font-medium text-gray-400">
                Months to pay
              </label>
              <select
                id="months_paid"
                name="months_paid"
                value={months}
                onChange={(e) => chooseMonths(Number(e.target.value))}
                className={inputBase + inputOk}
              >
                {PREPAY_MONTH_OPTIONS.map((m) => (
                  <option key={m} value={m}>
                    {m} {m === 1 ? 'month' : 'months'}
                  </option>
                ))}
              </select>
              {/* Months paid forward = months picked less the one the balance
                  settles, which is none when nothing is owed. The caption
                  tracks lib/billing.ts#amountDueForMonths so it never claims
                  a prepaid month the seed did not ask for. */}
              {selected && months - (owed > 0 ? 1 : 0) > 0 ? (
                <p className="text-[11px] text-gray-600">
                  {owed > 0 ? money(owed) + ' owed + ' : 'Nothing owed. '}
                  {months - (owed > 0 ? 1 : 0)}&times; {money(monthlyCharge)} prepaid
                </p>
              ) : null}
            </div>

            <div className="space-y-1.5">
              <label htmlFor="payment_method" className="block text-xs font-medium text-gray-400">
                Payment Method
              </label>
              <select
                id="payment_method"
                name="payment_method"
                value={method}
                onChange={(e) => setMethod(e.target.value as PaymentMethod)}
                className={inputBase + inputOk}
              >
                {PAYMENT_METHODS.map((m) => (
                  <option key={m} value={m}>{PAYMENT_METHOD_LABELS[m]}</option>
                ))}
              </select>

              {/* The number the other side of the payment knows it by, so a
                  line on a bank statement can be tied back to this payment.
                  Under the method select and not beside it, for the same
                  reason the note below is: a field that belongs to one method
                  belongs under the control that chose it. Cash has no
                  reference, and the column may not exist yet (0044). */}
              {referenceLabel && hasReference ? (
                <div className="space-y-1.5 pt-1.5">
                  <label htmlFor="reference" className="block text-xs font-medium text-gray-400">
                    {referenceLabel} <span className="text-gray-500">(optional)</span>
                  </label>
                  <input
                    id="reference"
                    name="reference"
                    type="text"
                    autoComplete="off"
                    maxLength={PAYMENT_REFERENCE_MAX}
                    placeholder="From the customer's receipt"
                    className={inputBase + inputOk}
                  />
                </div>
              ) : null}

              {/* "Other" says nothing on its own, so the note becomes the
                  record of what actually happened — and is required. Shown
                  here rather than as a permanent field so the form stays
                  short for the 99% of payments that are cash or card. */}
              {method === 'other' ? (
                <div className="space-y-1.5 pt-1.5">
                  <label htmlFor="notes" className="block text-xs font-medium text-gray-400">
                    Notes (required)
                  </label>
                  <textarea
                    id="notes"
                    name="notes"
                    rows={2}
                    required
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Describe the payment method…"
                    className={inputBase + (errors.notes ? inputBad : inputOk)}
                  />
                  {errors.notes ? (
                    <p role="alert" className="text-xs text-red-400">{errors.notes}</p>
                  ) : null}
                </div>
              ) : null}
            </div>

            {/* The date the money was taken, which is not always the day it
                is entered. Defaults to today and cannot be set forward. There
                is still no agent field: a payment is attributed to whoever is
                signed in and that is not restatable at the till. */}
            <div className="space-y-1.5 sm:col-span-2">
              <label htmlFor="paid_on" className="block text-xs font-medium text-gray-400">
                Date
              </label>
              <input
                id="paid_on"
                name="paid_on"
                type="date"
                value={paidOn}
                max={todayYmd || undefined}
                onChange={(e) => setPaidOn(e.target.value)}
                className={inputBase + (errors.paid_on ? inputBad : inputOk) + ' [color-scheme:dark]'}
              />
              {errors.paid_on ? (
                <p role="alert" className="text-xs text-red-400">{errors.paid_on}</p>
              ) : null}
              <BackdateNotice
                paidOn={paidOn}
                today={todayYmd}
                periodLabel={billPeriodLabel}
              />
            </div>

            {/* The amount is the figure the cashier and the customer both
                check, so it is deliberately the loudest control on the form. */}
            <div className="space-y-1.5 sm:col-span-2">
              <label
                htmlFor="amount"
                className="block text-xs font-semibold uppercase tracking-wider text-gray-400"
              >
                {hasCharges ? 'Service Amount' : 'Amount'}
              </label>
              <div className="relative">
                <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-xl font-semibold text-gray-500">
                  {symbol}
                </span>
                <input
                  id="amount"
                  name="amount"
                  type="number"
                  // Same as the "other" amount above: digit keypad on a phone.
                  inputMode="numeric"
                  // Zero is allowed only when there are charges to pay
                  // instead; the server applies the same rule.
                  min={hasCharges ? '0' : '1'}
                  step="1"
                  required={!hasCharges}
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  aria-describedby={partial ? 'partial-payment' : undefined}
                  className={
                    'w-full rounded-xl border-2 bg-gray-950 py-3 pl-14 pr-4 text-2xl font-bold tabular-nums text-white outline-none transition focus:ring-4 ' +
                    (errors.amount
                      ? 'border-red-700 focus:border-red-500 focus:ring-red-500/20'
                      : 'border-gray-700 focus:border-blue-500 focus:ring-blue-500/20')
                  }
                />
              </div>
              {errors.amount ? (
                <p role="alert" className="text-xs text-red-400">{errors.amount}</p>
              ) : null}
            </div>
          </div>

          {/* ---------------- One-off charges ----------------
              Owed separately from service (migration 0025). Each open charge
              gets its own amount; the service amount above is for service
              only. Paying a charge moves nothing on the service balance and
              no expiry — the preview below is about the service amount alone.
              One visit, one receipt, whatever is paid here. */}
          {hasCharges ? (
            <div className="mt-4 rounded-lg border border-gray-700 bg-gray-800/50 p-4">
              <p className="text-sm font-semibold text-white">One-off charges</p>
              <p className="mt-0.5 text-xs text-gray-500">
                Separate from service. Leave at 0 to pay none.
              </p>

              <div className="mt-3 space-y-3">
                {openCharges.map((c) => {
                  const field = 'charge_amount_' + c.id
                  const value = chargePay[c.id] ?? ''
                  const over = Number(value) > c.outstanding
                  return (
                    <div key={c.id} className="space-y-1">
                      <div className="flex items-baseline justify-between gap-3">
                        <label htmlFor={field} className="text-sm text-gray-200">
                          {c.category}
                        </label>
                        <span className="text-xs text-gray-400">
                          owes <span className="font-medium text-orange-400">{money(c.outstanding)}</span>
                        </span>
                      </div>
                      {c.note ? <p className="text-[11px] text-gray-500">{c.note}</p> : null}
                      <div className="flex gap-2">
                        <input
                          id={field}
                          name={field}
                          type="number"
                          inputMode="decimal"
                          min="0"
                          max={c.outstanding}
                          step="0.01"
                          value={value}
                          placeholder="0"
                          onChange={(e) =>
                            setChargePay((prev) => ({ ...prev, [c.id]: e.target.value }))
                          }
                          className={inputBase + (over || errors[field] ? inputBad : inputOk)}
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setChargePay((prev) => ({ ...prev, [c.id]: String(c.outstanding) }))
                          }
                          className="inline-flex min-h-11 shrink-0 items-center rounded-lg bg-gray-700 px-3 text-xs font-semibold text-gray-200 transition hover:bg-gray-600 sm:min-h-0"
                        >
                          Pay in full
                        </button>
                      </div>
                      {over ? (
                        <p role="alert" className="text-xs text-red-400">
                          Only {money(c.outstanding)} is owed on this charge.
                        </p>
                      ) : errors[field] ? (
                        <p role="alert" className="text-xs text-red-400">{errors[field]}</p>
                      ) : null}
                    </div>
                  )
                })}
              </div>

              {/* What the cashier asks for in total, split so the customer
                  can see what goes where. */}
              <dl className="mt-3 space-y-1 border-t border-gray-700 pt-3 text-sm">
                <Line label="Service" value={money(Number.isFinite(Number(amount)) ? Number(amount) || 0 : 0)} muted />
                <Line label="One-off charges" value={money(chargeTotal)} muted />
                <Line
                  label="Total to collect"
                  value={money((Number(amount) || 0) + chargeTotal)}
                  emphasis
                />
              </dl>
            </div>
          ) : null}

          {/* ---------------- Partial payment ----------------
              No button opens this. Anything short of the amount due is a
              partial payment whether or not the cashier says so, and the
              decision about access has to be made before the money is taken —
              so the prompt appears on its own as soon as typing stops.

              Not offered when the period already has its month and there is
              nothing to complete: both choices would leave the expiry where it
              is, and the amber block below says so instead. */}
          {offerDecision ? (
            <div
              id="partial-payment"
              className="mt-4 rounded-lg border border-amber-800/60 bg-amber-950/30 p-4"
            >
              <input type="hidden" name="access_decision" value={accessChoice} />
              {dateChosen ? (
                <input type="hidden" name="access_date" value={accessDate} />
              ) : null}

              <p className="flex items-center gap-2 text-sm font-semibold text-amber-300">
                <TriangleAlert className="h-4 w-4 shrink-0" aria-hidden />
                Partial payment
              </p>
              <p className="mt-0.5 text-xs text-amber-300/80">
                {money(paid)} of {money(due)} due
              </p>

              <fieldset className="mt-3">
                <legend className="text-xs font-medium text-gray-300">
                  {completion
                    ? 'This completes the month already granted, which ends ' +
                      fmtDate(completion) + '.'
                    : 'How would you like to handle access?'}
                </legend>

                <div className="mt-2 space-y-2">
                  <AccessOption
                    id="access-full"
                    value="full_period"
                    checked={accessChoice === 'full_period'}
                    onSelect={() => setAccessChoice('full_period')}
                    title="Full Period"
                  >
                    <p className="text-xs text-gray-400">
                      Expiry:{' '}
                      <span className="font-medium text-gray-200">
                        {fullPeriodExpiry ? fmtDate(fullPeriodExpiry) : '—'}
                      </span>
                    </p>
                    <p className="text-xs text-gray-400">
                      Outstanding:{' '}
                      <span className="font-medium text-orange-400">{money(outstanding)}</span>
                    </p>
                  </AccessOption>

                  <AccessOption
                    id="access-date"
                    value="date_selected"
                    checked={accessChoice === 'date_selected'}
                    onSelect={() => setAccessChoice('date_selected')}
                    title="Select Date"
                  >
                    <input
                      type="date"
                      aria-label="Access granted until"
                      value={accessDate}
                      onChange={(e) => {
                        setPickedDate(e.target.value)
                        setDateTouched(true)
                        setAccessChoice('date_selected')
                      }}
                      // Deliberately unbounded on a FIRST short payment: the
                      // cashier may need to honour an arrangement the
                      // arithmetic does not know about, and the amber note
                      // below flags an over-generous date rather than
                      // preventing it. BOUNDED WHEN COMPLETING a month an
                      // earlier payment started: past its cut-off is the next
                      // month, which this money did not buy, and the server
                      // refuses it.
                      max={completionYmd || undefined}
                      className={inputBase + (beyondCompletion ? inputBad : inputOk) + ' [color-scheme:dark]'}
                    />
                    <p className="text-xs text-gray-400">
                      Suggested:{' '}
                      <span className="font-medium text-gray-200">
                        {proportional ? fmtDate(proportional) : '—'}
                      </span>
                    </p>
                    {beyondCompletion && completion ? (
                      <p role="alert" className="text-xs text-red-400">
                        The month being completed ends {fmtDate(completion)}. A later
                        date would start a new month.
                      </p>
                    ) : null}
                    {errors.access_date ? (
                      <p role="alert" className="text-xs text-red-400">{errors.access_date}</p>
                    ) : null}
                    <p className="text-xs text-gray-400">
                      Outstanding:{' '}
                      <span className="font-medium text-orange-400">{money(outstanding)}</span>
                    </p>
                  </AccessOption>
                </div>
              </fieldset>
            </div>
          ) : null}

          {/* ---------------- New expiry preview ---------------- */}
          {accessUnchanged ? (
            // Amber, not green: the cashier is about to take money that moves
            // no expiry, and has to be able to say so to the customer before
            // committing. The words here are the words on the receipt.
            <div className="mt-4 rounded-lg border border-amber-800/60 bg-amber-950/30 px-3 py-2.5">
              <p className="flex items-center gap-2 text-sm font-semibold text-amber-300">
                <TriangleAlert className="h-4 w-4 shrink-0" aria-hidden />
                Access unchanged
                {currentExpiry ? ': expiry stays ' + fmtDate(currentExpiry) : ''}
              </p>
              {periodGranted && priorGrant ? (
                // The period already has its month from an earlier payment.
                // This one settles the debt; it does not buy the month twice.
                <p className="mt-0.5 text-xs text-amber-300/80">
                  {billPeriodLabel ? billPeriodLabel + ' already' : 'This period already'} has
                  its month from the payment on{' '}
                  {parseYmd(priorGrant.paidOn) ? fmtDate(parseYmd(priorGrant.paidOn) as Date) : priorGrant.paidOn}.
                  This payment settles the balance
                  {outstanding > 0 ? '; ' + money(outstanding) + ' is still owed' : ''}
                  {creditAdded > 0 ? '; ' + money(creditAdded) + ' held as credit' : ''}.
                </p>
              ) : (
                <p className="mt-0.5 text-xs text-amber-300/80">
                  {money(creditAdded)} held as credit against the next bill.
                  Less than one month&apos;s charge ({money(monthlyCharge)}) buys no access.
                </p>
              )}
            </div>
          ) : newExpiry && serviceIncluded ? (
            <div className="mt-4 rounded-lg border border-green-900/50 bg-green-950/20 px-3 py-2.5">
              <p className="text-sm font-semibold text-green-400">
                {dateChosen ? 'Access granted until: ' : 'New expiry will be: '}
                {fmtDate(newExpiry)}
              </p>
              {/* The rule that landed it, in words the cashier can say to the
                  customer. Not for a picked date or a completion, which no
                  rule chose. */}
              {!dateChosen && !(completion && monthsBought === 0) ? (
                <p className="mt-0.5 text-xs text-gray-400">
                  {calendarCounted
                    ? 'Calendar month: runs to the cut-off day after the last month paid'
                    : expiryRule === 'anniversary'
                      ? 'Anniversary: same day next month as the payment' +
                        (currentExpiry && ymd(currentExpiry) > ymd(today)
                          ? ', counted from the current expiry'
                          : '')
                      : selected?.cut_off_date
                        ? 'Cut-off day ' + selected.cut_off_date
                        : 'One month on'}
                </p>
              ) : null}

              {completion && monthsBought === 0 ? (
                <p className="mt-0.5 text-xs text-gray-400">
                  Completes the month granted by the payment on{' '}
                  {parseYmd(priorGrant?.paidOn ?? '')
                    ? fmtDate(parseYmd(priorGrant?.paidOn ?? '') as Date)
                    : priorGrant?.paidOn}
                  {partial ? '. Outstanding balance: ' + money(outstanding) : ''}
                </p>
              ) : partial ? (
                <p className="mt-0.5 text-xs text-gray-400">
                  Outstanding balance: {money(outstanding)}
                  {accessChoice === 'full_period' ? ' carried to next bill' : ''}
                </p>
              ) : billPeriodLabel ? (
                <p className="mt-0.5 text-xs text-gray-400">
                  Bill period: {billPeriodLabel}
                </p>
              ) : null}

              {/* Not an error — the cashier may have good reason — but it is
                  access the payment did not cover, so it is never silent. */}
              {beyondProportional ? (
                <p className="mt-2 flex gap-1.5 text-xs text-amber-400">
                  <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                  <span>Date exceeds proportional period</span>
                </p>
              ) : null}
            </div>
          ) : null}

          </>
          )}

          <div className="mt-4">
            <SubmitButton />
          </div>
        </section>
      ) : null}
    </form>
  )
}

function fmtNum(n: number) {
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(n)
}

/**
 * One of the two payment-type radios.
 *
 * The whole tile is the label, unlike AccessOption below: there is no control
 * nested inside it to steal focus, so making the entire card clickable is
 * safe and gives the cashier a target they can hit without looking.
 */
function KindOption({
  id, checked, onSelect, title, hint,
}: {
  id: string
  checked: boolean
  onSelect: () => void
  title: string
  hint: string
}) {
  return (
    <label
      htmlFor={id}
      className={
        'flex min-h-14 cursor-pointer items-start gap-3 rounded-lg border px-4 py-3 transition sm:min-h-0 sm:gap-2.5 sm:px-3 sm:py-2.5 ' +
        (checked
          ? 'border-blue-600 bg-blue-950/30'
          : 'border-gray-700 bg-gray-900/40 hover:border-gray-600 active:border-gray-500')
      }
    >
      <input
        id={id}
        type="radio"
        name="payment_kind_choice"
        checked={checked}
        onChange={onSelect}
        className="mt-0.5 h-5 w-5 shrink-0 accent-blue-600 sm:h-4 sm:w-4"
      />
      <span className="min-w-0">
        <span className="block text-sm font-semibold text-white">{title}</span>
        <span className="block text-xs text-gray-400">{hint}</span>
      </span>
    </label>
  )
}

/**
 * One radio in the partial-payment prompt.
 *
 * The label covers the heading row only, not the detail beneath it. The "Select
 * Date" option holds a date picker, and a label bound to the radio would hand
 * focus back to the radio the moment the cashier clicked into the picker.
 * Selecting the option is still a click anywhere on its title row.
 */
function AccessOption({
  id, value, checked, onSelect, title, children,
}: {
  id: string
  value: AccessDecision
  checked: boolean
  onSelect: () => void
  title: string
  children: React.ReactNode
}) {
  return (
    <div
      className={
        'rounded-lg border px-3 py-2.5 transition ' +
        (checked
          ? 'border-blue-600 bg-blue-950/30'
          : 'border-gray-700 bg-gray-900/40 hover:border-gray-600')
      }
    >
      <label htmlFor={id} className="flex min-h-11 cursor-pointer items-center gap-3 sm:min-h-0 sm:gap-2">
        <input
          id={id}
          type="radio"
          name="access_choice"
          value={value}
          checked={checked}
          onChange={onSelect}
          className="h-5 w-5 shrink-0 accent-blue-600 sm:h-4 sm:w-4"
        />
        <span className="text-sm font-semibold text-white">{title}</span>
      </label>
      {/* Indented to the title, past the radio and its gap at each size. */}
      <div className="mt-1.5 space-y-1 pl-8 sm:pl-6">{children}</div>
    </div>
  )
}

function Line({
  label, value, strong, emphasis, muted, tone,
}: {
  label: string
  value: string
  strong?: boolean
  /** The headline figure on the card — larger and bolder than the rest. */
  emphasis?: boolean
  muted?: boolean
  tone?: string
}) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt
        className={
          'min-w-0 truncate ' +
          (emphasis ? 'font-semibold text-gray-200'
            : muted ? 'text-gray-400' : 'text-gray-300')
        }
      >
        {label}
      </dt>
      <dd
        className={
          'shrink-0 tabular-nums ' +
          (tone ?? (emphasis ? 'text-lg font-bold text-white'
            : strong ? 'font-semibold text-white'
              : muted ? 'text-gray-400' : 'text-gray-200'))
        }
      >
        {value}
      </dd>
    </div>
  )
}
