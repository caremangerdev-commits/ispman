'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'

import { logEvent } from '@/lib/audit'
import { allocateAccountNumber } from '@/lib/data/account-numbers'
import { BALANCE_ADJUSTED } from '@/lib/data/balance-adjustments'
import { isEmail } from '@/lib/email'
import { notifyDisconnection } from '@/lib/sms/notify'
import {
  CUSTOMER_DELETED, CUSTOMER_UPDATED, encodeChanges, FIELD_LABELS, REDACTED,
  safeValue, sameValue,
  type FieldChange,
} from '@/lib/customer-changes'
import { formatCurrencyExact } from '@/lib/format'
import { parseGps } from '@/lib/gps'
import { can, type Permission } from '@/lib/permissions'
import { parseYmd, toExpiryRule } from '@/lib/billing'
import { syncPlanSpeedsQuietly } from '@/lib/radius/speeds'
import { getDefaultBillDate, getDefaultMonthlyRate, getExpiryClock } from '@/lib/data/company'
import { describeMacHolders, findMacHolders, type MacHolder } from '@/lib/data/mac-holders'
import { FIRST_MONTH_EVENTS, provisionPlan, type ProvisionPlan } from '@/lib/data/provision'
import { canonicalMac } from '@/lib/mac'
import { applyExpiryClock, normaliseUsername, radiusIdentity, usesLogin } from '@/lib/radius/format'
import { getSchemaCapabilities } from '@/lib/schema'
import {
  ACTION_EVENT_TYPE, applyRadiusWrite, networkEventDetails, networkFailureDetails,
  reconnectExpiry, type RadiusAction,
} from '@/lib/radius/operations'
import { getSession } from '@/lib/session'
import { tenantClient } from '@/lib/supabase/tenant'
import { getRadiusStatus, radiusConfigured, removeFromRadius } from '@/lib/radius-db'
import { setLoginPassword } from '@/lib/hotspot/radius'
import { kickCustomer, unblockCustomer } from '@/lib/network/kick'
import {
  toConnectionType, toCustomerCategory, toCustomerType, toExpiryMode,
} from '@/lib/types'

/**
 * Every mutation re-checks its own permission.
 *
 * Hiding a button only removes the obvious path — a server action is a public
 * POST endpoint, so authorization has to live here too, not just in the UI.
 */
async function authorize(permission: Permission) {
  const session = await getSession()
  if (!can(session.profile.role, permission)) {
    throw new Error(
      'Forbidden: role "' + session.profile.role + '" lacks ' + permission + '.'
    )
  }
  return session
}

/**
 * React resets an uncontrolled form once a function action resolves, so a
 * rejected submission would otherwise wipe everything the user typed. Failed
 * results carry the submitted values back so the form can re-seed its
 * defaultValues and the user only has to fix the offending field.
 */
export type SubmittedValues = Record<string, string>

/** Per-field messages so the form can mark the offending inputs. */
export type FieldErrors = Record<string, string>

export type ActionResult =
  | { ok: true }
  | {
      ok: false
      error: string
      values?: SubmittedValues
      fieldErrors?: FieldErrors
      /** Who already holds the MAC, so the form can link to them. */
      macHolders?: MacHolder[]
    }

const KEEP_FIELDS = [
  'first_name', 'last_name', 'phone', 'email', 'address', 'gps',
  'mac_address', 'monthly_rate', 'cut_off_date',
  'customer_type', 'pppoe_username', 'pppoe_password', 'access_point',
  'bill_date',
]

function submitted(fd: FormData): SubmittedValues {
  const out: SubmittedValues = {}
  for (const key of KEEP_FIELDS) {
    const v = fd.get(key)
    if (typeof v === 'string') out[key] = v
  }
  return out
}

const str = (fd: FormData, key: string) => {
  const v = fd.get(key)
  return typeof v === 'string' ? v.trim() : ''
}

const numOrNull = (fd: FormData, key: string) => {
  const v = str(fd, key)
  if (!v) return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

/**
 * The form fields that decide what a customer pays. A role without
 * view_customer_billing_history is never shown them, so they arrive from such
 * a role only in a post made by hand — updateCustomer refuses it.
 *
 * createCustomer refuses only the first two. A plan and add-ons picked while
 * signing someone up overwrite no arrangement: the rate is then the plan's list
 * price, set by the server, which is what the office would have typed.
 */
const MONEY_FORM_FIELDS = ['monthly_rate', 'bill_date', 'service_plan_id', 'addon_ids']
const MONEY_FIELDS_ON_CREATE = ['monthly_rate', 'bill_date']

/**
 * What a customer signed up by a role without money is charged: their plan's
 * list price, or the company's default rate when no plan was picked (0 when
 * there is neither — the office then sets it, as it would a typed 0).
 */
async function listRate(companyId: number, planId: number | null): Promise<number> {
  if (planId !== null) {
    const { data } = await tenantClient()
      .from('service_plans')
      .select('monthly_price')
      .eq('company_id', companyId)
      .eq('id', planId)
      .maybeSingle()
    const price = (data as { monthly_price: number | string | null } | null)?.monthly_price
    if (price !== null && price !== undefined) return Number(price)
  }
  return getDefaultMonthlyRate(companyId)
}

function todayYmd() {
  const d = new Date()
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).toISOString().slice(0, 10)
}

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

export async function createCustomer(
  _prev: ActionResult | null,
  formData: FormData
): Promise<ActionResult> {
  const { company, profile } = await authorize('add_customer')
  const caps = await getSchemaCapabilities()

  const values = submitted(formData)
  const fieldErrors: FieldErrors = {}
  const fail = (error: string, macHolders?: MacHolder[]): ActionResult =>
    ({ ok: false, error, values, fieldErrors, ...(macHolders ? { macHolders } : {}) })

  const first_name = str(formData, 'first_name')
  const last_name = str(formData, 'last_name')
  const phone = str(formData, 'phone')
  const email = str(formData, 'email')
  // In the stored form whatever separators were posted (lib/mac.ts). The form
  // already sends colons, but this is a public POST endpoint, and a MAC
  // compared in another spelling is invisible to the duplicate check below.
  const macTyped = str(formData, 'mac_address')
  const mac_address = canonicalMac(macTyped) ?? ''

  // A role without money (a technician) signs a customer up without seeing a
  // price: the form asks for no rate and no bill day, and the server fills in
  // the chosen plan's list price — or the company's default rate — and the
  // company's bill day. See MONEY_FORM_FIELDS.
  const mayMoney = can(profile.role, 'view_customer_billing_history')
  if (!mayMoney && MONEY_FIELDS_ON_CREATE.some((field) => formData.has(field))) {
    return fail('The rate and bill day are set by the office. Nothing was saved.')
  }
  const monthly_rate = mayMoney
    ? numOrNull(formData, 'monthly_rate')
    : await listRate(company.id, caps.catalog ? numOrNull(formData, 'service_plan_id') : null)
  const cut_off_date = numOrNull(formData, 'cut_off_date')
  const bill_date = mayMoney
    ? numOrNull(formData, 'bill_date')
    : (await getDefaultBillDate(company.id)) ?? 1
  const customerType = toCustomerType(str(formData, 'customer_type') || 'dhcp')
  const pppoe_username = str(formData, 'pppoe_username')
  const pppoe_password = str(formData, 'pppoe_password')

  // NOT REQUIRED TO CREATE A CUSTOMER (owner, 2 Nov 2026).
  //
  // DHCP and hotspot authenticate BY MAC, so a customer without one cannot be
  // put on the network — but that is a provisioning fact, not a reason to
  // refuse the record. A technician signs somebody up at the kitchen table
  // before the radio is mounted, and the MAC is the one thing they do not have
  // yet. Refusing the form at that point does not produce a MAC; it produces a
  // made-up one. Vernon's book carries 25 placeholder MACs that were invented
  // to get past this field, and each one is a row that looks provisioned and
  // is not.
  //
  // So the record is accepted without it and the customer stays unprovisioned
  // until a real MAC is added, which is what was already true in substance.
  // radiusIdentity() returns null for a customer with no MAC and every caller
  // already reads that as "not on the network".
  //
  // STILL MANDATORY BEFORE MIGRATION 0003, which is what drops the NOT NULL
  // constraint: without it a blank MAC fails in the database with a raw error
  // instead of a field message.
  const macRequired = !caps.connectionTypes

  if (!first_name) fieldErrors.first_name = 'First name is required.'
  if (!last_name) fieldErrors.last_name = 'Last name is required.'
  if (!phone) fieldErrors.phone = 'Phone number is required.'
  if (!str(formData, 'address')) fieldErrors.address = 'Address is required.'
  if (email && !isEmail(email)) {
    fieldErrors.email = 'Enter a valid email address.'
  }

  if (macRequired && !macTyped) {
    fieldErrors.mac_address = 'MAC address is required for ' + customerType.toUpperCase() + '.'
  } else if (macTyped && !mac_address) {
    fieldErrors.mac_address = 'MAC address must be in format XX:XX:XX:XX:XX:XX.'
  }

  if (customerType !== 'dhcp' && !pppoe_username) {
    fieldErrors.pppoe_username = 'Username is required for ' + customerType.toUpperCase() + '.'
  }

  if (monthly_rate === null || monthly_rate < 0) {
    fieldErrors.monthly_rate = 'Enter a monthly rate of 0 or more.'
  }

  // Optional everywhere. Only a value that was actually typed is checked —
  // blank means "no location recorded", which most customers legitimately are.
  const gpsRaw = str(formData, 'gps')
  const gps = gpsRaw ? parseGps(gpsRaw) : null
  if (gps && !gps.ok) fieldErrors.gps = gps.error
  if (cut_off_date !== null && (cut_off_date < 1 || cut_off_date > 28)) {
    fieldErrors.cut_off_date = 'Must be a day between 1 and 28.'
  }

  // Capped at 28, like the cut-off day: days 29-31 do not occur in every month,
  // so a bill day in that range is a billing cycle that skips February. The
  // database CHECK from 0011 still permits 1-31 and serviceExpiry still clamps
  // to the length of the target month — that is what keeps rows written before
  // this cap from rolling forward twice.
  //
  // Required of every customer now that there is one billing model.
  if (caps.billing) {
    if (bill_date === null) {
      fieldErrors.bill_date = 'A bill date is required.'
    } else if (bill_date < 1 || bill_date > 28) {
      fieldErrors.bill_date = 'Must be a day between 1 and 28.'
    }
  }

  if (Object.keys(fieldErrors).length > 0) {
    return fail('Please correct the highlighted fields.')
  }

  const db = tenantClient()

  // A MAC is the RADIUS username for DHCP/hotspot, so it must be unique.
  //
  // The holder is NAMED. "Already taken" alone sent staff to the search box to
  // find out by whom, and when that found nothing (it matched MACs only as
  // typed, see lib/search.ts#macForms) they were left with a MAC the system
  // refused and no way to see why.
  if (mac_address) {
    const holders = await findMacHolders(company.id, mac_address)
    if (holders === null) {
      return fail('Could not check whether that MAC address is already in use. Nothing was saved.')
    }
    if (holders.length > 0) {
      const who = describeMacHolders(holders)
      fieldErrors.mac_address = 'Already used by ' + who + '.'
      return fail('That MAC address is already used by ' + who + '.', holders)
    }
  }

  // Issued before the insert so the number lands with the row. Null when 0020
  // is not applied, or when the counter could not be taken — the column is
  // nullable exactly so a signup never fails for want of a number.
  const account_number = await allocateAccountNumber(company.id)

  const last_bill_date = todayYmd()

  // A blank cut-off day is the COMPANY'S, stated on the row the way the CSV
  // import states it (app/actions/import.ts) — never left to the column, whose
  // default is a 5 nobody chose (owner, 11 Oct 2026).
  let cutOffDay = cut_off_date
  if (cutOffDay === null) {
    const { data: companyDays } = await db
      .from('settings')
      .select('cut_off_date')
      .eq('company_id', company.id)
      .maybeSingle()
    cutOffDay = (companyDays as { cut_off_date: number | null } | null)?.cut_off_date ?? null
  }

  const row: Record<string, unknown> = {
    company_id: company.id,
    first_name,
    last_name,
    email: email || null,
    phone,
    address: str(formData, 'address') || null,
    gps: gps && gps.ok ? gps.value : null,
    mac_address: mac_address || null,
    monthly_rate,
    // `balance` is NOT written. It is the retired split's column and nothing
    // charges it; it keeps whatever default it carries until it is dropped.
    // See lib/billing.ts.
    cut_off_date: cutOffDay,
    // bill_due_date is deliberately absent. The column still exists but nothing
    // reads it; postpaid billing runs off bill_date. New rows take whatever
    // default the column carries rather than a value typed by an operator who
    // would reasonably expect it to mean something.
    last_bill_date,
    date_added: todayYmd(),
  }

  // Only send the 0003 columns when they exist, otherwise PostgREST rejects
  // the whole insert. See lib/schema.ts.
  if (caps.connectionTypes) {
    row.customer_type = customerType
    row.pppoe_username = pppoe_username || null
    row.pppoe_password = pppoe_password || null
    row.access_point = str(formData, 'access_point') || null
  }
  if (caps.billing) {
    // customers.billing_type is NOT written. Retired by migration 0024: the
    // billing model is the company's (settings.billing_type) and there is no
    // per-customer override. The column keeps its default for the row.
    row.bill_date = bill_date
    row.carried_balance = 0
    row.account_credit = 0
  }
  if (caps.catalog) {
    row.connection_type = toConnectionType(str(formData, 'connection_type'))
    row.customer_category = toCustomerCategory(str(formData, 'customer_category'))
    row.notes = str(formData, 'notes') || null
    row.misc_category_id = numOrNull(formData, 'misc_category_id')
    row.service_plan_id = numOrNull(formData, 'service_plan_id')
  }

  // New customers inherit the company-wide default; it can be overridden per
  // customer afterwards on the detail page.
  if (caps.expiryMode) {
    const { data: settings } = await db
      .from('settings')
      .select('default_expiry_mode')
      .eq('company_id', company.id)
      .maybeSingle()

    row.expiry_mode = toExpiryMode(
      (settings as { default_expiry_mode?: string | null } | null)?.default_expiry_mode
    )
  }

  if (caps.taxId) row.tax_id = str(formData, 'tax_id') || null
  if (caps.accountNumbers && account_number) row.account_number = account_number

  const { data, error } = await db.from('customers').insert(row).select('id').maybeSingle()

  if (error) return fail('Could not create customer: ' + error.message)

  const newId = (data as { id: number } | null)?.id ?? null
  const fullName = first_name + ' ' + last_name

  // A new customer already online (added after the install) gets their plan
  // speed on the router at once.
  if (newId && row.service_plan_id) await syncPlanSpeedsQuietly(company.id, [newId], profile.email)

  // Attach any add-ons ticked on the form. A failure here is reported but the
  // customer is already created, so it must not roll the whole thing back.
  if (caps.catalog && newId) {
    const addons = await syncAddons(company.id, newId, formData)
    // The change it reports is ignored here: a new customer's add-ons are part
    // of creating them, and customer_added already says the customer exists.
    if (!addons.ok) return addons.error
  }

  await logEvent({
    customerId: newId,
    type: 'customer_added',
    details:
      fullName + ' was added as a ' + customerType.toUpperCase() + ' customer by ' +
      (profile.first_name ?? 'an operator'),
    tag: '[customers]',
  })

  // Deliberately does NOT write to RADIUS. A new customer starts pending and is
  // provisioned by activateCustomer, so adding a record can never put rows into
  // the live radcheck table by itself.

  revalidatePath('/dashboard/customers')
  revalidatePath('/dashboard')

  const toast = '?toast=' + encodeURIComponent('Customer added successfully')
  redirect(newId ? '/dashboard/customers/' + newId + toast : '/dashboard/customers' + toast)
}

// ---------------------------------------------------------------------------
// Update
// ---------------------------------------------------------------------------

export async function updateCustomer(
  _prev: ActionResult | null,
  formData: FormData
): Promise<ActionResult> {
  const session = await authorize('edit_customer')
  const { company, profile } = session
  const caps = await getSchemaCapabilities()

  const id = numOrNull(formData, 'id')
  if (id === null) return { ok: false, error: 'Missing customer id.' }

  // WHAT A CUSTOMER PAYS IS CHANGED ONLY BY A ROLE THAT CAN SEE IT. Without
  // view_customer_billing_history (a technician) the record shows no rate, bill
  // day or prices and offers no plan or add-on choice, so the form posts none of
  // those fields — and every one of them is absent from the patch below rather
  // than written as blank, which would have wiped the customer's plan, rate and
  // add-ons on the first save of a MAC. A post that carries them anyway was put
  // together by hand, and is refused whole.
  const mayMoney = can(profile.role, 'view_customer_billing_history')
  if (!mayMoney && MONEY_FORM_FIELDS.some((field) => formData.has(field))) {
    return {
      ok: false,
      error: 'The plan, rate, add-ons and bill day are changed by the office. Nothing was saved.',
    }
  }

  // Stored form, as createCustomer: a MAC saved with dashes is a spelling no
  // other row uses, so no duplicate check or search would ever match it.
  const macTyped = str(formData, 'mac_address')
  const mac_address = canonicalMac(macTyped) ?? ''
  if (macTyped && !mac_address) {
    return { ok: false, error: 'MAC address must look like AA:BB:CC:DD:EE:FF.' }
  }

  // Re-validated here and not only in the capture control: a server action is a
  // public POST endpoint, and the same field also accepts coordinates pasted by
  // hand out of Google Maps. Blank clears the location, which is allowed.
  const gpsRaw = str(formData, 'gps')
  const gps = gpsRaw ? parseGps(gpsRaw) : null
  if (gps && !gps.ok) {
    return { ok: false, error: gps.error, fieldErrors: { gps: gps.error } }
  }

  // createCustomer rejected a malformed address and this did not, so an email
  // that could not be entered on the way in could be typed in on the way past.
  // Blank still clears the field, as it always has.
  const email = str(formData, 'email')
  if (email && !isEmail(email)) {
    const message = 'Enter a valid email address.'
    return { ok: false, error: message, fieldErrors: { email: message } }
  }

  const patch: Record<string, unknown> = {
    first_name: str(formData, 'first_name'),
    last_name: str(formData, 'last_name'),
    email: email || null,
    phone: str(formData, 'phone'),
    address: str(formData, 'address') || null,
    gps: gps && gps.ok ? gps.value : null,
    mac_address: mac_address || null,
    cut_off_date: numOrNull(formData, 'cut_off_date'),
    // bill_due_date is deliberately absent — see the note in createCustomer.
    // Patching it here would also have overwritten stored values with null the
    // moment the field stopped rendering.
  }
  if (mayMoney) patch.monthly_rate = numOrNull(formData, 'monthly_rate')

  // Keyed on presence rather than value: an unconditional patch would null out
  // a customer's bill day whenever the form that submitted never rendered the
  // field.
  //
  // AN EMPTY VALUE IS "LEAVE IT ALONE", NOT AN ERROR. The detail page now
  // renders this control for every customer rather than postpaid ones only, and
  // 338 rows written before the billing split was retired carry no bill day at
  // all — rejecting a blank would have made every one of those customers
  // impossible to edit at all, for any field.
  if (caps.billing && mayMoney && formData.has('bill_date')) {
    const raw = str(formData, 'bill_date')
    if (raw) {
      const bill_date = numOrNull(formData, 'bill_date')
      if (bill_date === null || bill_date < 1 || bill_date > 28) {
        return { ok: false, error: 'Bill date must be a day between 1 and 28.' }
      }
      patch.bill_date = bill_date
    }
  }

  if (caps.connectionTypes) {
    const customerType = toCustomerType(str(formData, 'customer_type') || 'dhcp')
    // Same rule as create (owner, 2 Nov 2026): a MAC is not required to hold a
    // customer record. Clearing one here takes the customer off the network at
    // the next sync rather than being refused — the same end state as a
    // customer created without one.
    patch.customer_type = customerType
    patch.pppoe_username = str(formData, 'pppoe_username') || null
    // Blank means "leave unchanged" so an edit does not silently wipe the
    // stored password just because the field rendered empty.
    const pw = str(formData, 'pppoe_password')
    if (pw) patch.pppoe_password = pw
    patch.access_point = str(formData, 'access_point') || null
  }

  if (caps.taxId) patch.tax_id = str(formData, 'tax_id') || null

  if (caps.catalog) {
    patch.connection_type = toConnectionType(str(formData, 'connection_type'))
    patch.customer_category = toCustomerCategory(str(formData, 'customer_category'))
    patch.notes = str(formData, 'notes') || null
    patch.misc_category_id = numOrNull(formData, 'misc_category_id')
    if (mayMoney) {
      if (str(formData, 'service_plan_id') === 'custom') {
        const custom = await customSpeedPlan(company.id, formData)
        if ('error' in custom) return { ok: false, error: custom.error }
        patch.service_plan_id = custom.id
      } else {
        patch.service_plan_id = numOrNull(formData, 'service_plan_id')
      }
    }
  }

  // Expiry mode changes who gets free days on a late renewal, so it needs the
  // service-lifecycle right rather than plain edit access.
  if (caps.expiryMode && can(profile.role, 'extend_disconnect_customer')) {
    const mode = str(formData, 'expiry_mode')
    if (mode) patch.expiry_mode = toExpiryMode(mode)
  }

  // The expiry rule (migration 0039): same right, same reason. Writes the rule
  // and NOTHING ELSE — not an expiry, not radcheck, not anniversary_day — so
  // changing it can never move anyone's current expiry. The next payment is the
  // first it applies to (lib/payments/service-payment.ts). Only present in the
  // form when the record offered the choice.
  if (caps.anniversaryExpiry && can(profile.role, 'extend_disconnect_customer')) {
    const rule = str(formData, 'expiry_rule')
    if (rule) patch.expiry_rule = toExpiryRule(rule)
  }

  // ONE SECTION AT A TIME. The record is edited card by card, and a card posts
  // only its own fields. With `partial` set, a field the form did not carry is
  // left exactly as stored instead of being written blank — otherwise saving a
  // phone number would wipe the plan, the MAC and everything else not on show.
  const partial = formData.has('partial')
  if (partial) {
    for (const key of Object.keys(patch)) {
      if (!formData.has(key)) delete patch[key]
    }
    if (Object.keys(patch).length === 0 && !formData.has('addons_section')) {
      return { ok: true }
    }
  }

  const db = tenantClient()

  // READ BEFORE WRITE, so the log can say what the value WAS, and so the MAC
  // check below can tell a changed MAC from one simply resubmitted. Without it
  // an edit can only ever record its own result, which is the half of the
  // story already visible on the record itself.
  //
  // Only the columns being patched are read, so a schema without 0003 or 0005
  // is not asked for columns it does not have.
  const { data: beforeRow } = await db
    .from('customers')
    .select(['first_name', 'last_name', ...Object.keys(patch)].filter((k, i, a) => a.indexOf(k) === i).join(', '))
    .eq('company_id', company.id)
    .eq('id', id)
    .maybeSingle()

  // A CHANGED MAC must be free, as on the add form (owner, 15 Oct 2026). This
  // path had no check at all: on 1 Oct an edit put #3026 onto a MAC #5945 had
  // been given eleven minutes earlier, and the two shared one RADIUS identity.
  //
  // ONLY WHEN IT CHANGES. 36 MACs were already shared on 15 Oct, and every save
  // of those customers resubmits the MAC they hold; refusing that would make
  // them impossible to edit at all, for any field, until somebody untangled
  // them.
  const macBefore = (beforeRow as unknown as { mac_address?: string | null } | null)?.mac_address ?? null
  if (mac_address && mac_address !== macBefore) {
    const holders = await findMacHolders(company.id, mac_address, id)
    if (holders === null) {
      return { ok: false, error: 'Could not check whether that MAC address is already in use. Nothing was saved.' }
    }
    if (holders.length > 0) {
      const who = describeMacHolders(holders)
      return {
        ok: false,
        error: 'That MAC address is already used by ' + who + '. Nothing was saved.',
        fieldErrors: { mac_address: 'Already used by ' + who + '.' },
        macHolders: holders,
      }
    }
  }

  if (Object.keys(patch).length) {
    const { error } = await db
      .from('customers')
      .update(patch)
      .eq('company_id', company.id)
      .eq('id', id)

    if (error) return { ok: false, error: 'Could not save changes: ' + error.message }
  }

  // Not for a role without money: syncAddons reads an absent list as "none",
  // and would strip every add-on the customer has.
  let addonChange: FieldChange | null = null
  if (caps.catalog && mayMoney && (!partial || formData.has('addons_section'))) {
    const result = await syncAddons(company.id, id, formData)
    if (!result.ok) return result.error
    addonChange = result.change
  }

  // AFTER the write and after the add-ons, like every other audit row here: the
  // edit is what the operator asked for and a failed log write must not undo
  // it. logEvent never throws (lib/audit.ts).
  await logCustomerUpdate({
    companyId: company.id,
    customerId: id,
    before: (beforeRow ?? null) as Record<string, unknown> | null,
    patch,
    addonChange,
    actor: profile.email,
  })

  // A new plan (or MAC) changes this customer's queue on the router straight
  // away. Any other edit leaves their speed alone.
  const before = (beforeRow ?? {}) as unknown as { service_plan_id?: number | null }
  const planChanged = 'service_plan_id' in patch && (patch.service_plan_id ?? null) !== (before.service_plan_id ?? null)
  const macChanged = 'mac_address' in patch && (patch.mac_address ?? null) !== macBefore
  if (macChanged && macBefore) await cutOffOldMac(company.id, id, macBefore, (patch.mac_address as string | null) ?? null)
  if (planChanged || macChanged) await syncPlanSpeedsQuietly(company.id, [id], profile.email)
  if ('pppoe_password' in patch || 'pppoe_username' in patch || 'customer_type' in patch) {
    await syncLoginPassword(company.id, id)
  }

  revalidatePath('/dashboard/customers/' + id)
  revalidatePath('/dashboard/customers')
  return { ok: true }
}

/**
 * When a customer's MAC is changed, the old one is cut off at once: its RADIUS
 * rows are removed and, if that device is online, it is blocked on the router
 * now (lib/network/kick.ts). The new MAC is NOT given access here; the office
 * provisions it when the customer calls in, which is how the operator wants it.
 *
 * Before this, the old MAC kept its access after the change, so a replaced
 * router (often swapped because it was faulty or taken over) could still get
 * online. Only for customers signed in by MAC; a login customer's access is
 * under their username, which a MAC change leaves alone. Never fails the edit.
 */
async function cutOffOldMac(companyId: number, id: number, oldMac: string, newMac: string | null): Promise<void> {
  try {
    if (!radiusConfigured()) return
    const { data } = await tenantClient().from('customers').select('customer_type, pppoe_username').eq('id', id).maybeSingle()
    const c = data as { customer_type: string | null; pppoe_username: string | null } | null
    if (!c || usesLogin({ customerType: c.customer_type, pppoeUsername: c.pppoe_username })) return
    const rows = await removeFromRadius(oldMac)
    const kick = await kickCustomer(companyId, id, oldMac)
    await logEvent({
      customerId: id,
      type: CUSTOMER_UPDATED,
      tag: '[customers]',
      details:
        'Old MAC cut off after a MAC change | old=' + oldMac + ' | new=' + (newMac ?? 'none') +
        ' | radius_rows_removed=' + rows + ' | blocked_on_router=' + (kick.blocked.join(', ') || 'not online') +
        ' | new MAC waits to be provisioned',
    })
  } catch (err) {
    console.error('[radius] cutting off the old MAC failed for customer %d:', id, err)
  }
}

/**
 * Makes RADIUS ask a login customer (PPPoE, or hotspot with a username) for
 * their password. Only for a customer already on the network: a password row
 * on its own, with no expiry beside it, would let them on with no end date, so
 * a customer not yet provisioned is left alone and picked up at provisioning.
 * Never fails the edit: the record is saved either way.
 */
async function syncLoginPassword(companyId: number, id: number): Promise<void> {
  try {
    if (!radiusConfigured()) return
    const { data } = await tenantClient()
      .from('customers')
      .select('customer_type, mac_address, pppoe_username, pppoe_password')
      .eq('company_id', companyId)
      .eq('id', id)
      .maybeSingle()
    const c = data as {
      customer_type: string | null; mac_address: string | null
      pppoe_username: string | null; pppoe_password: string | null
    } | null
    if (!c) return
    const who = { customerType: c.customer_type, pppoeUsername: c.pppoe_username, macAddress: c.mac_address }
    if (!usesLogin(who)) return
    const identity = radiusIdentity(who)
    if (!identity) return
    const status = await getRadiusStatus(identity)
    if (!status.exists) return
    await setLoginPassword(normaliseUsername(identity), c.pppoe_password?.trim() || null)
  } catch (err) {
    console.error('[radius] login password sync failed for customer %d:', id, err)
  }
}

/**
 * Writes the `customer_updated` row: who, when, and every field that moved.
 *
 * ONE ROW PER EDIT, not one per field. The activity log was deliberately
 * quietened (see the payment_recorded removal); a rate change and a phone
 * correction saved together are one operator action and read as one line.
 * The fields are still individually legible — lib/customer-changes.ts encodes
 * them and humaniseLogDetail renders them back.
 *
 * WRITES NOTHING WHEN NOTHING CHANGED. Opening the form and pressing Save is
 * not an event, and a log full of empty edits is a log people stop reading.
 */
async function logCustomerUpdate(input: {
  companyId: number
  customerId: number
  before: Record<string, unknown> | null
  patch: Record<string, unknown>
  addonChange: FieldChange | null
  actor: string
}): Promise<void> {
  const { companyId, customerId, before, patch, addonChange, actor } = input

  // Without the before-row there is nothing to diff. Recording "something was
  // edited, contents unknown" is still worth more than silence, which is what
  // this used to do.
  if (!before) {
    await logEvent({
      customerId,
      type: CUSTOMER_UPDATED,
      tag: '[customers]',
      details:
        'Customer #' + customerId + ' updated' +
        ' | changes=(previous values could not be read)' +
        ' | by=' + actor,
    })
    return
  }

  const changes: FieldChange[] = []

  for (const [field, next] of Object.entries(patch)) {
    if (sameValue(before[field], next)) continue

    // THE TWO FIELDS WHOSE VALUES ARE NEVER RECORDED — see REDACTED.
    //
    // tax_id joins pppoe_password here because of what it holds: in the US
    // this column carries an EIN or an SSN, and writing those into a log table
    // every manager can read would turn the audit trail into the most
    // convenient place in the system to harvest national identifiers. That it
    // changed, when, and by whom is the auditable fact; the number is not.
    if (field === 'pppoe_password' || field === 'tax_id') {
      changes.push({
        field, label: FIELD_LABELS[field] ?? field, from: '', to: REDACTED,
      })
      continue
    }

    changes.push({
      field,
      label: FIELD_LABELS[field] ?? field,
      from: safeValue(before[field]),
      to: safeValue(next),
    })
  }

  if (addonChange) changes.push(addonChange)
  if (changes.length === 0) return

  // Ids are resolved to names for the two fields where the id means nothing to
  // a reader. "Segment: 57 → 58" is the fact that migration 0018 exists
  // because of — an owner's income moving between them — and it has to be
  // readable as "FILE A → FILE B" a year later.
  await resolveNames(companyId, changes)

  const name = [patch.first_name ?? before.first_name, patch.last_name ?? before.last_name].filter(Boolean).join(' ').trim()

  await logEvent({
    customerId,
    type: CUSTOMER_UPDATED,
    tag: '[customers]',
    details:
      (name || 'Customer #' + customerId) + ' updated' +
      ' | changes=' + encodeChanges(changes) +
      ' | by=' + actor,
  })
}

/**
 * Replaces catalogue ids with their names, in place.
 *
 * One query per table, and only when that field actually changed — an edit
 * that leaves the segment alone costs nothing. A name that no longer resolves
 * keeps its id rather than becoming "(none)": the row named something real at
 * the time, and 0018 makes the same distinction for a deleted segment.
 */
async function resolveNames(companyId: number, changes: FieldChange[]): Promise<void> {
  const db = tenantClient()

  const tables: Record<string, string> = {
    misc_category_id: 'misc_categories',
    service_plan_id: 'service_plans',
  }

  for (const [field, table] of Object.entries(tables)) {
    const change = changes.find((c) => c.field === field)
    if (!change) continue

    const ids = [change.from, change.to]
      .map((v) => Number(v))
      .filter((n) => Number.isFinite(n) && n > 0)
    if (ids.length === 0) continue

    const { data } = await db
      .from(table)
      .select('id, name')
      .eq('company_id', companyId)
      .in('id', ids)

    const names = new Map(
      ((data ?? []) as unknown as { id: number; name: string }[]).map((r) => [
        String(r.id),
        safeValue(r.name),
      ])
    )

    change.from = names.get(change.from) ?? change.from
    change.to = names.get(change.to) ?? change.to
  }
}

/**
 * Reconciles the customer_additional_services rows against the submitted
 * checkboxes: delete what was unticked, insert what is new.
 *
 * Reports what it changed so the edit's audit row can name the add-ons that
 * moved. They are a real part of what a customer is billed — each one adds to
 * the monthly total — so an edit that only touches add-ons still changed the
 * money and must not read as an edit that changed nothing.
 */
type AddonSync =
  | { ok: false; error: ActionResult }
  | { ok: true; change: FieldChange | null }

async function syncAddons(
  companyId: number,
  customerId: number,
  formData: FormData
): Promise<AddonSync> {
  const wanted = new Set(
    formData
      .getAll('addon_ids')
      .map((v) => Number(v))
      .filter((n) => Number.isInteger(n))
  )

  const db = tenantClient()
  const { data, error: readError } = await db
    .from('customer_additional_services')
    .select('id, additional_service_id')
    .eq('company_id', companyId)
    .eq('customer_id', customerId)

  if (readError) {
    return { ok: false, error: { ok: false, error: 'Saved, but add-ons could not be read: ' + readError.message } }
  }

  const existing = (data ?? []) as unknown as { id: number; additional_service_id: number }[]
  const have = new Set(existing.map((r) => r.additional_service_id))

  const toRemove = existing.filter((r) => !wanted.has(r.additional_service_id)).map((r) => r.id)
  const toAdd = [...wanted].filter((id) => !have.has(id))

  if (toRemove.length) {
    const { error } = await db.from('customer_additional_services').delete().in('id', toRemove)
    if (error) return { ok: false, error: { ok: false, error: 'Saved, but removing add-ons failed: ' + error.message } }
  }

  if (toAdd.length) {
    const { error } = await db.from('customer_additional_services').insert(
      toAdd.map((additional_service_id) => ({
        customer_id: customerId,
        company_id: companyId,
        additional_service_id,
      }))
    )
    if (error) {
      // 23503 here means the company_id foreign key still points at customers
      // rather than companies — see supabase/migrations/0006_fix_addon_fk.sql.
      const hint =
        error.code === '23503'
          ? ' Run supabase/migrations/0006_fix_addon_fk.sql — the junction table has a bad foreign key.'
          : ''
      return {
        ok: false,
        error: { ok: false, error: 'Saved, but adding add-ons failed: ' + error.message + hint },
      }
    }
  }

  if (toRemove.length === 0 && toAdd.length === 0) return { ok: true, change: null }

  // Named, not counted. "Add-ons: 2 → 3" says nothing about which service was
  // added or what it costs; the names are the reason anyone reads the row.
  const names = await addonNames(companyId, [
    ...existing.filter((r) => toRemove.includes(r.id)).map((r) => r.additional_service_id),
    ...toAdd,
  ])
  const label = (serviceId: number) => names.get(serviceId) ?? '#' + serviceId

  const added = toAdd.map((serviceId) => '+' + label(serviceId))
  const removed = existing
    .filter((r) => toRemove.includes(r.id))
    .map((r) => '−' + label(r.additional_service_id))

  return {
    ok: true,
    change: {
      field: 'addons',
      label: FIELD_LABELS.addons,
      from: '',
      to: safeValue([...added, ...removed].join(', ')),
    },
  }
}

/** Names for a set of additional services, in one query. */
async function addonNames(
  companyId: number,
  ids: number[]
): Promise<Map<number, string>> {
  if (ids.length === 0) return new Map()

  const { data } = await tenantClient()
    .from('additional_services')
    .select('id, name')
    .eq('company_id', companyId)
    .in('id', [...new Set(ids)])

  return new Map(
    ((data ?? []) as unknown as { id: number; name: string | null }[]).map((r) => [
      r.id,
      r.name ?? '#' + r.id,
    ])
  )
}

// ---------------------------------------------------------------------------
// Network actions
//
// Four operations, one per button on the customer record, and the only things
// in this app that move a customer's radcheck Expiration outside of a payment:
//
//   provision   unprovisioned                      → both radcheck rows, 21-day rule
//   reconnect   expired | inactive | disconnected  → next cut-off day
//   extend      active | expired                   → an operator-chosen date
//   disconnect  active                             → now
//
// All four are CSR-or-above, and all four follow the same order: write to
// radcheck, then record the event. See runNetworkAction.
// ---------------------------------------------------------------------------

type NetworkTarget = {
  fullName: string
  /** PPPoE authenticates by username, DHCP and hotspot by MAC. */
  identity: string | null
  cutOffDate: number | null
}

/** The customer fields every network action needs, read once. */
async function loadNetworkTarget(
  companyId: number,
  id: number
): Promise<NetworkTarget> {
  const caps = await getSchemaCapabilities()
  const db = tenantClient()

  const cols = 'first_name, last_name, mac_address, cut_off_date' +
    (caps.connectionTypes ? ', customer_type, pppoe_username' : '')

  const { data } = await db
    .from('customers')
    .select(cols)
    .eq('company_id', companyId)
    .eq('id', id)
    .maybeSingle()

  const row = data as unknown as {
    first_name: string | null
    last_name: string | null
    mac_address: string | null
    cut_off_date: number | null
    customer_type?: string | null
    pppoe_username?: string | null
  } | null

  return {
    fullName:
      [row?.first_name, row?.last_name].filter(Boolean).join(' ') || 'Customer #' + id,
    identity: radiusIdentity({
      customerType: row?.customer_type ?? null,
      macAddress: row?.mac_address ?? null,
      pppoeUsername: row?.pppoe_username ?? null,
    }),
    cutOffDate: row?.cut_off_date ?? null,
  }
}

/**
 * Records a network event, AFTER the radcheck write has succeeded.
 *
 * THE ORDER IS THE POINT AND MUST NOT BE SWAPPED. Service state matters more
 * than history: if this insert fails, the customer is still on (or off) the
 * network exactly as the operator asked, and undoing that to keep the log tidy
 * would take away the thing they actually wanted. So a failure goes to the
 * console and no error reaches the operator.
 *
 * Goes through lib/audit.ts#logEvent like every other log write in this app —
 * there is no separate events table and no migration behind any of this. That
 * helper is also what marks the row when a platform operator is switched into
 * this tenant, which matters most here: network writes are the ones an ISP most
 * needs attributed correctly in their own trail.
 */
async function logNetworkEvent(opts: {
  companyId: number
  userId: number
  customerId: number
  type: string
  details: string
}) {
  await logEvent({
    companyId: opts.companyId,
    userId: opts.userId,
    customerId: opts.customerId,
    type: opts.type,
    details: opts.details,
    tag: '[network]',
  })
}

/**
 * Where to send the operator afterwards.
 *
 * The customer list posts these actions too, and bouncing it to a detail page
 * every time would lose the operator's place. `return_to` carries the page that
 * submitted; it must be an in-app dashboard path, because a form field is user
 * input and an unchecked one is an open redirect.
 */
function returnTo(formData: FormData, customerId: number): string {
  const raw = str(formData, 'return_to')
  const safe = /^\/dashboard(\/|$)/.test(raw) && !raw.startsWith('//')
  return safe ? raw : '/dashboard/customers/' + customerId
}

function toast(path: string, message: string, kind?: 'error'): never {
  // return_to carries the customer list's own search and filter, so the path
  // may already have a query string.
  redirect(
    path + (path.includes('?') ? '&' : '?') +
    (kind === 'error' ? 'toastKind=error&' : '') +
    'toast=' + encodeURIComponent(message)
  )
}

/**
 * The shared body of all four network actions.
 *
 * Everything that must not vary between them lives here: the permission check,
 * reading the identity, the radcheck-then-log ordering, and the fact that a
 * failed radcheck write is logged under `radius_*_failed` rather than a
 * `network_*` type — a disconnect that never reached the NAS must not make the
 * customer read as disconnected.
 *
 * `expiryFor` returns the date to write, or a string to abort with. Disconnect
 * ignores it and always writes the current moment (lib/radius-db.ts).
 */
async function runNetworkAction(opts: {
  action: RadiusAction
  formData: FormData
  expiryFor: (target: NetworkTarget) => Date | string | null
  success: (target: NetworkTarget, newExpiry: string) => string
  /** Recorded on the log row. Only correct_expiry supplies one. */
  reason?: string
  /**
   * Runs once the registry write and its event row are done, and only when
   * something was written. Whatever it returns is added to the success
   * message. Only Provision supplies one: the first month's charge under
   * calendar-month prepaid.
   */
  afterWrite?: (target: NetworkTarget) => Promise<string | null>
}) {
  const { action, formData } = opts
  const { company, profile } = await authorize(
    action === 'provision' ? 'provision_customer'
      : action === 'correct_expiry' ? 'correct_expiry'
        : 'extend_disconnect_customer'
  )

  const id = numOrNull(formData, 'id')
  if (id === null) return

  const back = returnTo(formData, id)
  const target = await loadNetworkTarget(company.id, id)

  if (!target.identity) {
    toast(
      back,
      'Cannot ' + action + ' ' + target.fullName +
      ': no MAC address or username on record.',
      'error'
    )
  }

  const expiry = opts.expiryFor(target)
  if (typeof expiry === 'string') toast(back, expiry, 'error')

  // --- 1. radcheck ---------------------------------------------------------
  //
  // The date arrives at midnight; the company's expiry time is put on it here,
  // at the last step, so the arithmetic upstream stays in whole days. Disconnect
  // writes the current moment and is left alone.
  const expiryAt =
    expiry && action !== 'disconnect'
      ? applyExpiryClock(expiry, await getExpiryClock(company.id))
      : expiry
  const result = await applyRadiusWrite(action, target.identity, expiryAt ?? undefined)

  if (!result.ok) {
    await logNetworkEvent({
      companyId: company.id,
      userId: profile.id,
      customerId: id,
      type: 'radius_' + action + '_failed',
      details: networkFailureDetails({
        action,
        identity: target.identity,
        oldExpiry: result.oldExpiry,
        actor: profile.email,
        error: result.error,
      }),
    })

    toast(back, result.error + ' Nothing was changed for ' + target.fullName + '.', 'error')
  }

  // --- 2. the event row ----------------------------------------------------
  await logNetworkEvent({
    companyId: company.id,
    userId: profile.id,
    customerId: id,
    type: ACTION_EVENT_TYPE[action],
    details: networkEventDetails({
      action,
      identity: target.identity,
      oldExpiry: result.oldExpiry,
      newExpiry: result.newExpiry,
      actor: profile.email,
      skipped: result.skipped,
      reason: opts.reason,
    }),
  })

  // Billing dates are deliberately untouched. Status and expiry live in the
  // registry now, and last_bill_date is record-keeping that must never feed an
  // expiry calculation (lib/billing.ts#serviceExpiry).

  // --- 3. tell the customer, if this tenant has that switched on -----------
  //
  // AFTER the registry write and the event row, and it cannot fail this action:
  // the customer is already off the network, and refusing to complete a
  // disconnection because a text could not be queued would leave the operator
  // with a half-done job to explain. Silent for every tenant that has not
  // turned SMS on, which is all of them until they do.
  if (action === 'disconnect') {
    const { data: setting } = await tenantClient()
      .from('settings').select('timezone').eq('company_id', company.id).maybeSingle()

    await notifyDisconnection({
      companyId: company.id,
      companyName: company.name,
      customerId: id,
      timezone: (setting as { timezone?: string } | null)?.timezone ?? 'America/Jamaica',
    })
  }

  // --- 4. anything that follows from the write -----------------------------
  if (action === 'provision' && result.ok && !result.skipped) await syncLoginPassword(company.id, id)
  let note = !result.skipped && opts.afterWrite ? await opts.afterWrite(target) : null

  // A customer signed in by MAC is cut off on the router now, not when their
  // address runs out (lib/network/kick.ts); anything that brings them back
  // takes them off that list again.
  const byMac = !!target.identity && /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/i.test(target.identity)
  if (!result.skipped && byMac) {
    if (action === 'disconnect') {
      const k = await kickCustomer(company.id, id, target.identity as string)
      const cut = k.blocked.length ? 'Cut off on the router now.' : k.errors.length ? 'Could not reach the router to cut them off now; they go off when their address runs out.' : 'Not online right now.'
      note = note ? note + ' ' + cut : cut
    } else if (action === 'reconnect' || action === 'extend' || action === 'provision') {
      await unblockCustomer(company.id, id, target.identity as string)
    }
  }

  revalidatePath('/dashboard/customers')
  revalidatePath('/dashboard/customers/' + id)
  revalidatePath('/dashboard')

  toast(
    back,
    result.skipped
      ? target.fullName + ': network is not configured, so nothing was written.'
      : opts.success(target, result.newExpiry) + (note ? ' ' + note : '')
  )
}

/**
 * Creates a customer's radcheck rows for the first time.
 *
 * Writes both rows — `Auth-Type := Accept` and `Expiration` — in one
 * transaction.
 *
 * THE FIRST EXPIRY IS PICKED IN A POPUP, from exactly two dates: the next
 * cut-off day after today and the one after it (owner, 8 Oct 2026, every
 * company, prepaid and postpaid). The popup starts on the date the company's
 * 21-day rule would have given (0017), so confirming without looking does what
 * Provision always did. The posted date is checked against the same two dates,
 * worked out again here from lib/data/provision.ts — anything else, a date
 * typed into the request or a popup left open across midnight, is refused.
 * A customer with no cut-off day has no dates to offer and is refused too.
 *
 * CALENDAR-MONTH PREPAID (0028) with the connection month ON (0032): the
 * connection month's charge — connection day to the month's end — is written
 * as the provisioning's own consequence, once the registry has the customer.
 * See chargeFirstMonth. Off: nothing is charged for this month. Either way the
 * connection day is recorded (recordConnectionDay).
 */
export async function provisionCustomer(formData: FormData) {
  // Resolved BEFORE runNetworkAction because expiryFor is synchronous.
  const { company } = await getSession()
  const id = numOrNull(formData, 'id')
  const plan = id === null ? null : await provisionPlan(company.id, id)
  const picked = str(formData, 'first_expiry')

  return runNetworkAction({
    action: 'provision',
    formData,
    expiryFor: (t) => {
      if (!plan?.choices) {
        return t.fullName + ' has no cut-off day on record, so there is no date to provision to. ' +
          'Set the cut-off day, then provision.'
      }
      if (!plan.choices.includes(picked)) {
        return 'Provision to one of the two cut-off dates offered: ' + plan.choices.join(' or ') +
          '. If the day has turned since the window was opened, open Provision again.'
      }
      return parseYmd(picked) ?? 'That date could not be read.'
    },
    afterWrite: plan && id !== null
      ? async () => {
          await recordConnectionDay(company.id, id, plan.today)
          return plan.firstCharge ? chargeFirstMonth(company.id, id, plan) : null
        }
      : undefined,
    success: (t, expiry) => t.fullName + ' provisioned, expires ' + expiry,
  })
}

/**
 * The customer's connection day (migration 0032): the day they were FIRST
 * provisioned, kept once set — a re-provision after a MAC change is not a new
 * connection. The engine counts them as joined on it. Never fails the
 * provision: the customer is on the network either way.
 *
 * NOT FOR A CUSTOMER MOVED OVER FROM A LEGACY SYSTEM. Their first provision in
 * ISPMan is a new device, not a new connection: Denvil Anderson, a Vernon
 * customer since 2023, was first provisioned here on 1 Oct 2026, and counting
 * him as connected then would charge him October from the 1st by luck and
 * nothing at all had it been the 20th with the connection month off. Told apart
 * as fill-bill-date-from-legacy.mjs does: a migrated row keeps its LEGACY
 * signup date, before the day the record was made; an app-made row's
 * date_added is the day it was made (a day's slack for the zone). They keep no
 * connection day and the engine falls back to date_added. Migration 0032's
 * backfill applies the same test.
 */
async function recordConnectionDay(companyId: number, customerId: number, today: string): Promise<void> {
  if (!(await getSchemaCapabilities()).connectionMonth) return
  const db = tenantClient()
  const { data: row } = await db
    .from('customers')
    .select('date_added, created_at')
    .eq('company_id', companyId)
    .eq('id', customerId)
    .maybeSingle()
  const r = row as { date_added: string | null; created_at: string | null } | null
  if (r?.date_added && r.created_at) {
    const madeOn = new Date(Date.parse(r.created_at.slice(0, 10)) - 86_400_000).toISOString().slice(0, 10)
    if (r.date_added.slice(0, 10) < madeOn) return
  }
  const { error } = await db
    .from('customers')
    .update({ connected_on: today })
    .eq('company_id', companyId)
    .eq('id', customerId)
    .is('connected_on', null)
  if (error) console.error('[provision] connected_on not recorded for #%d: %s', customerId, error.message)
}

/**
 * Calendar-month prepaid: a new customer's first charge, connection day to the
 * month's end, written through set_month_charge() (0028) — the one guarded
 * write every calendar-month change goes through, which moves the balance in
 * the same transaction.
 *
 * ONLY WHEN THE MONTH HAS NO CHARGE. The engine never charges a customer the
 * registry has not heard of, so a fresh provision finds none; a row that is
 * there already (a customer re-provisioned after their rows were removed
 * outside this app) is left exactly as it is and the log says so, rather than
 * guessed at.
 *
 * Runs after the registry write and cannot undo it: the customer is on the
 * network as the operator asked. A charge that does not land is logged and
 * named in the message, for staff to put on by hand.
 */
async function chargeFirstMonth(
  companyId: number,
  customerId: number,
  plan: ProvisionPlan
): Promise<string | null> {
  const charge = plan.firstCharge
  if (!charge) return null

  const db = tenantClient()
  const { data: existing } = await db
    .from('bill_charges')
    .select('amount')
    .eq('company_id', companyId)
    .eq('customer_id', customerId)
    .eq('period_start', charge.periodStart)
    .maybeSingle()

  const what =
    charge.label + ', ' + charge.days + (charge.days === 1 ? ' day' : ' days') +
    ' (' + plan.today + ' to ' + charge.periodEnd + ')'

  if (existing) {
    await logEvent({
      customerId,
      type: FIRST_MONTH_EVENTS.skipped,
      tag: '[customers]',
      details:
        'Provisioned ' + plan.today + '. ' + charge.label + ' already has a charge of ' +
        formatCurrencyExact(Number((existing as { amount: number | string }).amount)) +
        ', so the first-month charge of ' + formatCurrencyExact(charge.amount) + ' for ' + what +
        ' was not written.',
    })
    return charge.label + ' already had a charge; the first-month charge was not added.'
  }

  const { data: applied, error } = await db.rpc('set_month_charge', {
    p_company_id: companyId,
    p_customer_id: customerId,
    p_period_start: charge.periodStart,
    p_period_end: charge.periodEnd,
    p_charged_on: plan.today,
    p_amount: charge.amount,
    p_service_days: charge.days,
    p_full_amount: charge.fullAmount,
    p_source: 'provision',
    p_expected_amount: null,
    p_touch_service: true,
    p_service_ended_on: null,
  })
  const result = applied as { ok: boolean; reason?: string; carried_after?: number } | null

  if (error || !result?.ok) {
    const why = error ? error.message : result?.reason ?? 'no answer'
    await logEvent({
      customerId,
      type: FIRST_MONTH_EVENTS.failed,
      tag: '[customers]',
      details:
        'Provisioned ' + plan.today + ', but the first-month charge of ' +
        formatCurrencyExact(charge.amount) + ' for ' + what + ' was NOT written: ' + why,
    })
    return 'The first-month charge of ' + formatCurrencyExact(charge.amount) +
      ' was NOT added (' + why + ') — add it to the balance by hand.'
  }

  await logEvent({
    customerId,
    type: FIRST_MONTH_EVENTS.charged,
    tag: '[customers]',
    details:
      'First month charged at provisioning: ' + formatCurrencyExact(charge.amount) + ' for ' + what +
      ' of ' + charge.monthDays + ', full month ' + formatCurrencyExact(charge.fullAmount) +
      ' | balance_after=' + Number(result.carried_after ?? 0).toFixed(2),
  })
  return 'First month charged: ' + formatCurrencyExact(charge.amount) + ' for ' + what + '.'
}

/**
 * Puts a lapsed or disconnected customer back on the network.
 *
 * Moves their Expiration to the next occurrence of their cut-off day. No 21-day
 * allowance: they are returning to a cycle they are already on, and a month and
 * a bit would knock them off their cut-off day permanently.
 */
export async function reconnectCustomer(formData: FormData) {
  return runNetworkAction({
    action: 'reconnect',
    formData,
    expiryFor: (t) => reconnectExpiry(t.cutOffDate),
    success: (t, expiry) => t.fullName + ' reconnected, expires ' + expiry,
  })
}

/**
 * Extends access to a date the operator picked.
 *
 * The date is required — there is no "one month on" fallback any more, because
 * a dateless extend had no defined meaning once expiry moved into the registry.
 * A past date is refused here as well as in the modal: picking one would
 * disconnect the customer rather than extend them, and extendInRadius would
 * reject it anyway.
 */
export async function extendCustomer(formData: FormData) {
  return runNetworkAction({
    action: 'extend',
    formData,
    expiryFor: () => {
      const chosen = str(formData, 'new_expiry')
      if (!chosen) return 'No date was chosen, so access was not extended.'

      const picked = new Date(chosen + 'T00:00:00')
      if (!Number.isFinite(picked.getTime())) return 'That is not a valid date.'

      const todayStart = new Date()
      todayStart.setHours(0, 0, 0, 0)
      if (picked.getTime() < todayStart.getTime()) {
        return 'The new expiry date cannot be in the past.'
      }
      return picked
    },
    success: (t, expiry) => t.fullName + ': access extended to ' + expiry,
  })
}

/**
 * Corrects a mistaken extension by moving an expiry to an EARLIER date.
 *
 * The undo for Extend Access. An extension writes an absolute date, so picking
 * the wrong one — a year out instead of a month — grants access nobody paid
 * for, and until now there was no way back: extendInRadius rejects a backwards
 * write, which is exactly what it is there for.
 *
 * This does not touch that guard. It routes to correctExpiryInRadius, a
 * separate function whose whole job is the one write extendInRadius refuses,
 * following the precedent disconnectInRadius set. Every renewal path still runs
 * through a guard that cannot be bypassed.
 *
 * MANAGER AND ABOVE, unlike Extend itself, which a CSR may use. Taking access
 * away from a customer who has already been told they have it is a different
 * kind of decision from granting it. A reason is required and is written to the
 * log with the operator, the time, and both dates.
 *
 * Deliberately allows a date in the past: an extension that should never have
 * been granted may need the customer put back to an expiry that has already
 * passed, which is a correction and not a disconnection. It is refused only
 * when it would not actually change anything.
 */
export async function correctExpiry(formData: FormData) {
  const reason = str(formData, 'reason').trim()

  return runNetworkAction({
    action: 'correct_expiry',
    formData,
    reason,
    expiryFor: () => {
      if (!reason) return 'A reason is required to correct an expiry date.'
      if (reason.length > 500) return 'Keep the reason under 500 characters.'

      const chosen = str(formData, 'new_expiry')
      if (!chosen) return 'No date was chosen, so nothing was corrected.'

      const picked = new Date(chosen + 'T00:00:00')
      if (!Number.isFinite(picked.getTime())) return 'That is not a valid date.'

      // That the date is actually EARLIER than the one on record is checked in
      // lib/radius/operations.ts, where radcheck has already been read.
      return picked
    },
    success: (t, expiry) => t.fullName + ': expiry corrected to ' + expiry,
  })
}

/**
 * Takes a customer off the network by setting their Expiration to now.
 *
 * Goes through disconnectInRadius, NOT extendInRadius — this is the one
 * operation that legitimately writes an expiry earlier than the one on record,
 * and the backwards-write guard protecting every renewal stays intact rather
 * than growing a bypass flag.
 *
 * The radcheck rows are kept, so reconnecting is a single update.
 */
export async function disconnectCustomer(formData: FormData) {
  return runNetworkAction({
    action: 'disconnect',
    formData,
    expiryFor: () => null,
    success: (t) => t.fullName + ' disconnected from the network.',
  })
}

/**
 * Sets a customer's carried balance by hand, with a reason.
 *
 * WHY THIS EXISTS. A customer who changes plan after being billed keeps the old
 * rate's charge on their balance: the bill run added it for a period that was
 * correct at the time, nothing recalculates a period already billed, and a
 * payment only subtracts. Before this there was no way to correct the number
 * short of editing the row in the SQL editor, which leaves no trace at all.
 *
 * MANAGER AND ABOVE. This writes what a customer owes without any money
 * changing hands and without a bill run — the same authority as restating a
 * payment, and pointedly not the cashier's, who may take money but may not
 * decide what is owed.
 *
 * NEVER SILENT. Two things make that true. The reason is required, and the log
 * row records the old value, the new value, who and why. And the adjustment
 * stays visible on the customer record afterwards
 * (lib/data/balance-adjustments.ts), so a balance that was typed by a person is
 * distinguishable from one the bill run produced for as long as it matters —
 * which is permanently, because every later charge and payment is applied on
 * top of the adjusted figure rather than replacing it.
 *
 * A NEGATIVE BALANCE IS ALLOWED (migration 0027): the customer is owed money.
 * Stored as typed, to the cent. Refuses a no-op so the log does not fill with
 * rows that changed nothing.
 */
export async function adjustCarriedBalance(formData: FormData) {
  const { company, profile } = await authorize('adjust_carried_balance')

  const id = numOrNull(formData, 'id')
  if (id === null) return

  const back = returnTo(formData, id)

  const caps = await getSchemaCapabilities()
  if (!caps.billing) {
    toast(back, 'Billing is not set up on this system yet.', 'error')
  }

  const reason = str(formData, 'reason')
  if (!reason) toast(back, 'A reason is required to adjust a carried balance.', 'error')
  if (reason.length > 500) toast(back, 'Keep the reason under 500 characters.', 'error')

  // NEGATIVE IS ALLOWED (owner, 6 Oct 2026): the customer is owed money. It is
  // written to carried_balance as typed — migration 0027 drops the >= 0 CHECK —
  // and to the cent, never rounded. Until 0027 is applied the database refuses
  // a negative figure and the error below says so; nothing is changed.
  // account_credit is not touched.
  const next = numOrNull(formData, 'balance')
  if (next === null) toast(back, 'Enter the corrected balance.', 'error')
  if (Math.abs(next) > 99_999_999.99) toast(back, 'That balance is too large.', 'error')

  const db = tenantClient()
  const { data } = await db
    .from('customers')
    .select('first_name, last_name, carried_balance')
    .eq('company_id', company.id)
    .eq('id', id)
    .maybeSingle()

  const row = data as unknown as {
    first_name: string | null
    last_name: string | null
    carried_balance: number | string | null
  } | null

  if (!row) toast(back, 'That customer could not be found.', 'error')

  const fullName =
    [row.first_name, row.last_name].filter(Boolean).join(' ') || 'Customer #' + id
  const before = Number(row.carried_balance ?? 0)
  const after = Math.round(next * 100) / 100

  if (before === after) {
    toast(back, fullName + ': the balance is already ' + formatCurrencyExact(after) + '.', 'error')
  }

  const { error: updateError } = await db
    .from('customers')
    .update({ carried_balance: after })
    .eq('company_id', company.id)
    .eq('id', id)

  if (updateError) {
    const blockedByCheck = after < 0 && /carried_balance_check/.test(updateError.message)
    toast(
      back,
      blockedByCheck
        ? 'A negative balance needs migration 0027 applied first. Nothing was changed.'
        : 'Could not adjust the balance: ' + updateError.message,
      'error'
    )
  }

  // Written AFTER the update, like every other audit row in this app: the
  // change is what the operator asked for, and a failed log write must not undo
  // it. logEvent never throws (lib/audit.ts).
  await logEvent({
    customerId: id,
    type: BALANCE_ADJUSTED,
    tag: '[billing]',
    details:
      'Carried balance adjusted for ' + fullName +
      ' | old=' + formatCurrencyExact(before) +
      ' | new=' + formatCurrencyExact(after) +
      ' | by=' + profile.email +
      ' | reason=' + reason,
  })

  revalidatePath('/dashboard/customers')
  revalidatePath('/dashboard/customers/' + id)
  revalidatePath('/dashboard')

  toast(
    back,
    fullName + ': balance adjusted from ' + formatCurrencyExact(before) +
    ' to ' + formatCurrencyExact(after) + '.'
  )
}

/**
 * Deletes a customer and everything that referenced them.
 *
 * THE MOST DESTRUCTIVE ACTION IN THE APP. It removes every payment the
 * customer ever made, their tickets, and their entire audit trail — including
 * the balance_adjusted and payment_deleted rows that are the record of money
 * already corrected. None of it is recoverable.
 *
 * So it is measured before it runs and reported afterwards, and the report is
 * built to outlive its own subject — see logDeletion.
 */
export async function deleteCustomer(formData: FormData) {
  const { company, profile } = await authorize('delete_customer')
  const id = numOrNull(formData, 'id')
  if (id === null) return

  const db = tenantClient()
  const caps = await getSchemaCapabilities()

  // COUNTED BEFORE THE DELETE, because afterwards there is nothing left to
  // count. "11 payments worth 49,000 were destroyed" is the fact somebody will
  // need, and this is the only moment it can be established.
  const doomed = await measureDeletion(company.id, id)

  // payments/tickets/log reference the customer, so clear dependents first.
  await db.from('log').delete().eq('company_id', company.id).eq('customer_id', id)
  await db.from('notifications_queue').delete().eq('company_id', company.id).eq('customer_id', id)
  await db.from('support_tickets').delete().eq('company_id', company.id).eq('customer_id', id)
  await db.from('payments').delete().eq('company_id', company.id).eq('customer_id', id)
  // bill_charges (migration 0024) holds a NOT NULL foreign key to the customer.
  // Cleared in the same sweep as payments, for the same reason and with the
  // same loss: the engine's charge history for this customer goes with them.
  // Without this line, deleting a customer the engine has billed fails on the
  // foreign key with a raw database error.
  if (caps.billingEngine) {
    await db.from('bill_charges').delete().eq('company_id', company.id).eq('customer_id', id)
  }
  const { error: deleteError } = await db.from('customers').delete().eq('company_id', company.id).eq('id', id)
  if (deleteError) {
    // Something else still points at the customer. Say so instead of
    // landing on the customer list as if it had worked.
    toast('/dashboard/customers/' + id, 'Could not delete this customer: ' + deleteError.message, 'error')
  }

  await logDeletion(id, doomed, profile.email)

  revalidatePath('/dashboard/customers')
  revalidatePath('/dashboard')
  redirect('/dashboard/customers')
}

/** What a delete is about to destroy, read while it still exists. */
type Doomed = {
  name: string
  identity: string | null
  payments: number
  paymentsValue: number
  tickets: number
  logRows: number
}

async function measureDeletion(companyId: number, id: number): Promise<Doomed> {
  const db = tenantClient()
  const [customerRes, paymentRes, ticketRes, logRes] = await Promise.all([
    db
      .from('customers')
      .select('first_name, last_name, mac_address')
      .eq('company_id', companyId)
      .eq('id', id)
      .maybeSingle(),
    // The amounts themselves, not a count: the value destroyed is the number
    // that matters and it cannot be recovered from a count afterwards.
    db.from('payments').select('amount').eq('company_id', companyId).eq('customer_id', id),
    db
      .from('support_tickets')
      .select('id', { count: 'exact', head: true })
      .eq('company_id', companyId)
      .eq('customer_id', id),
    db
      .from('log')
      .select('id', { count: 'exact', head: true })
      .eq('company_id', companyId)
      .eq('customer_id', id),
  ])

  const row = customerRes.data as unknown as {
    first_name: string | null
    last_name: string | null
    mac_address: string | null
  } | null

  const amounts = (paymentRes.data ?? []) as unknown as { amount: number | string }[]

  return {
    name: [row?.first_name, row?.last_name].filter(Boolean).join(' ') || 'Customer #' + id,
    identity: row?.mac_address ?? null,
    payments: amounts.length,
    paymentsValue: amounts.reduce((sum, p) => sum + Number(p.amount ?? 0), 0),
    tickets: ticketRes.count ?? 0,
    logRows: logRes.count ?? 0,
  }
}

/**
 * Records the deletion, in a row the deletion cannot take with it.
 *
 * customer_id IS DELIBERATELY NULL, and that is the entire design of this
 * function. The sweep above is `log.delete().eq('customer_id', id)`, so ANY
 * row carrying that id dies with the customer — including one written to
 * record the death. Writing it afterwards would survive only by accident of
 * ordering; a second sweep, or a re-run, or someone reordering these lines
 * would silently take it. A row that names no customer cannot be swept by
 * customer id at all, whatever order anything runs in.
 *
 * The cost is that the row is not attached to the customer's record — which is
 * correct, because there is no longer a record to attach it to. Everything
 * needed to identify them is therefore written into the text: name, id and the
 * MAC they authenticated under.
 *
 * `amount` goes in the 0016 column as well as the prose, so "what did we
 * destroy last quarter" is a SUM rather than a regex over sentences — which is
 * exactly what that migration's own note asks callers to do.
 */
async function logDeletion(id: number, doomed: Doomed, actor: string): Promise<void> {
  await logEvent({
    // NOT doomed's id. See above — this is the whole point.
    customerId: null,
    type: CUSTOMER_DELETED,
    tag: '[customers]',
    amount: doomed.paymentsValue,
    details:
      'Customer DELETED: ' + safeValue(doomed.name) +
      ' | customer=#' + id +
      (doomed.identity ? ' | identity=' + safeValue(doomed.identity) : '') +
      ' | payments_deleted=' + doomed.payments +
      ' | payments_value=' + doomed.paymentsValue +
      ' | tickets_deleted=' + doomed.tickets +
      ' | log_rows_deleted=' + doomed.logRows +
      ' | by=' + actor,
  })
}

/**
 * A custom speed is kept as a plan of its own, "Custom 25↓ 10↑": not offered
 * on forms (inactive) and shared by every customer given that same speed. So
 * everything that works from a plan (the router queues, the speed shown on
 * the customer) works for it too, without a second kind of speed to track.
 * It carries no price; the customer's monthly rate is theirs.
 */
async function customSpeedPlan(companyId: number, formData: FormData): Promise<{ id: number } | { error: string }> {
  const down = Number.parseFloat(str(formData, 'custom_down_mbps'))
  const up = Number.parseFloat(str(formData, 'custom_up_mbps'))
  if (!(down > 0) || !(up > 0) || down > 10000 || up > 10000) {
    return { error: 'Enter the custom download and upload speed in Mbps.' }
  }
  const name = 'Custom ' + down + '/' + up
  const db = tenantClient()
  const { data: found } = await db
    .from('service_plans')
    .select('id')
    .eq('company_id', companyId)
    .eq('name', name)
    .eq('speed_down_mbps', down)
    .eq('speed_up_mbps', up)
    .limit(1)
  const existing = (found ?? [])[0] as { id: number } | undefined
  if (existing) return { id: existing.id }
  const { data, error } = await db
    .from('service_plans')
    .insert({
      company_id: companyId,
      name,
      speed_down_mbps: down,
      speed_up_mbps: up,
      monthly_price: 0,
      status: 'inactive',
      description: 'Custom speed for individual customers',
    })
    .select('id')
    .single()
  if (error || !data) return { error: 'Could not save the custom speed: ' + (error?.message ?? 'no reply') }
  return { id: (data as { id: number }).id }
}
