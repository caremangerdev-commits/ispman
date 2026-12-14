'use client'

import { useActionState, useEffect, useRef, useState } from 'react'
import { useFormStatus } from 'react-dom'
import {
  Activity, Cable, CalendarClock, ChevronDown, Eye, EyeOff, MapPin, Package, Pencil, Radio, Scale,
  Wallet, Wifi, X,
} from 'lucide-react'

import {
  disconnectCustomer, reconnectCustomer,
  updateCustomer, type ActionResult,
} from '@/app/actions/customers'
import Link from 'next/link'

import { AddCreditModal } from '@/components/customers/AddCreditModal'
import { AdjustBalanceModal } from '@/components/customers/AdjustBalanceModal'
import { CorrectExpiryModal } from '@/components/customers/CorrectExpiryModal'
import { ExpiryRuleRow } from '@/components/customers/ExpiryRuleRow'
import { ExtendAccessModal } from '@/components/customers/ExtendAccessModal'
import { CustomerDevices } from '@/components/customers/CustomerDevices'
import { CustomerEquipment } from '@/components/customers/CustomerEquipment'
import { CustomerTabBar, useCustomerTab } from '@/components/customers/CustomerTabs'
import { DeleteCustomerButton } from '@/components/customers/DeleteCustomerButton'
import { MacHolderLinks } from '@/components/customers/MacHolderLinks'
import type { CustomerDevice } from '@/lib/data/customer-devices'
import { ProvisionModal } from '@/components/customers/ProvisionModal'
import type { ProvisionPlan } from '@/lib/data/provision'
import { StatusBadge } from '@/components/customers/StatusBadge'
import { useMoney } from '@/components/money/Currency'
import { GpsField } from '@/components/ui/GpsField'
import { GpsLink } from '@/components/ui/GpsLink'
import { MacAddressInput } from '@/components/ui/MacAddressInput'
import { daysUntilDateOnly, DEFAULT_TIME_ZONE, formatDateOnly, formatInstant, timeAgo } from '@/lib/format'
import { can, type Role } from '@/lib/permissions'
import { ChannelOptOut, SmsOptOut } from '@/components/customers/SmsOptOut'
// From format.ts, not client.ts: this is a client component and client.ts
// pulls in mysql2.
import { formatBytes, ipHref, type RadiusStatus } from '@/lib/radius/format'
import {
  CONNECTION_TYPES, CONNECTION_TYPE_LABELS, CUSTOMER_CATEGORIES,
  CUSTOMER_CATEGORY_LABELS, CUSTOMER_TYPES, CUSTOMER_TYPE_LABELS, describePlan,
  EXPIRY_MODES, EXPIRY_MODE_HELP, EXPIRY_MODE_LABELS,
  type AddonOption, type ConnectionType, type CustomerCategory,
  type CustomerType, type ExpiryMode, type MiscCategory, type ServicePlan,
} from '@/lib/types'
import {
  canDisconnect, canExtendAccess, canProvision, canReconnect,
} from '@/lib/status'
import { monthLabel } from '@/lib/prepaid-calendar'
import type { ExpiryRule } from '@/lib/billing'

export type DetailCustomer = {
  id: number
  first_name: string | null
  last_name: string | null
  email: string | null
  phone: string | null
  address: string | null
  gps: string | null
  mac_address: string | null
  cut_off_date: number | null
  /** migration 0019. The value; the LABEL comes from taxIdLabel below. */
  taxId: string | null
  taxIdAvailable: boolean
  /** What this company calls it — TRN, EIN/SSN, or just Tax ID. */
  taxIdLabel: string
  /** The ISO country, so the field can validate only when it is known. */
  country: string | null
  /** migration 0020 */
  accountNumber: string | null
  /** migration 0021 */
  smsAvailable: boolean
  smsOptedOut: boolean
  /** migration 0022 */
  emailAvailable: boolean
  emailOptedOut: boolean
  /** migration 0011 */
  billingAvailable: boolean
  date_added: string | null
  /** migration 0003 */
  customerType: CustomerType | null
  pppoeUsername: string | null
  accessPoint: string | null
  /** migration 0004 */
  expiryMode: ExpiryMode
  expiryModeEditable: boolean
  /**
   * Migration 0039: the expiry rule, the stored anniversary day, and whether
   * the columns exist. `calendarModel`: the prepaid calendar model applies to
   * the company, which makes the rule inert. `todayYmd`: today in the
   * company's zone, from the server, for the explanation's dates.
   */
  expiryRule: ExpiryRule
  anniversaryDay: number | null
  expiryRuleAvailable: boolean
  calendarModel: boolean
  todayYmd: string
  /** migration 0005 */
  catalogAvailable: boolean
  connectionType: ConnectionType | null
  customerCategory: CustomerCategory | null
  notes: string | null
  miscCategoryId: number | null
  miscCategoryName: string | null
  servicePlanId: number | null
  /** Name and speeds only. Its price is the customer's money — see DetailMoney. */
  servicePlan: {
    id: number
    name: string
    speed_down_mbps: number
    speed_up_mbps: number
  } | null
}

/**
 * A CUSTOMER'S MONEY, kept out of DetailCustomer so it can be left out whole.
 *
 * Null for a role without view_customer_billing_history (a technician): the
 * page does not load it and does not build this, so none of it is in the
 * props a client component sends to the browser — hiding a row would still
 * have shipped the figure in the page payload, readable in devtools.
 */
export type DetailMoney = {
  monthly_rate: number | string | null
  balance: number | string | null
  carried_balance: number
  /** Money held for the next charge (migration 0011). 0 when there is none. */
  account_credit?: number
  bill_date: number | null
  last_billed_date: string | null
  /** The engine's latest charge for this customer (migration 0024), or null. */
  lastCharge: { chargedOn: string; periodStart: string; periodEnd: string } | null
  /** The last hand-adjustment of the carried balance, or null if never. */
  balanceAdjustment: BalanceAdjustment | null
  /** What a delete would destroy, so the confirmation can name it rather than
   *  describe it. Payments only: they are the irreplaceable part and the only
   *  count this page holds in full. */
  paymentCount: number
  paymentsValue: number
}

const inputCls =
  'w-full rounded-md border border-gray-700 bg-gray-800 px-2 py-1 text-sm text-white outline-none transition focus:border-blue-500 focus:ring-1 focus:ring-blue-500/40'

// Every date on this card is a calendar date — a DATE column, or the expiry
// radcheck holds — so they all go through lib/format.ts#formatDateOnly. There
// is deliberately no local instant formatter left here to reach for: the one
// that was here rendered a bare YYYY-MM-DD as UTC midnight and printed the day
// before for every viewer west of UTC.

const TYPE_STYLES: Record<CustomerType, string> = {
  dhcp: 'bg-blue-500/15 text-blue-400',
  pppoe: 'bg-violet-500/15 text-violet-400',
  hotspot: 'bg-orange-500/15 text-orange-400',
}

function TypeBadge({ type }: { type: CustomerType }) {
  return (
    <span
      className={
        'rounded px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide ' + TYPE_STYLES[type]
      }
    >
      {CUSTOMER_TYPE_LABELS[type]}
    </span>
  )
}

/** One of the four figures under the header, on every tab. */
function Summary({ icon: Icon, label, value, sub, tone, extra, actions }: {
  icon: React.ElementType
  label: string
  value: string
  sub?: string
  tone?: string
  extra?: string
  actions?: React.ReactNode
}) {
  return (
    <div className="rounded-xl border border-gray-800 bg-gray-900 px-4 py-3.5">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-medium text-gray-500">{label}</p>
        <span className="rounded-md bg-gray-950 p-1.5 text-gray-500" aria-hidden><Icon className="h-4 w-4" /></span>
      </div>
      <p className={'truncate text-2xl font-semibold tabular-nums ' + (tone ?? 'text-white')}>{value}</p>
      {sub ? <p className="mt-0.5 truncate text-xs text-gray-500">{sub}</p> : null}
      {extra ? <p className="truncate text-xs text-green-400">{extra}</p> : null}
      {actions ? <div className="mt-2 flex flex-wrap gap-1.5">{actions}</div> : null}
    </div>
  )
}

/**
 * The rarely used, harder-to-undo actions, out of the row of buttons.
 *
 * THE PANEL STAYS MOUNTED WHILE CLOSED (hidden, not removed): each action
 * opens its own confirmation, and that confirmation's state lives in the
 * button inside this panel. Removing the panel would close the confirmation
 * the moment it opened.
 */
function MoreMenu({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false)
    }
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', esc)
    }
  }, [open])
  return (
    <div ref={box} className="relative">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="inline-flex items-center gap-1 rounded-lg bg-gray-800 px-3 py-1.5 text-xs font-semibold text-gray-300 transition hover:bg-gray-700"
      >
        More
        <ChevronDown className="h-3.5 w-3.5" aria-hidden />
      </button>
      <div
        className={
          (open ? 'flex' : 'hidden') +
          ' absolute right-0 z-30 mt-1 min-w-[12rem] flex-col items-stretch gap-1.5 rounded-xl border border-gray-800 bg-gray-900 p-2 shadow-xl [&>*]:w-full [&_button]:w-full [&_button]:justify-start'
        }
      >
        {children}
      </div>
    </div>
  )
}

function Card({
  title, icon: Icon, children,
}: {
  title: string
  icon: React.ElementType
  children: React.ReactNode
}) {
  return (
    <section className="rounded-xl border border-gray-800 bg-gray-900">
      <header className="flex items-center gap-2 border-b border-gray-800 px-4 py-2.5">
        <Icon className="h-4 w-4 text-gray-500" aria-hidden />
        <h2 className="text-sm font-semibold text-white">{title}</h2>
      </header>
      <dl className="divide-y divide-gray-800/70">{children}</dl>
    </section>
  )
}

/**
 * How a label and its value are told apart (owner, 10 Nov 2026).
 *
 * THE OLD ROW DREW BOTH THE SAME. Label was text-xs/gray-500 and value was
 * text-sm/gray-200 — one step of size and one of grey between the question and
 * the answer, same weight, same case. On a customer record that is forty rows
 * deep, that reads as one flat column of grey text, and the eye has nothing to
 * land on when you are looking for the expiry date with a customer waiting.
 *
 * Three changes, each doing one job:
 *   LABEL_CLS   smaller, uppercase, letter-spaced — unmistakably the caption,
 *               so it stops competing with the value even though it is first.
 *   VALUE_CLS   white and medium — the data is the only bright thing in the
 *               row, which is what the eye should find.
 *   ROW_CLS     a faint stripe on alternate rows. The label sits left and the
 *               value right, so the hard part is carrying your eye across the
 *               gap to the right answer; the stripe is what keeps the pairing.
 */
const ROW_CLS =
  'flex items-center justify-between gap-3 px-4 py-2.5 even:bg-gray-950/40'
const LABEL_CLS =
  'shrink-0 text-[11px] font-medium uppercase tracking-wide text-gray-500'
const VALUE_CLS = 'min-w-0 flex-1 text-right text-sm font-medium text-white'

/** Label/value row; renders a plain input instead of text while editing. */
function Row({
  label, value, editing, name, defaultValue, type = 'text', mono,
}: {
  label: string
  value: React.ReactNode
  editing?: boolean
  name?: string
  defaultValue?: string | number
  type?: string
  mono?: boolean
}) {
  return (
    <div className={ROW_CLS}>
      <dt className={LABEL_CLS}>{label}</dt>
      <dd className={VALUE_CLS + (mono ? ' font-mono text-xs tracking-tight' : '')}>
        {editing && name ? (
          <input
            name={name}
            type={type}
            defaultValue={defaultValue ?? ''}
            className={inputCls + ' text-right' + (mono ? ' font-mono' : '')}
          />
        ) : (
          value
        )}
      </dd>
    </div>
  )
}

/** Row whose edit control is supplied by the caller (select, toggle, …). */
function ControlRow({
  label, value, editing, control,
}: {
  label: string
  value: React.ReactNode
  editing: boolean
  control: React.ReactNode
}) {
  return (
    <div className={ROW_CLS}>
      <dt className={LABEL_CLS}>{label}</dt>
      <dd className={VALUE_CLS}>{editing ? control : value}</dd>
    </div>
  )
}

function SaveButton() {
  const { pending } = useFormStatus()
  return (
    <button
      type="submit"
      disabled={pending}
      className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-blue-500 disabled:opacity-60"
    >
      {pending ? 'Saving…' : 'Save Changes'}
    </button>
  )
}

/**
 * The last hand-adjustment of the carried balance.
 *
 * Declared here rather than imported from lib/data/balance-adjustments.ts,
 * which is `server-only` — a type-only import would be erased, but keeping the
 * boundary visible is cheaper than relying on that.
 */
type BalanceAdjustment = { at: string; details: string }

export function CustomerDetail({
  customer,
  money,
  radius,
  role,
  servicePlans,
  additionalServices,
  miscCategories,
  selectedAddonIds,
  provisionPlan,
  devices = null,
  olts = [],
}: {
  /** Equipment at the premises. Null before migration 0057, and the row hides. */
  devices?: CustomerDevice[] | null
  olts?: { id: number; name: string }[]
  customer: DetailCustomer
  /** Null when the role may not see the customer's money. */
  money: DetailMoney | null
  radius: RadiusStatus
  role: Role
  /** The plan catalogue, for the edit select. Empty without `money`: choosing a
   *  plan sets the rate, and that is the office's call. */
  servicePlans: ServicePlan[]
  /** Priced alongside `money`; without it, the customer's active add-ons by
   *  name only (lib/types.ts#withoutPrice). */
  additionalServices: AddonOption[]
  miscCategories: MiscCategory[]
  selectedAddonIds: number[]
  /** The two dates Provision offers; null when Provision is not shown. */
  provisionPlan?: ProvisionPlan | null
}) {
  // Renamed: `money` above is this customer's figures, not the formatters.
  const { money: fmtMoney, moneyExact: fmtMoneyExact } = useMoney()

  const c = customer
  const balanceAdjustment = money?.balanceAdjustment ?? null
  const paymentCount = money?.paymentCount ?? 0
  const paymentsValue = money?.paymentsValue ?? 0

  // Mirrors the server-side checks in app/actions/customers.ts. Hiding a
  // control is presentation only; the action re-verifies before mutating.
  const mayEdit = can(role, 'edit_customer')

  // Every control below is driven by the network registry, which is the only
  // source of customer status now. 'unknown' means the registry could not be
  // reached: controls stay hidden rather than acting on a guess.
  const status = radius.status

  // Days remaining against the REGISTRY expiry. The countdown derived from
  // last_bill_date is not passed to this component at all any more.
  //
  // Counted from the calendar date, NOT from radius.expiresAt. That Date is an
  // instant built in the SERVER's zone out of radcheck's wall-clock text, so
  // reading its parts here — in the browser — shifted it by the gap between the
  // two zones. A UTC server and a Jamaica browser is exactly that gap, which is
  // why this and the list disagreed on every midnight expiry.
  const networkDaysLeft = daysUntilDateOnly(radius.expiryDate)
  const ipLink = radius.ip ? ipHref(radius.ip) : null

  // WHAT THE CUSTOMER OWES, FOR BOTH BILLING TYPES — and it is carried_balance,
  // not `balance`.
  //
  // `balance` has no writer that ever CHARGES it. The bill run adds the monthly
  // rate to carried_balance (app/actions/bulk.ts#billBatch) and explicitly does
  // not touch balance; the payment path only ever DECREMENTS balance by what
  // was paid. A column that is decremented and never incremented decays to 0
  // and stays there, so this field read 0 for every customer who actually owed
  // — 237 of them on one company, carrying 740,500 between them.
  //
  // Falls back to `balance` only before migration 0011, where carried_balance
  // does not exist and balance is the only figure there is.
  const owed = !money ? 0 : c.billingAvailable ? money.carried_balance : Number(money.balance ?? 0)

  // Prepaid money held for the next charge (account_credit). Shown beside the
  // balance, never folded into it: the balance is carried_balance exactly as
  // stored, which may now be negative (migration 0027) when the customer is
  // owed money.
  const credit = money && c.billingAvailable ? Number(money.account_credit ?? 0) : 0

  // The four network actions. Each is CSR-or-above and applies to a distinct
  // set of statuses, so at most two are ever offered at once. The server action
  // re-checks the permission — hiding a button is presentation only.
  const mayNetwork = can(role, 'extend_disconnect_customer')
  const showProvision = can(role, 'provision_customer') && canProvision(status)
  const showReconnect = mayNetwork && canReconnect(status)
  const showExtend = mayNetwork && canExtendAccess(status)
  const showDisconnect = mayNetwork && canDisconnect(status)

  // Its own permission, at the same level as delete_payment: this destroys
  // every payment the customer ever made. The server action re-checks it.
  const mayDelete = can(role, 'delete_customer')
  const maySeeTech = can(role, 'view_customer_tech_info')

  // The two manager corrections. Both are narrower than the actions they undo:
  // a CSR may extend access and take a payment, but only a manager may pull an
  // expiry back or restate what is owed. Server-side checks in
  // app/actions/customers.ts are what actually enforce this.
  // Needs an expiry actually on record: correctExpiryInRadius refuses to create
  // a missing row, so offering this without one only produces an error.
  const showCorrectExpiry =
    can(role, 'correct_expiry') && radius.available && radius.expiry !== null
  const showAdjustBalance = can(role, 'adjust_carried_balance') && c.billingAvailable && money !== null

  const [editing, setEditing] = useState(false)
  const [confirmingDisconnect, setConfirmingDisconnect] = useState(false)
  const [formKey, setFormKey] = useState(0)

  const [authType, setAuthType] = useState<CustomerType>(c.customerType ?? 'dhcp')
  const [mac, setMac] = useState(c.mac_address ?? '')
  const [showPassword, setShowPassword] = useState(false)
  const [expiryMode, setExpiryMode] = useState<ExpiryMode>(c.expiryMode)
  const [expiryRule, setExpiryRule] = useState<ExpiryRule>(c.expiryRule)
  const [planId, setPlanId] = useState(c.servicePlanId ? String(c.servicePlanId) : '')
  const [rate, setRate] = useState(String(Number(money?.monthly_rate ?? 0)))
  const [addons, setAddons] = useState<number[]>(selectedAddonIds)

  const [state, formAction] = useActionState<ActionResult | null, FormData>(updateCustomer, null)

  // Leave edit mode once a save succeeds. Adjusted during render rather than in
  // an effect to avoid a cascading re-render.
  const [seenState, setSeenState] = useState(state)
  if (state !== seenState) {
    setSeenState(state)
    if (state?.ok) setEditing(false)
  }

  const name = [c.first_name, c.last_name].filter(Boolean).join(' ') || 'Unnamed customer'
  const initials =
    ((c.first_name ?? '').trim().charAt(0) + (c.last_name ?? '').trim().charAt(0)).toUpperCase() || '#'
  const tab = useCustomerTab()
  // While editing, every card of the form is on show whatever the tab: an
  // input the person cannot see is one they cannot check before saving.
  const showOverview = editing || tab === 'overview'
  const showNetwork = editing || tab === 'network'
  const showServices = editing || tab === 'services'

  const cancel = () => {
    setAuthType(c.customerType ?? 'dhcp')
    setMac(c.mac_address ?? '')
    setExpiryMode(c.expiryMode)
    setExpiryRule(c.expiryRule)
    setPlanId(c.servicePlanId ? String(c.servicePlanId) : '')
    setRate(String(Number(money?.monthly_rate ?? 0)))
    setPriceAsk(null)
    setAddons(selectedAddonIds)
    setFormKey((k) => k + 1)
    setEditing(false)
  }

  /**
   * Picking a plan changes the speed. The price is asked, not assumed (owner,
   * 13 Dec 2026): a customer moved to a faster plan may be on a deal, so the
   * rate only changes when the person editing says so.
   */
  const [priceAsk, setPriceAsk] = useState<{ to: number } | null>(null)
  const [customDown, setCustomDown] = useState('')
  const [customUp, setCustomUp] = useState('')
  function choosePlan(value: string) {
    setPlanId(value)
    if (value === 'custom') {
      // A custom speed has no price of its own: the rate stays as it is and
      // can be typed in the Monthly Rate box.
      setPriceAsk(null)
      setCustomDown(String(c.servicePlan?.speed_down_mbps ?? ''))
      setCustomUp(String(c.servicePlan?.speed_up_mbps ?? ''))
      return
    }
    const plan = servicePlans.find((p) => String(p.id) === value)
    const to = plan ? Number(plan.monthly_price) : NaN
    setPriceAsk(plan && Number.isFinite(to) && to !== Number(rate) ? { to } : null)
  }

  // PPPoE authenticates by username, so its MAC is optional rather than hidden.
  const showPppoeFields = authType === 'pppoe' || authType === 'hotspot'

  const activeAddons = additionalServices.filter((a) => addons.includes(a.id))
  const addonTotal = activeAddons.reduce((sum, a) => sum + Number(a.monthly_price ?? 0), 0)

  return (
    <form key={formKey} action={formAction} className="space-y-4">
      <input type="hidden" name="id" value={c.id} />

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <span
            aria-hidden
            className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-blue-950 text-base font-semibold text-blue-300"
          >
            {initials}
          </span>
          <div className="min-w-0">
            <h1 className="truncate text-xl font-semibold tracking-tight text-white sm:text-2xl">{name}</h1>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-gray-500">
              <StatusBadge status={status} size="md" />
              {/* Exactly one connection-type badge, and only in view mode — while
                  editing, the type is changed from the Authentication card. */}
              {!editing && c.customerType ? <TypeBadge type={c.customerType} /> : null}
              {c.customerCategory ? <span className="capitalize">{c.customerCategory}</span> : null}
              {c.accountNumber ? <span>Account {c.accountNumber}</span> : <span>#{c.id}</span>}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* The page's main job: straight into the payment flow with this
              customer preloaded. First, and the only solid green button. */}
          {can(role, 'record_payment') && !editing ? (
            <Link
              href={'/dashboard/payments/new?customer=' + c.id}
              className="inline-flex items-center gap-1.5 rounded-lg bg-green-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-green-500"
            >
              <Wallet className="h-4 w-4" aria-hidden />
              Record payment
            </Link>
          ) : null}
          {editing ? (
            <>
              <SaveButton />
              <button
                type="button"
                onClick={cancel}
                className="inline-flex items-center gap-1 rounded-lg bg-gray-800 px-3 py-1.5 text-xs font-semibold text-gray-300 transition hover:bg-gray-700"
              >
                <X className="h-3.5 w-3.5" aria-hidden />
                Cancel
              </button>
            </>
          ) : (
            <>
              {/* Provision writes both radcheck rows for the first time, to
                  one of the two cut-off dates its popup offers. Only for
                  someone the registry has never heard of. */}
              {showProvision && provisionPlan ? (
                <ProvisionModal customerId={c.id} customerName={name} plan={provisionPlan} />
              ) : null}

              {/* Reconnect puts a lapsed or cut-off customer back on at their
                  next cut-off day, so they land back on their billing cycle. */}
              {showReconnect ? (
                <button
                  type="submit"
                  formAction={reconnectCustomer}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-green-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-green-500"
                >
                  <Wifi className="h-3.5 w-3.5" aria-hidden />
                  Reconnect
                </button>
              ) : null}

              {mayEdit ? (
                <button
                  type="button"
                  onClick={() => setEditing(true)}
                  className="inline-flex items-center gap-1 rounded-lg bg-gray-800 px-3 py-1.5 text-xs font-semibold text-gray-300 transition hover:bg-gray-700"
                >
                  <Pencil className="h-3.5 w-3.5" aria-hidden />
                  Edit
                </button>
              ) : null}

              {/* Extend takes an explicit date, so it opens a picker rather
                  than submitting straight away. */}
              {showExtend ? (
                <ExtendAccessModal
                  customerId={c.id}
                  customerName={name}
                  radiusExpiry={radius.expiry}
                  radiusExpiryDate={radius.expiryDate}
                />
              ) : null}

              {showCorrectExpiry || showDisconnect || mayDelete ? (
                <MoreMenu>
              {/* The undo for Extend, and a separate button on purpose: it is
                  manager-only, needs a reason, and writes through a different
                  RADIUS path that is allowed to move an expiry back. */}
              {showCorrectExpiry ? (
                <CorrectExpiryModal
                  customerId={c.id}
                  customerName={name}
                  radiusExpiry={radius.expiry}
                  radiusExpiryDate={radius.expiryDate}
                />
              ) : null}

              {/* Confirmed first: this is the one action that takes service
                  away, and the customer may not notice immediately. */}
              {showDisconnect ? (
                <button
                  type="button"
                  onClick={() => setConfirmingDisconnect(true)}
                  className="rounded-lg bg-red-500/10 px-3 py-1.5 text-xs font-semibold text-red-400 transition hover:bg-red-500/20"
                >
                  Disconnect
                </button>
              ) : null}

              {mayDelete ? (
                <DeleteCustomerButton
                  customerId={c.id}
                  name={name}
                  toll={
                    paymentCount > 0
                      ? paymentCount + (paymentCount === 1 ? ' payment' : ' payments') + ' worth ' + fmtMoney(paymentsValue) +
                        ', along with their tickets and their entire history'
                      : 'their tickets and their entire history'
                  }
                />
              ) : null}
                </MoreMenu>
              ) : null}
            </>
          )}
        </div>
      </div>

      {state && !state.ok ? (
        <p role="alert" className="rounded-lg border border-red-900/60 bg-red-950/50 px-3 py-2 text-sm text-red-300">
          {state.macHolders?.length
            ? <><MacHolderLinks holders={state.macHolders} /> Nothing was saved.</>
            : state.error}
        </p>
      ) : null}

      {confirmingDisconnect ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="disconnect-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
        >
          <div className="w-full max-w-md rounded-xl border border-gray-800 bg-gray-900 p-5 shadow-2xl">
            <h2 id="disconnect-title" className="text-base font-semibold text-white">
              End network access for {name}?
            </h2>
            {/* The NAS checks Expiration when a session authenticates, not
                continuously, so an open session can outlive the write. Said
                plainly here rather than discovered later as a bug report. */}
            <p className="mt-2 text-sm leading-relaxed text-gray-400">
              They may remain online until their session renews.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmingDisconnect(false)}
                className="rounded-lg bg-gray-800 px-3.5 py-2 text-sm font-medium text-gray-300 transition hover:bg-gray-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                formAction={disconnectCustomer}
                className="rounded-lg bg-red-600 px-3.5 py-2 text-sm font-semibold text-white transition hover:bg-red-500"
              >
                Disconnect
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* ---------------- The four figures, on every tab ---------------- */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {money ? (
          <Summary
            icon={Wallet}
            label="Account balance"
            value={fmtMoney(owed)}
            tone={owed > 0 ? 'text-amber-300' : owed < 0 ? 'text-green-400' : undefined}
            sub={owed > 0 ? 'Outstanding' : owed < 0 ? 'In credit' : 'Account settled'}
            extra={credit > 0 ? fmtMoney(credit) + ' prepaid' : undefined}
            actions={
              // On the Balance card so they are on every tab, not only
              // inside the Billing Information card on Overview.
              showAdjustBalance && !editing ? (
                <>
                  <AdjustBalanceModal
                    customerId={c.id}
                    customerName={name}
                    currentBalance={owed}
                    monthlyCharge={Number(money?.monthly_rate ?? 0)}
                  />
                  <AddCreditModal
                    customerId={c.id}
                    customerName={name}
                    monthlyCharge={Number(money?.monthly_rate ?? 0)}
                  />
                </>
              ) : null
            }
          />
        ) : null}
        <Summary
          icon={Package}
          label={money ? 'Monthly subscription' : 'Plan'}
          value={money ? fmtMoney(Number(money.monthly_rate ?? 0)) : c.servicePlan?.name ?? 'No plan'}
          sub={
            c.servicePlan
              ? (money ? c.servicePlan.name + ' · ' : '') + c.servicePlan.speed_down_mbps + ' / ' + c.servicePlan.speed_up_mbps + ' Mbps'
              : 'No plan set'
          }
        />
        <Summary
          icon={CalendarClock}
          label="Service expiry"
          value={radius.expiryDate ? formatDateOnly(radius.expiryDate) : '—'}
          tone={networkDaysLeft !== null && networkDaysLeft < 0 ? 'text-red-400' : networkDaysLeft !== null && networkDaysLeft <= 3 ? 'text-amber-300' : undefined}
          sub={
            networkDaysLeft === null
              ? radius.available ? 'No expiry on record' : 'Not available'
              : networkDaysLeft < 0
                ? 'Expired ' + -networkDaysLeft + (networkDaysLeft === -1 ? ' day' : ' days') + ' ago'
                : networkDaysLeft === 0
                  ? 'Expires today'
                  : networkDaysLeft + (networkDaysLeft === 1 ? ' day' : ' days') + ' remaining'
          }
        />
        {/* The connection, not the account: whether their equipment is
            logged in right now. Billing status is the badge in the header. */}
        <Summary
          icon={Radio}
          label="Network status"
          value={!radius.available ? '—' : radius.online ? 'Online' : 'Offline'}
          tone={!radius.available ? undefined : radius.online ? 'text-green-400' : 'text-red-400'}
          sub={
            !radius.available
              ? 'Not available'
              : radius.online
                ? radius.ip ?? 'Connected now'
                : radius.lastSeen
                  ? 'Last seen ' + timeAgo(radius.lastSeen)
                  : 'Never seen'
          }
        />
      </div>

      <CustomerTabBar hide={money ? [] : ['billing']} />

      <div className={'grid gap-4 lg:grid-cols-2 ' + (showOverview ? '' : 'hidden')}>
        {/* ---------------- Customer Information ---------------- */}
        <Card title="Customer Information" icon={MapPin}>
          <Row label="First Name" value={c.first_name ?? '—'} editing={editing} name="first_name" defaultValue={c.first_name ?? ''} />
          <Row label="Last Name" value={c.last_name ?? '—'} editing={editing} name="last_name" defaultValue={c.last_name ?? ''} />
          <Row label="Phone" value={c.phone ?? '—'} editing={editing} name="phone" defaultValue={c.phone ?? ''} />
          <Row label="Email" value={c.email ?? '—'} editing={editing} name="email" type="email" defaultValue={c.email ?? ''} />
          <Row label="Address" value={c.address ?? '—'} editing={editing} name="address" defaultValue={c.address ?? ''} />

          {/* Outside the edit form on purpose: this is not a field staff fill
              in, it is a request the customer made, and honouring it should be
              one click while they are still on the phone. Hidden entirely until
              migration 0021 is applied. */}
          {c.smsAvailable ? (
            <SmsOptOut
              customerId={c.id}
              optedOut={c.smsOptedOut}
              canEdit={can(role, 'edit_customer')}
            />
          ) : null}
          {c.emailAvailable ? (
            <ChannelOptOut
              customerId={c.id}
              channel="email"
              optedOut={c.emailOptedOut}
              canEdit={can(role, 'edit_customer')}
            />
          ) : null}

          {/* NOT EDITABLE. An account number is issued once and never reissued
              — it is on receipts already handed over and in customers' own
              notes — so it is shown and not offered as a field. Absent before
              0020, and absent for any row that somehow arrived without one. */}
          {c.accountNumber ? (
            <Row label="Account #" value={c.accountNumber} mono />
          ) : null}

          {/* Named by the company: TRN in Jamaica, EIN/SSN in the US, plain
              "Tax ID" where nobody has said. See lib/tax-id.ts. Hidden entirely
              until 0019 is applied rather than rendering an unnamed box. */}
          {c.taxIdAvailable ? (
            <Row
              label={c.taxIdLabel}
              value={c.taxId ?? '—'}
              editing={editing}
              name="tax_id"
              defaultValue={c.taxId ?? ''}
              mono
            />
          ) : null}
          {/* Not a plain Row: the edit control carries the capture button, and
              the read-only value is a link onto a map rather than bare text. */}
          <ControlRow
            label="GPS"
            editing={editing}
            value={<GpsLink value={c.gps} />}
            control={<GpsField id="customer-gps" name="gps" existing={c.gps} />}
          />
          {/* date_added is a DATE column, so it is a calendar date. It was
              going through dateFmt and rendering a day early west of UTC. */}
          <Row label="Date Added" value={formatDateOnly(c.date_added)} />

          {c.catalogAvailable ? (
            <>
              <ControlRow
                label="Connection Type"
                editing={editing}
                value={
                  <span className="inline-flex items-center gap-1.5">
                    {c.connectionType === 'wired' ? (
                      <Cable className="h-3.5 w-3.5 text-gray-500" aria-hidden />
                    ) : (
                      <Wifi className="h-3.5 w-3.5 text-gray-500" aria-hidden />
                    )}
                    {c.connectionType ? CONNECTION_TYPE_LABELS[c.connectionType] : '—'}
                  </span>
                }
                control={
                  <select name="connection_type" defaultValue={c.connectionType ?? 'wireless'} className={inputCls}>
                    {CONNECTION_TYPES.map((t) => (
                      <option key={t} value={t}>{CONNECTION_TYPE_LABELS[t]}</option>
                    ))}
                  </select>
                }
              />

              <ControlRow
                label="Customer Category"
                editing={editing}
                value={
                  c.customerCategory ? (
                    <span
                      className={
                        'rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ' +
                        (c.customerCategory === 'business'
                          ? 'bg-indigo-500/15 text-indigo-400'
                          : 'bg-gray-600/30 text-gray-300')
                      }
                    >
                      {CUSTOMER_CATEGORY_LABELS[c.customerCategory]}
                    </span>
                  ) : '—'
                }
                control={
                  <select name="customer_category" defaultValue={c.customerCategory ?? 'residential'} className={inputCls}>
                    {CUSTOMER_CATEGORIES.map((t) => (
                      <option key={t} value={t}>{CUSTOMER_CATEGORY_LABELS[t]}</option>
                    ))}
                  </select>
                }
              />

              <ControlRow
                label="Misc Category"
                editing={editing}
                value={c.miscCategoryName ?? '—'}
                control={
                  <select
                    name="misc_category_id"
                    defaultValue={c.miscCategoryId ? String(c.miscCategoryId) : ''}
                    className={inputCls}
                  >
                    <option value="">None</option>
                    {miscCategories.map((m) => (
                      <option key={m.id} value={m.id}>{m.name}</option>
                    ))}
                  </select>
                }
              />

              <div className="px-4 py-2">
                <span className="mb-1 block text-xs text-gray-500">Notes</span>
                {editing ? (
                  <textarea
                    name="notes"
                    rows={3}
                    defaultValue={c.notes ?? ''}
                    placeholder="Add notes about this customer..."
                    className={inputCls + ' resize-y'}
                  />
                ) : (
                  <p className="whitespace-pre-wrap text-sm text-gray-300">{c.notes || '—'}</p>
                )}
              </div>
            </>
          ) : null}
        </Card>

        {/* ---------------- Billing ---------------- */}
        {/* "Service" without money: what is left is the plan's name and speed,
            the cut-off day, the expiry and the rules that move it — enough to
            know whether someone should be online, and nothing they owe. */}
        <Card title={money ? 'Billing Information' : 'Service'} icon={money ? Wallet : Wifi}>

          {c.catalogAvailable ? (
            <ControlRow
              label="Service Plan"
              // Choosing a plan sets the rate, so without money it is shown
              // and not offered — updateCustomer refuses it from such a role.
              editing={editing && money !== null}
              value={c.servicePlan ? describePlan(c.servicePlan) : '—'}
              control={
                <div className="space-y-2">
                  <select
                    name="service_plan_id"
                    value={planId}
                    onChange={(e) => choosePlan(e.target.value)}
                    className={inputCls}
                  >
                    <option value="">No plan</option>
                    {/* Plans in use for sale, plus this customer's own (a
                        custom speed is kept as a plan nobody else is offered). */}
                    {servicePlans
                      .filter((p) => p.status !== 'inactive' || String(p.id) === planId || p.id === c.servicePlanId)
                      .map((p) => (
                        <option key={p.id} value={p.id}>{describePlan(p)}</option>
                      ))}
                    <option value="custom">Custom speed…</option>
                  </select>
                  {planId === 'custom' ? (
                    <div className="grid grid-cols-2 gap-2">
                      <label className="text-xs text-gray-400">
                        Download (Mbps)
                        <input
                          name="custom_down_mbps"
                          type="number"
                          min="0.5"
                          step="0.5"
                          required
                          value={customDown}
                          onChange={(e) => setCustomDown(e.target.value)}
                          className={inputCls + ' mt-1'}
                        />
                      </label>
                      <label className="text-xs text-gray-400">
                        Upload (Mbps)
                        <input
                          name="custom_up_mbps"
                          type="number"
                          min="0.5"
                          step="0.5"
                          required
                          value={customUp}
                          onChange={(e) => setCustomUp(e.target.value)}
                          className={inputCls + ' mt-1'}
                        />
                      </label>
                      <p className="col-span-2 text-[11px] text-gray-500">
                        Takes effect on the router when you save. Set the monthly rate below if the price changes too.
                      </p>
                    </div>
                  ) : null}
                  {priceAsk ? (
                    <div className="rounded-lg border border-blue-500/40 bg-blue-500/10 px-3 py-2 text-xs text-gray-200">
                      <p>
                        Change the monthly rate from {fmtMoney(Number(rate) || 0)} to {fmtMoney(priceAsk.to)} as well?
                      </p>
                      <div className="mt-2 flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setRate(String(priceAsk.to))
                            setPriceAsk(null)
                          }}
                          className="rounded-md bg-blue-600 px-2.5 py-1 font-semibold text-white hover:bg-blue-500"
                        >
                          Yes, change to {fmtMoney(priceAsk.to)}
                        </button>
                        <button
                          type="button"
                          onClick={() => setPriceAsk(null)}
                          className="rounded-md bg-gray-800 px-2.5 py-1 font-semibold text-gray-200 hover:bg-gray-700"
                        >
                          Keep {fmtMoney(Number(rate) || 0)}
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>
              }
            />
          ) : null}

          {money ? (
          <>
          <ControlRow
            label="Monthly Rate"
            editing={editing}
            value={fmtMoney(money.monthly_rate)}
            control={
              <input
                name="monthly_rate"
                type="number"
                value={rate}
                onChange={(e) => setRate(e.target.value)}
                className={inputCls + ' text-right'}
              />
            }
          />

          <Row
            label="Balance"
            value={
              // Wraps, so the two buttons drop to their own line on a narrow
              // card instead of pushing off the edge of the page.
              <span className="inline-flex flex-wrap items-center justify-end gap-2">
                {/* To the cent, never rounded, and negative when the customer is
                    owed money. */}
                <span
                  className={owed > 0 ? 'text-orange-400' : owed < 0 ? 'text-emerald-400' : 'text-gray-200'}
                >
                  {fmtMoneyExact(owed)}
                </span>
                {credit > 0 ? (
                  <span className="text-[11px] text-gray-500">
                    + {fmtMoneyExact(credit)} credit
                  </span>
                ) : null}

                {/* NEVER SILENT. A balance someone typed must not look like one
                    the bill run produced. The mark is permanent by design: a
                    later charge or payment is applied ON TOP of the adjusted
                    figure rather than replacing it, so there is no point at
                    which the adjustment stops being part of this number.
                    See lib/data/balance-adjustments.ts. */}
                {balanceAdjustment ? (
                  <span
                    title={balanceAdjustment.details}
                    className="inline-flex items-center gap-1 rounded-md bg-amber-500/10 px-1.5 py-0.5 text-[11px] font-medium text-amber-400"
                  >
                    <Scale className="h-3 w-3" aria-hidden />
                    Adjusted {timeAgo(balanceAdjustment.at)}
                  </span>
                ) : null}

              </span>
            }
          />
          {/* No "Billing Type" row. There is one billing model, so the field
              named a choice that no longer exists — see lib/billing.ts. */}
          {c.billingAvailable ? (
            <>
              {/* Editable, capped 1-28 like the cut-off day. This is the field
                  serviceExpiry runs on, so it is the one an operator needs to
                  be able to correct. Shown for every customer now. */}
              <Row
                label="Bill Date"
                value={money.bill_date ? 'Day ' + money.bill_date + ' of each month' : '—'}
                editing={editing}
                name="bill_date"
                type="number"
                defaultValue={money.bill_date ?? ''}
              />
              {/* No "Carried Balance" row here any more: the Balance field
                  above now shows carried_balance for every billing type, and
                  two rows carrying the same number under two labels is how the
                  two columns got confused in the first place. */}
              {/* DATE column — same reason as Date Added. The engine's latest
                  charge (bill_charges, migration 0024) wins when there is one,
                  named by the CALENDAR MONTH it covers (owner, 11 Oct 2026) and
                  the day it was charged. Otherwise Run Bills' stamp,
                  last_billed_date. */}
              <Row
                label="Last Billed"
                value={
                  money.lastCharge
                    ? monthLabel(money.lastCharge.periodStart) +
                      ' (charged ' + formatDateOnly(money.lastCharge.chargedOn) + ')'
                    : formatDateOnly(money.last_billed_date)
                }
              />
            </>
          ) : null}
          </>
          ) : null}

          <Row label="Cut Off Date" value={c.cut_off_date ? 'Day ' + c.cut_off_date : '—'} editing={editing} name="cut_off_date" type="number" defaultValue={c.cut_off_date ?? ''} />
          {/* From the registry, not last_bill_date. The billing date is kept
              in Postgres for record keeping but never drives a displayed or
              calculated expiry. */}
          <Row
            label="Expiry Date"
            value={
              radius.expiryDate ? (
                <span className="flex items-center justify-end gap-1.5">
                  {formatDateOnly(radius.expiryDate)}
                  <span className={networkDaysLeft !== null && networkDaysLeft < 0 ? 'text-red-400' : 'text-gray-500'}>
                    ({networkDaysLeft !== null && networkDaysLeft < 0
                      ? Math.abs(networkDaysLeft) + 'd overdue'
                      : networkDaysLeft + 'd left'})
                  </span>
                </span>
              ) : (
                <span className="text-gray-500">—</span>
              )
            }
          />

          <div className="px-4 py-2">
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs text-gray-500">Expiry Mode</span>
              {editing && c.expiryModeEditable && mayNetwork ? (
                <span className="flex gap-1.5" role="group" aria-label="Expiry mode">
                  <input type="hidden" name="expiry_mode" value={expiryMode} />
                  {EXPIRY_MODES.map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setExpiryMode(m)}
                      aria-pressed={expiryMode === m}
                      className={
                        'rounded-md px-2 py-1 text-[11px] font-semibold transition ' +
                        (expiryMode === m
                          ? 'bg-blue-600 text-white'
                          : 'bg-gray-800 text-gray-400 hover:bg-gray-700 hover:text-gray-200')
                      }
                    >
                      {EXPIRY_MODE_LABELS[m]}
                    </button>
                  ))}
                </span>
              ) : (
                <span className="text-sm text-gray-200">{EXPIRY_MODE_LABELS[c.expiryMode]}</span>
              )}
            </div>
            <p className="mt-1 text-[11px] leading-snug text-gray-600">
              {EXPIRY_MODE_HELP[editing ? expiryMode : c.expiryMode]}
            </p>
          </div>

          {/* Migration 0039. Beside Expiry Mode but a different column: this
              is the one the payment path lands the expiry with. */}
          {c.expiryRuleAvailable ? (
            <ExpiryRuleRow
              rule={c.expiryRule}
              chosen={expiryRule}
              onChoose={setExpiryRule}
              editing={editing}
              editable={mayNetwork}
              modelApplies={c.calendarModel}
              cutOffDay={c.cut_off_date}
              anniversaryDay={c.anniversaryDay}
              expiryDate={radius.expiryDate}
              todayYmd={c.todayYmd}
            />
          ) : null}
        </Card>

      </div>

      {/* ---------------- RADIUS / Authentication ----------------
          Network tab: the connection on the left (about 40%), the equipment
          and its readings on the right (about 60%). Stacked on a phone. */}
      <div className={'grid items-start gap-4 lg:grid-cols-5 ' + (showNetwork ? '' : 'hidden')}>
        {maySeeTech ? (
          <div className="min-w-0 lg:col-span-2">
          <Card title="Connection" icon={Radio}>
            <ControlRow
              label="Authentication Type"
              editing={editing}
              value={c.customerType ? CUSTOMER_TYPE_LABELS[c.customerType] : '—'}
              control={
                <select
                  name="customer_type"
                  value={authType}
                  onChange={(e) => setAuthType(e.target.value as CustomerType)}
                  className={inputCls}
                >
                  {CUSTOMER_TYPES.map((t) => (
                    <option key={t} value={t}>{CUSTOMER_TYPE_LABELS[t]}</option>
                  ))}
                </select>
              }
            />

            <Row
              label="Access Point / AP"
              value={c.accessPoint ?? '—'}
              editing={editing}
              name="access_point"
              defaultValue={c.accessPoint ?? ''}
            />

            <div className="flex items-center justify-between gap-3 px-4 py-2">
              <dt className="shrink-0 text-xs text-gray-500">
                MAC Address{editing && authType === 'pppoe' ? ' (optional)' : ''}
              </dt>
              <dd className="min-w-0 flex-1 text-right">
                {editing ? (
                  <MacAddressInput name="mac_address" value={mac} onChange={setMac} />
                ) : (
                  <MacAddressInput mode="display" value={c.mac_address ?? ''} className="justify-end" />
                )}
              </dd>
            </div>

            {devices ? (
              <CustomerDevices
                customerId={c.id}
                customerName={name}
                customerMac={c.mac_address}
                devices={devices}
                olts={olts}
                canEdit={can(role, 'edit_customer')}
              />
            ) : null}

            {editing && showPppoeFields ? (
              <>
                <div className="flex items-center justify-between gap-3 px-4 py-2">
                  <dt className="shrink-0 text-xs text-gray-500">PPPoE Username</dt>
                  <dd className="min-w-0 flex-1 text-right">
                    <input
                      name="pppoe_username"
                      defaultValue={c.pppoeUsername ?? ''}
                      autoComplete="off"
                      className={inputCls + ' text-right font-mono'}
                    />
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-3 px-4 py-2">
                  <dt className="shrink-0 text-xs text-gray-500">PPPoE Password</dt>
                  <dd className="min-w-0 flex-1">
                    <div className="relative">
                      <input
                        name="pppoe_password"
                        type={showPassword ? 'text' : 'password'}
                        placeholder="Leave blank to keep"
                        autoComplete="new-password"
                        className={inputCls + ' pr-8 text-right'}
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((v) => !v)}
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                        className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-gray-500 transition hover:text-gray-300"
                      >
                        {showPassword ? <EyeOff className="h-3.5 w-3.5" aria-hidden /> : <Eye className="h-3.5 w-3.5" aria-hidden />}
                      </button>
                    </div>
                  </dd>
                </div>
              </>
            ) : null}

            {!editing && c.pppoeUsername ? (
              <Row label="PPPoE Username" value={c.pppoeUsername} mono />
            ) : null}

            <Row
              label="Last Seen Online"
              value={
                radius.lastSeen ? (
                  <span className={radius.online ? 'text-green-400' : undefined}>
                    {formatInstant(radius.lastSeen, DEFAULT_TIME_ZONE, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })}
                    {radius.online ? ' (online now)' : ''}
                  </span>
                ) : (
                  <span className="text-gray-500">Never</span>
                )
              }
            />
            {/* Absent, not blank, when radacct has no address: some routers
                send no accounting, and an empty field would read as a fault. */}
            {radius.ip ? (
              <Row
                label="IP Address"
                mono
                value={
                  ipLink ? (
                    <a
                      href={ipLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-blue-400 transition hover:text-blue-300 hover:underline"
                    >
                      {radius.ip}
                    </a>
                  ) : (
                    radius.ip
                  )
                }
              />
            ) : null}
            {/*
              ONLY WHEN IT IS A REAL FIGURE. This comes from radacct, which
              carries octets for a PPPoE session and none at all for a DHCP
              one — 680,232 of 680,248 sessions on this platform have zero. For
              a DHCP customer it was always "0 B", sitting directly above the
              Data used block that holds the truth, and two usage figures that
              disagree is worse than one. A PPPoE customer still sees it.
            */}
            {radius.bytesThisMonth ? (
            <Row
              label="Data Used (month)"
              value={
                radius.bytesThisMonth !== null ? (
                  <>
                    {formatBytes(radius.bytesThisMonth)}
                    {radius.sessionsThisMonth ? (
                      <span className="ml-1.5 text-[11px] text-gray-600">
                        {radius.sessionsThisMonth} session
                        {radius.sessionsThisMonth === 1 ? '' : 's'}
                      </span>
                    ) : null}
                  </>
                ) : (
                  <span className="text-gray-500">—</span>
                )
              }
            />
            ) : null}

            {!radius.available ? (
              <div className="px-4 py-3">
                <p className="flex items-start gap-1.5 text-[11px] leading-snug text-amber-400/80">
                  <Activity className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
                  <span>
                    Could not reach the network. The figures above are unknown, not
                    zero.
                  </span>
                </p>
              </div>
            ) : status === 'unprovisioned' ? (
              <div className="px-4 py-3">
                <p className="flex items-start gap-1.5 text-[11px] leading-snug text-amber-400/80">
                  <Activity className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
                  <span>
                    This customer is not in the network registry, so they cannot get
                    online.{' '}
                    {showProvision
                      ? 'Use Provision to write their registry entry.'
                      : 'A CSR or manager can provision this account.'}
                  </span>
                </p>
              </div>
            ) : null}
          </Card>
          </div>
        ) : null}
        <div className={'min-w-0 ' + (maySeeTech ? 'lg:col-span-3' : 'lg:col-span-5')}>
          <CustomerEquipment devices={devices ?? null} oltNames={Object.fromEntries(olts.map((o) => [o.id, o.name]))} />
        </div>
      </div>

      {/* ---------------- Additional Services ---------------- */}
      {c.catalogAvailable ? (
        <section className={'rounded-xl border border-gray-800 bg-gray-900 ' + (showServices ? '' : 'hidden')}>
          <header className="flex items-center justify-between gap-3 border-b border-gray-800 px-4 py-2.5">
            <span className="flex items-center gap-2">
              <Package className="h-4 w-4 text-gray-500" aria-hidden />
              <h2 className="text-sm font-semibold text-white">Additional Services</h2>
            </span>
            <span className="text-xs text-gray-500">
              {activeAddons.length} active
            </span>
          </header>

          <div className="p-4">
            {/* Without money the add-ons are names only and not editable: each
                one is a monthly charge, and updateCustomer refuses a change to
                them from such a role. */}
            {editing && money ? (
              <div className="grid gap-2 sm:grid-cols-2">
                {additionalServices.length === 0 ? (
                  <p className="text-sm text-gray-600">No additional services configured.</p>
                ) : null}
                {additionalServices.map((a) => (
                  <label
                    key={a.id}
                    className="flex cursor-pointer items-center gap-3 rounded-lg border border-gray-800 bg-gray-950/50 px-3 py-2 transition hover:border-gray-700"
                  >
                    <input
                      type="checkbox"
                      name="addon_ids"
                      value={a.id}
                      checked={addons.includes(a.id)}
                      onChange={(e) =>
                        setAddons((prev) =>
                          e.target.checked ? [...prev, a.id] : prev.filter((x) => x !== a.id)
                        )
                      }
                      className="h-4 w-4 shrink-0 accent-blue-600"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm text-gray-200">{a.name}</span>
                      {a.description ? (
                        <span className="block truncate text-xs text-gray-600">{a.description}</span>
                      ) : null}
                    </span>
                    <span className="shrink-0 text-sm tabular-nums text-gray-300">
                      {fmtMoney(a.monthly_price ?? 0)}
                    </span>
                  </label>
                ))}
              </div>
            ) : activeAddons.length === 0 ? (
              <p className="text-sm text-gray-600">No additional services on this account.</p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {activeAddons.map((a) => (
                  <span
                    key={a.id}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-green-500/15 px-2.5 py-1 text-xs font-medium text-green-400"
                  >
                    {a.name}
                    {money ? (
                      <span className="text-green-500/70">{fmtMoney(a.monthly_price ?? 0)}</span>
                    ) : null}
                  </span>
                ))}
              </div>
            )}

            {money ? (
              <div className="mt-3 flex items-center justify-between border-t border-gray-800 pt-3">
                <span className="text-xs text-gray-500">Total additional services</span>
                <span className="text-sm font-semibold tabular-nums text-white">
                  {fmtMoney(addonTotal)}/mo
                </span>
              </div>
            ) : null}
          </div>
        </section>
      ) : null}
    </form>
  )
}
