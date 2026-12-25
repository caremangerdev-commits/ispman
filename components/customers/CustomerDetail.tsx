'use client'

import { createContext, useActionState, useContext, useEffect, useRef, useState } from 'react'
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
import { CustomerTabBar, setCustomerTab, TabLink, useCustomerTab } from '@/components/customers/CustomerTabs'
import { LiveSpeed } from '@/components/customers/LiveSpeed'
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
import { checkCustomerOnline } from '@/app/actions/customer-live'
import type { LiveSession } from '@/lib/network/live-session'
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
import type { CustomerAccessPoint } from '@/lib/network/site-radios'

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
  'w-full rounded-md border border-gray-700 bg-gray-800 px-2.5 py-1.5 text-sm text-white outline-none transition focus:border-blue-500 focus:ring-1 focus:ring-blue-500/40'

// Every date on this card is a calendar date — a DATE column, or the expiry
// radcheck holds — so they all go through lib/format.ts#formatDateOnly.

const TYPE_STYLES: Record<CustomerType, string> = {
  dhcp: 'bg-blue-500/15 text-blue-400',
  pppoe: 'bg-violet-500/15 text-violet-400',
  hotspot: 'bg-orange-500/15 text-orange-400',
}

function TypeBadge({ type }: { type: CustomerType }) {
  return (
    <span className={'rounded px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide ' + TYPE_STYLES[type]}>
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
 * NETWORK STATUS, ASKED OF THE ROUTER (25 Dec 2026). The card used to say
 * Online whenever the newest RADIUS login had no "ended" record, which some
 * routers never send, so customers showed Online for days after a reboot.
 * Now the page asks their router as it opens (checkCustomerOnline) and shows
 * what it said and when. RADIUS fills in only as "Last connected" while the
 * router answers, or when it cannot be reached.
 */
function LiveStatus({ customerId, radius }: { customerId: number; radius: RadiusStatus }) {
  const [live, setLive] = useState<LiveSession | null>(null)
  const [busy, setBusy] = useState(true)
  const run = () => {
    setBusy(true)
    checkCustomerOnline(customerId)
      .then(setLive)
      .catch(() => setLive({ state: 'unknown', reason: 'Could not check the router.', checkedAt: new Date().toISOString() }))
      .finally(() => setBusy(false))
  }
  useEffect(() => {
    let alive = true
    checkCustomerOnline(customerId)
      .then((r) => { if (alive) setLive(r) })
      .catch(() => { if (alive) setLive({ state: 'unknown', reason: 'Could not check the router.', checkedAt: new Date().toISOString() }) })
      .finally(() => { if (alive) setBusy(false) })
    return () => { alive = false }
  }, [customerId])

  const at = (iso: string) => formatInstant(new Date(iso), DEFAULT_TIME_ZONE, { hour: 'numeric', minute: '2-digit' })
  const last = radius.available && radius.lastSeen ? 'Last connected ' + timeAgo(radius.lastSeen) : 'Never connected'
  let value = 'Checking…'
  let tone: string | undefined = 'text-gray-400'
  let sub = 'Asking their router'
  if (!busy && live) {
    if (live.state === 'online') {
      value = 'Online now'
      tone = 'text-green-400'
      sub = [live.address, live.uptime ? 'on for ' + live.uptime : null, 'checked ' + at(live.checkedAt) + ' on ' + live.router].filter(Boolean).join(', ')
    } else if (live.state === 'offline') {
      value = 'Offline'
      tone = 'text-red-400'
      sub = 'Checked ' + at(live.checkedAt) + ': not connected' + (live.leaseOnly ? ' (address held, device not answering)' : '') + '. ' + last
    } else {
      value = 'Not checked'
      tone = undefined
      sub = live.reason + ' ' + last
    }
  }
  return (
    <Summary
      icon={Radio}
      label="Network status"
      value={value}
      tone={tone}
      sub={sub}
      actions={
        busy ? null : (
          <button type="button" onClick={run} className="rounded-md border border-gray-700 px-2 py-0.5 text-xs text-gray-300 hover:bg-gray-800">
            Check again
          </button>
        )
      }
    />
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

/**
 * How a card lays out its fields.
 *
 *   grid   two columns, the label above its value (Overview, Billing). Reads
 *          as a summary, and nothing is stretched across a wide card.
 *   rows   label left, value right, one per line (the narrow Connection card).
 *
 * WHILE EDITING, both put the label above a full-width, left-aligned box —
 * the label never sits beside a box it might be confused with.
 */
type Layout = 'grid' | 'rows'
const LayoutCtx = createContext<Layout>('rows')

function Card({
  title, icon: Icon, children, layout = 'rows', action, editing, className = '',
}: {
  title: string
  icon: React.ElementType
  children: React.ReactNode
  layout?: Layout
  /** The card's own Edit button, or Save/Cancel while it is being edited. */
  action?: React.ReactNode
  editing?: boolean
  className?: string
}) {
  return (
    <section
      data-editing={editing ? '' : undefined}
      className={
        'rounded-xl border bg-gray-900 ' +
        (editing ? 'border-blue-500/60 ring-1 ring-blue-500/30 ' : 'border-gray-800 ') +
        className
      }
    >
      <header className="flex items-center justify-between gap-2 border-b border-gray-800 px-4 py-2.5">
        <span className="flex min-w-0 items-center gap-2">
          <Icon className="h-4 w-4 shrink-0 text-gray-500" aria-hidden />
          <h2 className="truncate text-sm font-semibold text-white">{title}</h2>
          {editing ? (
            <span className="rounded bg-blue-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-blue-400">Editing</span>
          ) : null}
        </span>
        {action}
      </header>
      <LayoutCtx.Provider value={layout}>
        <dl
          className={
            layout === 'grid'
              ? 'grid grid-cols-1 gap-x-6 gap-y-3.5 p-4 sm:grid-cols-2'
              : 'divide-y divide-gray-800/70'
          }
        >
          {children}
        </dl>
      </LayoutCtx.Provider>
    </section>
  )
}

/** A small heading inside a grid card that groups the fields below it. */
function Group({ children }: { children: React.ReactNode }) {
  return (
    <p className="border-t border-gray-800 pt-3 text-xs font-semibold text-gray-400 first:border-t-0 first:pt-0 sm:col-span-2">
      {children}
    </p>
  )
}

/** Something wider than one field (a note, a toggle, a rule) inside a grid card. */
function Wide({ children }: { children: React.ReactNode }) {
  const layout = useContext(LayoutCtx)
  return layout === 'grid' ? <div className="-mx-4 sm:col-span-2">{children}</div> : <>{children}</>
}

const ROW_CLS = 'flex items-center justify-between gap-3 px-4 py-2.5 even:bg-gray-950/40'
const LABEL_CLS = 'shrink-0 text-[11px] font-medium uppercase tracking-wide text-gray-500'
const VALUE_CLS = 'min-w-0 flex-1 text-right text-sm font-medium text-white'
const EDIT_LABEL_CLS = 'mb-1 block text-xs font-medium text-gray-400'

/** One field: its value, or a box for it while its card is being edited. */
function Field({
  label, value, editing, control, wide, mono,
}: {
  label: string
  value: React.ReactNode
  editing?: boolean
  /** The edit control. Without one the field is read-only even while editing. */
  control?: React.ReactNode
  wide?: boolean
  mono?: boolean
}) {
  const layout = useContext(LayoutCtx)
  const edit = !!(editing && control)
  if (edit) {
    return (
      <div className={layout === 'grid' ? (wide ? 'sm:col-span-2' : '') : 'px-4 py-2.5'}>
        <dt className={EDIT_LABEL_CLS}>{label}</dt>
        <dd>{control}</dd>
      </div>
    )
  }
  if (layout === 'grid') {
    return (
      <div className={'min-w-0 ' + (wide ? 'sm:col-span-2' : '')}>
        <dt className="text-[11px] font-medium text-gray-500">{label}</dt>
        <dd className={'mt-0.5 break-words text-sm font-medium text-white ' + (mono ? 'font-mono text-[13px]' : '')}>{value}</dd>
      </div>
    )
  }
  return (
    <div className={ROW_CLS}>
      <dt className={LABEL_CLS}>{label}</dt>
      <dd className={VALUE_CLS + (mono ? ' font-mono text-xs tracking-tight' : '')}>{value}</dd>
    </div>
  )
}

/** A plain text box for Field. */
function Box({ name, defaultValue, type = 'text', mono, placeholder }: {
  name: string
  defaultValue?: string | number | null
  type?: string
  mono?: boolean
  placeholder?: string
}) {
  return (
    <input
      name={name}
      type={type}
      defaultValue={defaultValue ?? ''}
      placeholder={placeholder}
      className={inputCls + (mono ? ' font-mono' : '')}
    />
  )
}

function SaveButton({ disabled }: { disabled?: boolean }) {
  const { pending } = useFormStatus()
  return (
    <button
      type="submit"
      disabled={pending || disabled}
      className="rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-[#ffffff] transition hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
    >
      {pending ? 'Saving…' : 'Save changes'}
    </button>
  )
}

type BalanceAdjustment = { at: string; details: string }

/** The parts of the record edited one at a time, and the tab each lives on. */
type Section = 'customer' | 'billing' | 'connection' | 'services'
const SECTION_LABEL: Record<Section, string> = {
  customer: 'Customer information',
  billing: 'Billing information',
  connection: 'Connection',
  services: 'Additional services',
}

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
  accessPoint = null,
}: {
  /** The access point the customer's radio is connected to, when ISPMan found it. */
  accessPoint?: CustomerAccessPoint | null
  /** Equipment at the premises. Null before migration 0057, and the row hides. */
  devices?: CustomerDevice[] | null
  olts?: { id: number; name: string }[]
  customer: DetailCustomer
  /** Null when the role may not see the customer's money. */
  money: DetailMoney | null
  radius: RadiusStatus
  role: Role
  /** The plan catalogue, for the edit select. Empty without `money`. */
  servicePlans: ServicePlan[]
  additionalServices: AddonOption[]
  miscCategories: MiscCategory[]
  selectedAddonIds: number[]
  provisionPlan?: ProvisionPlan | null
}) {
  const { money: fmtMoney, moneyExact: fmtMoneyExact } = useMoney()

  const c = customer
  const balanceAdjustment = money?.balanceAdjustment ?? null
  const paymentCount = money?.paymentCount ?? 0
  const paymentsValue = money?.paymentsValue ?? 0

  // Mirrors the server-side checks in app/actions/customers.ts. Hiding a
  // control is presentation only; the action re-verifies before mutating.
  const mayEdit = can(role, 'edit_customer')
  const status = radius.status
  const networkDaysLeft = daysUntilDateOnly(radius.expiryDate)
  const ipLink = radius.ip ? ipHref(radius.ip) : null

  // What the customer owes: carried_balance, not `balance` (see the bill run
  // in app/actions/bulk.ts). `balance` only before migration 0011.
  const owed = !money ? 0 : c.billingAvailable ? money.carried_balance : Number(money.balance ?? 0)
  const credit = money && c.billingAvailable ? Number(money.account_credit ?? 0) : 0

  const mayNetwork = can(role, 'extend_disconnect_customer')
  const showProvision = can(role, 'provision_customer') && canProvision(status)
  const showReconnect = mayNetwork && canReconnect(status)
  const showExtend = mayNetwork && canExtendAccess(status)
  const showDisconnect = mayNetwork && canDisconnect(status)
  const mayDelete = can(role, 'delete_customer')
  const maySeeTech = can(role, 'view_customer_tech_info')
  const showCorrectExpiry = can(role, 'correct_expiry') && radius.available && radius.expiry !== null
  const showAdjustBalance = can(role, 'adjust_carried_balance') && c.billingAvailable && money !== null

  const [section, setSection] = useState<Section | null>(null)
  const [dirty, setDirty] = useState(false)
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
  const [priceAsk, setPriceAsk] = useState<{ to: number } | null>(null)
  const [customDown, setCustomDown] = useState('')
  const [customUp, setCustomUp] = useState('')

  const [state, formAction] = useActionState<ActionResult | null, FormData>(updateCustomer, null)

  const resetFields = () => {
    setAuthType(c.customerType ?? 'dhcp')
    setMac(c.mac_address ?? '')
    setExpiryMode(c.expiryMode)
    setExpiryRule(c.expiryRule)
    setPlanId(c.servicePlanId ? String(c.servicePlanId) : '')
    setRate(String(Number(money?.monthly_rate ?? 0)))
    setPriceAsk(null)
    setAddons(selectedAddonIds)
    setFormKey((k) => k + 1)
  }

  // Leave edit mode once a save succeeds. Adjusted during render rather than in
  // an effect to avoid a cascading re-render.
  const [seenState, setSeenState] = useState(state)
  if (state !== seenState) {
    setSeenState(state)
    if (state?.ok) {
      setSection(null)
      setDirty(false)
    }
  }

  // Leaving the page with an unsaved change asks first.
  useEffect(() => {
    if (!dirty) return
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault()
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  const name = [c.first_name, c.last_name].filter(Boolean).join(' ') || 'Unnamed customer'
  const initials =
    ((c.first_name ?? '').trim().charAt(0) + (c.last_name ?? '').trim().charAt(0)).toUpperCase() || '#'
  const tab = useCustomerTab()

  // Without money there is no Billing tab, so the service card lives on Overview.
  const billingTab = money ? 'billing' : 'overview'
  const showCustomer = tab === 'overview' || section === 'customer'
  const showBilling = tab === billingTab || section === 'billing'
  const showSnapshot = !!money && tab === 'overview'
  const showNetwork = tab === 'network' || section === 'connection'
  const showServices = tab === 'services' || section === 'services'

  const startEdit = (s: Section) => {
    resetFields()
    setDirty(false)
    setSection(s)
  }
  const cancel = () => {
    resetFields()
    setDirty(false)
    setSection(null)
  }

  /** The header's Edit opens the section of the tab on show. */
  const editHere = () => {
    const s: Section =
      tab === 'billing' ? 'billing' : tab === 'network' ? 'connection' : tab === 'services' ? 'services' : 'customer'
    if (s === 'customer' && tab !== 'overview') setCustomerTab('overview')
    startEdit(s)
  }

  /** A card's own Edit button; Save and Cancel while that card is open. */
  const cardAction = (s: Section, allowed = mayEdit) =>
    !allowed ? null : section === s ? (
      <span className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={cancel}
          className="rounded-lg bg-gray-800 px-3 py-1.5 text-xs font-semibold text-gray-300 transition hover:bg-gray-700"
        >
          Cancel
        </button>
        <SaveButton disabled={!dirty} />
      </span>
    ) : section === null ? (
      <button
        type="button"
        onClick={() => startEdit(s)}
        className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold text-blue-400 transition hover:bg-blue-500/10"
      >
        <Pencil className="h-3.5 w-3.5" aria-hidden />
        Edit
      </button>
    ) : null

  const ed = (s: Section) => section === s

  /**
   * Picking a plan changes the speed. The price is asked, not assumed (owner,
   * 13 Dec 2026): a customer moved to a faster plan may be on a deal, so the
   * rate only changes when the person editing says so.
   */
  function choosePlan(value: string) {
    setPlanId(value)
    if (value === 'custom') {
      setPriceAsk(null)
      setCustomDown(String(c.servicePlan?.speed_down_mbps ?? ''))
      setCustomUp(String(c.servicePlan?.speed_up_mbps ?? ''))
      return
    }
    const plan = servicePlans.find((p) => String(p.id) === value)
    const to = plan ? Number(plan.monthly_price) : NaN
    setPriceAsk(plan && Number.isFinite(to) && to !== Number(rate) ? { to } : null)
  }

  const showPppoeFields = authType === 'pppoe' || authType === 'hotspot'
  const activeAddons = additionalServices.filter((a) => addons.includes(a.id))
  const addonTotal = activeAddons.reduce((sum, a) => sum + Number(a.monthly_price ?? 0), 0)

  const expiryValue = radius.expiryDate ? (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {formatDateOnly(radius.expiryDate)}
      <span className={'text-xs ' + (networkDaysLeft !== null && networkDaysLeft < 0 ? 'text-red-400' : 'text-gray-500')}>
        ({networkDaysLeft !== null && networkDaysLeft < 0 ? Math.abs(networkDaysLeft) + 'd overdue' : networkDaysLeft + 'd left'})
      </span>
    </span>
  ) : (
    <span className="text-gray-500">—</span>
  )

  return (
    <div className="space-y-4">
      {/* The header's network actions (Reconnect, Disconnect) post this id. */}
      <form className="space-y-4">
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
              {c.customerType ? <TypeBadge type={c.customerType} /> : null}
              {c.customerCategory ? <span className="capitalize">{c.customerCategory}</span> : null}
              {c.accountNumber ? <span>Account {c.accountNumber}</span> : <span>#{c.id}</span>}
            </div>
          </div>
        </div>

        {section === null ? (
          <div className="flex flex-wrap items-center gap-1.5">
            {can(role, 'record_payment') ? (
              <Link
                href={'/dashboard/payments/new?customer=' + c.id}
                className="inline-flex items-center gap-1.5 rounded-lg bg-green-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-green-500"
              >
                <Wallet className="h-4 w-4" aria-hidden />
                Record payment
              </Link>
            ) : null}

            {showProvision && provisionPlan ? (
              <ProvisionModal customerId={c.id} customerName={name} plan={provisionPlan} />
            ) : null}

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
                onClick={editHere}
                className="inline-flex items-center gap-1 rounded-lg bg-gray-800 px-3 py-1.5 text-xs font-semibold text-gray-300 transition hover:bg-gray-700"
              >
                <Pencil className="h-3.5 w-3.5" aria-hidden />
                Edit
              </button>
            ) : null}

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
                {showCorrectExpiry ? (
                  <CorrectExpiryModal
                    customerId={c.id}
                    customerName={name}
                    radiusExpiry={radius.expiry}
                    radiusExpiryDate={radius.expiryDate}
                  />
                ) : null}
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
          </div>
        ) : null}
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

      </form>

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
              showAdjustBalance && section === null ? (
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
        <LiveStatus customerId={c.id} radius={radius} />
      </div>

      <CustomerTabBar hide={money ? [] : ['billing']} />

      {/* THE EDIT FORM. The balance buttons above sit outside it: their pop-ups
          carry forms of their own, which must not live inside this one. */}
    <form
      key={formKey}
      action={formAction}
      className="space-y-4"
      onChange={() => section && setDirty(true)}
      onClickCapture={(e) => {
        // A button inside the card being edited (expiry mode, GPS capture, a
        // price answer) changes the record without a change event.
        const t = e.target as HTMLElement
        const btn = t.closest('button')
        if (section && btn && btn.type === 'button' && btn.closest('[data-editing]') && !/^(Cancel)$/.test(btn.textContent?.trim() ?? '')) {
          setDirty(true)
        }
      }}
    >
      <input type="hidden" name="id" value={c.id} />
      {/* Only the open card's fields are in the form; the save leaves the rest alone. */}
      <input type="hidden" name="partial" value="1" />
      {section === 'services' ? <input type="hidden" name="addons_section" value="1" /> : null}


      <div
        className={
          'grid items-start gap-4 lg:grid-cols-2 ' +
          (showCustomer || (showBilling && billingTab === 'overview') || showSnapshot ? '' : 'hidden')
        }
      >
        {/* ---------------- Customer Information ---------------- */}
        <Card
          title="Customer Information"
          icon={MapPin}
          layout="grid"
          editing={ed('customer')}
          action={cardAction('customer')}
          className={showCustomer ? '' : 'hidden'}
        >
          <Group>Contact</Group>
          <Field label="First name" value={c.first_name ?? '—'} editing={ed('customer')} control={<Box name="first_name" defaultValue={c.first_name} />} />
          <Field label="Last name" value={c.last_name ?? '—'} editing={ed('customer')} control={<Box name="last_name" defaultValue={c.last_name} />} />
          <Field label="Phone" value={c.phone ?? '—'} editing={ed('customer')} control={<Box name="phone" type="tel" defaultValue={c.phone} />} />
          <Field
            label="Email"
            value={c.email ?? <span className="text-gray-500">No email address</span>}
            editing={ed('customer')}
            control={<Box name="email" type="email" defaultValue={c.email} />}
          />
          <Field label="Address" wide value={c.address ?? '—'} editing={ed('customer')} control={<Box name="address" defaultValue={c.address} />} />
          <Field
            label="GPS"
            wide
            value={<GpsLink value={c.gps} />}
            editing={ed('customer')}
            control={<GpsField id="customer-gps" name="gps" existing={c.gps} />}
          />

          <Group>Account</Group>
          {c.accountNumber ? <Field label="Account number" value={c.accountNumber} mono /> : null}
          {c.taxIdAvailable ? (
            <Field
              label={c.taxIdLabel}
              value={c.taxId ?? '—'}
              mono
              editing={ed('customer')}
              control={<Box name="tax_id" defaultValue={c.taxId} mono />}
            />
          ) : null}
          <Field label="Date added" value={formatDateOnly(c.date_added)} />
          {c.catalogAvailable ? (
            <>
              <Field
                label="Connection type"
                editing={ed('customer')}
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
              <Field
                label="Customer category"
                editing={ed('customer')}
                value={c.customerCategory ? CUSTOMER_CATEGORY_LABELS[c.customerCategory] : '—'}
                control={
                  <select name="customer_category" defaultValue={c.customerCategory ?? 'residential'} className={inputCls}>
                    {CUSTOMER_CATEGORIES.map((t) => (
                      <option key={t} value={t}>{CUSTOMER_CATEGORY_LABELS[t]}</option>
                    ))}
                  </select>
                }
              />
              <Field
                label="Misc category"
                editing={ed('customer')}
                value={c.miscCategoryName ?? '—'}
                control={
                  <select name="misc_category_id" defaultValue={c.miscCategoryId ? String(c.miscCategoryId) : ''} className={inputCls}>
                    <option value="">None</option>
                    {miscCategories.map((m) => (
                      <option key={m.id} value={m.id}>{m.name}</option>
                    ))}
                  </select>
                }
              />
              <Field
                label="Notes"
                wide
                editing={ed('customer')}
                value={<span className="whitespace-pre-wrap font-normal text-gray-300">{c.notes || '—'}</span>}
                control={
                  <textarea
                    name="notes"
                    rows={3}
                    defaultValue={c.notes ?? ''}
                    placeholder="Add notes about this customer..."
                    className={inputCls + ' resize-y'}
                  />
                }
              />
            </>
          ) : null}

          {/* Not part of editing: a customer's own request, honoured in one click. */}
          {c.smsAvailable || c.emailAvailable ? <Group>Messages</Group> : null}
          {c.smsAvailable ? (
            <Wide>
              <SmsOptOut customerId={c.id} optedOut={c.smsOptedOut} canEdit={mayEdit} hasAddress={!!c.phone} />
            </Wide>
          ) : null}
          {c.emailAvailable ? (
            <Wide>
              <ChannelOptOut customerId={c.id} channel="email" optedOut={c.emailOptedOut} canEdit={mayEdit} hasAddress={!!c.email} />
            </Wide>
          ) : null}
        </Card>

        {/* ---------------- Billing at a glance (Overview) ---------------- */}
        {money ? (
          <section className={'rounded-xl border border-gray-800 bg-gray-900 ' + (showSnapshot && section !== 'billing' ? '' : 'hidden')}>
            <header className="flex items-center justify-between gap-2 border-b border-gray-800 px-4 py-2.5">
              <span className="flex items-center gap-2">
                <Wallet className="h-4 w-4 text-gray-500" aria-hidden />
                <h2 className="text-sm font-semibold text-white">Billing</h2>
              </span>
              <TabLink tab="billing">Billing details</TabLink>
            </header>
            <LayoutCtx.Provider value="grid">
              <dl className="grid grid-cols-2 gap-x-6 gap-y-3.5 p-4">
                <Field label="Plan" value={c.servicePlan ? c.servicePlan.name : 'No plan'} />
                <Field label="Speed" value={c.servicePlan ? c.servicePlan.speed_down_mbps + ' / ' + c.servicePlan.speed_up_mbps + ' Mbps' : '—'} />
                {c.billingAvailable ? <Field label="Bill day" value={money.bill_date ? 'Day ' + money.bill_date : '—'} /> : null}
                <Field label="Cut-off day" value={c.cut_off_date ? 'Day ' + c.cut_off_date : '—'} />
                {c.billingAvailable ? (
                  <Field
                    label="Last billed"
                    value={money.lastCharge ? monthLabel(money.lastCharge.periodStart) : formatDateOnly(money.last_billed_date)}
                  />
                ) : null}
                <Field label="Expiry mode" value={EXPIRY_MODE_LABELS[c.expiryMode]} />
              </dl>
            </LayoutCtx.Provider>
          </section>
        ) : null}

        {/* No-money roles: the service card sits on Overview beside the contact details. */}
        {!money ? billingCard() : null}
      </div>

      {money ? <div className={showBilling ? '' : 'hidden'}>{billingCard()}</div> : null}

      {/* ---------------- Network: connection left, equipment right ---------------- */}
      <div className={'grid items-start gap-4 lg:grid-cols-5 ' + (showNetwork ? '' : 'hidden')}>
        {maySeeTech ? (
          <div className="min-w-0 space-y-4 lg:col-span-2">
            <Card title="Connection" icon={Radio} editing={ed('connection')} action={cardAction('connection')}>
              <Field
                label="Authentication type"
                editing={ed('connection')}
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
              <Field
                label="Access point"
                value={
                  accessPoint ? (
                    <span className="inline-flex flex-col">
                      <Link
                        href={'/dashboard/network/sites' + (accessPoint.siteId != null ? '?site=' + accessPoint.siteId : '')}
                        className="font-semibold text-blue-400 hover:text-blue-300"
                        title="Connected to this access point when it was last read"
                      >
                        {accessPoint.name}
                      </Link>
                      <span className="font-mono text-[12px] font-normal text-gray-500">
                        {[accessPoint.ip, accessPoint.site].filter(Boolean).join(' · ') || '—'}
                        {accessPoint.status === 'down' ? <span className="ml-1 font-sans font-semibold text-red-400">offline</span> : null}
                      </span>
                      {c.accessPoint && c.accessPoint.trim() && c.accessPoint.trim() !== accessPoint.name ? (
                        <span className="text-[11px] font-normal text-gray-500">On file: {c.accessPoint}</span>
                      ) : null}
                    </span>
                  ) : (
                    c.accessPoint ?? '—'
                  )
                }
                editing={ed('connection')}
                control={<Box name="access_point" defaultValue={c.accessPoint} />}
              />
              <Field
                label={'MAC address' + (ed('connection') && authType === 'pppoe' ? ' (optional)' : '')}
                editing={ed('connection')}
                value={<MacAddressInput mode="display" value={c.mac_address ?? ''} className="justify-end" />}
                control={<MacAddressInput name="mac_address" value={mac} onChange={setMac} />}
              />

              {devices && section === null ? (
                <CustomerDevices
                  customerId={c.id}
                  customerName={name}
                  customerMac={c.mac_address}
                  customerIp={radius.ip ?? null}
                  devices={devices}
                  olts={olts}
                  canEdit={mayEdit}
                />
              ) : null}

              {ed('connection') && showPppoeFields ? (
                <>
                  <Field
                    label="PPPoE username"
                    editing
                    value={null}
                    control={<input name="pppoe_username" defaultValue={c.pppoeUsername ?? ''} autoComplete="off" className={inputCls + ' font-mono'} />}
                  />
                  <Field
                    label="PPPoE password"
                    editing
                    value={null}
                    control={
                      <div className="relative">
                        <input
                          name="pppoe_password"
                          type={showPassword ? 'text' : 'password'}
                          placeholder="Leave blank to keep"
                          autoComplete="new-password"
                          className={inputCls + ' pr-8'}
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
                    }
                  />
                </>
              ) : null}

              {!ed('connection') && c.pppoeUsername ? <Field label="PPPoE username" value={c.pppoeUsername} mono /> : null}

              <Field
                label={radius.onlineUnknown ? 'Last login' : 'Last connected'}
                value={
                  radius.lastSeen ? (
                    <span>
                      {formatInstant(radius.lastSeen, DEFAULT_TIME_ZONE, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })}
                    </span>
                  ) : (
                    <span className="text-gray-500">Never</span>
                  )
                }
              />
              {radius.onlineUnknown ? (
                <div className="px-4 py-2.5">
                  <p className="text-[11px] leading-snug text-gray-500">
                    Their router does not report when a customer goes offline. Network status at the top asks the
                    router directly; Last login is the last time the router let them on.
                  </p>
                </div>
              ) : null}
              {radius.ip ? (
                <Field
                  label="IP address"
                  mono
                  value={
                    ipLink ? (
                      <a href={ipLink} target="_blank" rel="noopener noreferrer" className="text-blue-400 transition hover:text-blue-300 hover:underline">
                        {radius.ip}
                      </a>
                    ) : (
                      radius.ip
                    )
                  }
                />
              ) : null}
              {/* Only a real figure: DHCP sessions carry no byte counts here. */}
              {radius.bytesThisMonth ? (
                <Field
                  label="Data used (month)"
                  value={
                    <>
                      {formatBytes(radius.bytesThisMonth)}
                      {radius.sessionsThisMonth ? (
                        <span className="ml-1.5 text-[11px] text-gray-600">
                          {radius.sessionsThisMonth} session{radius.sessionsThisMonth === 1 ? '' : 's'}
                        </span>
                      ) : null}
                    </>
                  }
                />
              ) : null}

              {!radius.available ? (
                <div className="px-4 py-3">
                  <p className="flex items-start gap-1.5 text-[11px] leading-snug text-amber-400/80">
                    <Activity className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
                    <span>Could not reach the network. The figures above are unknown, not zero.</span>
                  </p>
                </div>
              ) : status === 'unprovisioned' ? (
                <div className="px-4 py-3">
                  <p className="flex items-start gap-1.5 text-[11px] leading-snug text-amber-400/80">
                    <Activity className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
                    <span>
                      This customer is not in the network registry, so they cannot get online.{' '}
                      {showProvision ? 'Use Provision to write their registry entry.' : 'A CSR or manager can provision this account.'}
                    </span>
                  </p>
                </div>
              ) : null}
            </Card>
            {tab === 'network' ? <LiveSpeed customerId={c.id} /> : null}
          </div>
        ) : null}
        <div className={'min-w-0 ' + (maySeeTech ? 'lg:col-span-3' : 'lg:col-span-5')}>
          <CustomerEquipment devices={devices ?? null} customerId={c.id} currentIp={radius.ip ?? null} oltNames={Object.fromEntries(olts.map((o) => [o.id, o.name]))} />
        </div>
      </div>

      {/* ---------------- Additional Services ---------------- */}
      {c.catalogAvailable ? (
        <section
          data-editing={ed('services') ? '' : undefined}
          className={
            'rounded-xl border bg-gray-900 ' +
            (ed('services') ? 'border-blue-500/60 ring-1 ring-blue-500/30 ' : 'border-gray-800 ') +
            (showServices ? '' : 'hidden')
          }
        >
          <header className="flex items-center justify-between gap-3 border-b border-gray-800 px-4 py-2.5">
            <span className="flex items-center gap-2">
              <Package className="h-4 w-4 text-gray-500" aria-hidden />
              <h2 className="text-sm font-semibold text-white">Additional Services</h2>
              <span className="text-xs text-gray-500">{activeAddons.length} active</span>
            </span>
            {cardAction('services', mayEdit && money !== null)}
          </header>

          <div className="p-4">
            {ed('services') && money ? (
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
                        setAddons((prev) => (e.target.checked ? [...prev, a.id] : prev.filter((x) => x !== a.id)))
                      }
                      className="h-4 w-4 shrink-0 accent-blue-600"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm text-gray-200">{a.name}</span>
                      {a.description ? <span className="block truncate text-xs text-gray-600">{a.description}</span> : null}
                    </span>
                    <span className="shrink-0 text-sm tabular-nums text-gray-300">{fmtMoney(a.monthly_price ?? 0)}</span>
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
                    {money ? <span className="text-green-500/70">{fmtMoney(a.monthly_price ?? 0)}</span> : null}
                  </span>
                ))}
              </div>
            )}

            {money ? (
              <div className="mt-3 flex items-center justify-between border-t border-gray-800 pt-3">
                <span className="text-xs text-gray-500">Total additional services</span>
                <span className="text-sm font-semibold tabular-nums text-white">{fmtMoney(addonTotal)}/mo</span>
              </div>
            ) : null}
          </div>
        </section>
      ) : null}

      {/* While a card is open, its Save stays in reach however far down the page is scrolled. */}
      {section ? (
        <div className="fixed bottom-4 right-4 z-40 flex max-w-[calc(100vw-2rem)] flex-wrap items-center gap-4 rounded-xl border border-blue-500/40 bg-gray-900 px-4 py-2.5 shadow-2xl sm:right-6">
          <p className="text-sm text-gray-300">
            Editing <span className="font-semibold text-white">{SECTION_LABEL[section]}</span>
            <span className="ml-2 text-xs text-gray-500">{dirty ? 'Unsaved changes' : 'No changes yet'}</span>
          </p>
          <span className="flex items-center gap-2">
            <button
              type="button"
              onClick={cancel}
              className="inline-flex items-center gap-1 rounded-lg bg-gray-800 px-3 py-1.5 text-xs font-semibold text-gray-300 transition hover:bg-gray-700"
            >
              <X className="h-3.5 w-3.5" aria-hidden />
              Cancel
            </button>
            <SaveButton disabled={!dirty} />
          </span>
        </div>
      ) : null}
    </form>
    </div>
  )

  /** The full billing card: on the Billing tab (or Overview for a role without money). */
  function billingCard() {
    const editing = ed('billing')
    return (
      <Card
        title={money ? 'Billing Information' : 'Service'}
        icon={money ? Wallet : Wifi}
        layout="grid"
        editing={editing}
        action={cardAction('billing')}
        className={!money && !showBilling ? 'hidden' : ''}
      >
        {c.catalogAvailable ? (
          <Field
            label="Service plan"
            wide={editing}
            editing={editing && money !== null}
            value={c.servicePlan ? describePlan(c.servicePlan) : '—'}
            control={
              <div className="space-y-2">
                <select name="service_plan_id" value={planId} onChange={(e) => choosePlan(e.target.value)} className={inputCls}>
                  <option value="">No plan</option>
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
                      <input name="custom_down_mbps" type="number" min="0.5" step="0.5" required value={customDown} onChange={(e) => setCustomDown(e.target.value)} className={inputCls + ' mt-1'} />
                    </label>
                    <label className="text-xs text-gray-400">
                      Upload (Mbps)
                      <input name="custom_up_mbps" type="number" min="0.5" step="0.5" required value={customUp} onChange={(e) => setCustomUp(e.target.value)} className={inputCls + ' mt-1'} />
                    </label>
                    <p className="col-span-2 text-[11px] text-gray-500">
                      Takes effect on the router when you save. Set the monthly rate below if the price changes too.
                    </p>
                  </div>
                ) : null}
                {priceAsk ? (
                  <div className="rounded-lg border border-blue-500/40 bg-blue-500/10 px-3 py-2 text-xs text-gray-200">
                    <p>Change the monthly rate from {fmtMoney(Number(rate) || 0)} to {fmtMoney(priceAsk.to)} as well?</p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setRate(String(priceAsk.to))
                          setPriceAsk(null)
                        }}
                        className="rounded-md bg-blue-600 px-2.5 py-1 font-semibold text-[#ffffff] hover:bg-blue-500"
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
            <Field
              label="Monthly rate"
              editing={editing}
              value={fmtMoney(money.monthly_rate)}
              control={<input name="monthly_rate" type="number" value={rate} onChange={(e) => setRate(e.target.value)} className={inputCls} />}
            />
            <Field
              label="Balance"
              value={
                <span className="inline-flex flex-wrap items-center gap-2">
                  <span className={owed > 0 ? 'text-orange-400' : owed < 0 ? 'text-emerald-400' : 'text-gray-200'}>{fmtMoneyExact(owed)}</span>
                  {credit > 0 ? <span className="text-[11px] text-gray-500">+ {fmtMoneyExact(credit)} credit</span> : null}
                  {/* NEVER SILENT: a typed balance is marked as one. See lib/data/balance-adjustments.ts. */}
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
            {c.billingAvailable ? (
              <>
                <Field
                  label="Bill day"
                  value={money.bill_date ? 'Day ' + money.bill_date + ' of each month' : '—'}
                  editing={editing}
                  control={<Box name="bill_date" type="number" defaultValue={money.bill_date} />}
                />
                <Field
                  label="Last billed"
                  value={
                    money.lastCharge
                      ? monthLabel(money.lastCharge.periodStart) + ' (charged ' + formatDateOnly(money.lastCharge.chargedOn) + ')'
                      : formatDateOnly(money.last_billed_date)
                  }
                />
              </>
            ) : null}
          </>
        ) : null}

        <Field
          label="Cut-off day"
          value={c.cut_off_date ? 'Day ' + c.cut_off_date : '—'}
          editing={editing}
          control={<Box name="cut_off_date" type="number" defaultValue={c.cut_off_date} />}
        />
        <Field label="Expiry date" value={expiryValue} />

        <Wide>
          <div className="border-t border-gray-800 px-4 pt-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-[11px] font-medium text-gray-500">Expiry mode</span>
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
                        (expiryMode === m ? 'bg-blue-600 text-[#ffffff]' : 'bg-gray-800 text-gray-400 hover:bg-gray-700 hover:text-gray-200')
                      }
                    >
                      {EXPIRY_MODE_LABELS[m]}
                    </button>
                  ))}
                </span>
              ) : (
                <span className="text-sm font-medium text-white">{EXPIRY_MODE_LABELS[c.expiryMode]}</span>
              )}
            </div>
            <p className="mt-1 text-[11px] leading-snug text-gray-500">{EXPIRY_MODE_HELP[editing ? expiryMode : c.expiryMode]}</p>
          </div>
        </Wide>

        {c.expiryRuleAvailable ? (
          <Wide>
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
          </Wide>
        ) : null}
      </Card>
    )
  }
}
