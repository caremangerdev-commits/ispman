import { getGeneralSettings } from '@/lib/data/company'
import { getSchemaCapabilities } from '@/lib/schema'
import { taxIdLabel } from '@/lib/tax-id'
import type { Metadata } from 'next'
import Link from 'next/link'

import { BackLink } from '@/components/ui/BackLink'
import { notFound } from 'next/navigation'
import { Plus } from 'lucide-react'

import { CustomerDetail } from '@/components/customers/CustomerDetail'
import { customerAccessPoint } from '@/lib/network/site-radios'
import { ChangeHistory } from '@/components/customers/ChangeHistory'
import { PaymentHistory } from '@/components/customers/PaymentHistory'
import { NetworkHistory } from '@/components/customers/NetworkHistory'
import { CustomerEquipment } from '@/components/customers/CustomerEquipment'
import { TabLink, TabPanel } from '@/components/customers/CustomerTabs'
import { OneOffCharges } from '@/components/customers/OneOffCharges'
import { listCustomerCharges } from '@/lib/data/charges'
import { listPaymentCategories } from '@/lib/data/payment-categories'
import { TicketPriorityBadge, TicketStatusBadge } from '@/components/tickets/TicketBadges'
import { lastBalanceAdjustment } from '@/lib/data/balance-adjustments'
import { lastChargeFor } from '@/lib/data/billing-engine'
import { companySymbol } from '@/lib/data/currency'
import { customerUsage } from '@/lib/data/usage'
import { customerDevices } from '@/lib/data/customer-devices'
import { listOlts } from '@/lib/data/olts'
import { UsageBlock } from '@/components/customers/UsageBlock'
import { listCustomerChanges } from '@/lib/data/customer-changes'
import { listNetworkHistory } from '@/lib/data/network-events'
import { provisionPlan } from '@/lib/data/provision'
import { canProvision } from '@/lib/status'
import {
  getCustomerAddonIds, listAdditionalServices, listMiscCategories, listServicePlans,
} from '@/lib/data/catalog'
import {
  getCustomer, getCustomerPayments, getCustomerTickets,
} from '@/lib/data/customers'
import { formatCurrency, formatInstant, fullName, instantToDateOnly, timeAgo } from '@/lib/format'
import { prepaidCalendarFor } from '@/lib/data/prepaid-calendar'
import { can } from '@/lib/permissions'
import { getRadiusStatus } from '@/lib/radius/client'
import { radiusIdentity } from '@/lib/radius/format'
import { requirePermission } from '@/lib/session'
import { withoutPrice } from '@/lib/types'

export const metadata: Metadata = { title: 'Customer · ISPMan' }

export default async function CustomerDetailPage({
  params,
}: PageProps<'/dashboard/customers/[id]'>) {
  const { id } = await params
  const customerId = Number(id)
  if (!Number.isInteger(customerId)) notFound()

  const { company, profile } = await requirePermission('view_customer')
  const customer = await getCustomer(company.id, customerId)
  if (!customer) notFound()

  // A CUSTOMER'S MONEY IS NOT LOADED FOR A ROLE THAT MAY NOT SEE IT — a
  // technician (lib/permissions.ts#view_customer_billing_history). Not loaded,
  // so it cannot be rendered, and cannot leak into the client component's
  // props either: CustomerDetail gets money={null}, and the payment history,
  // bill links and one-off charges are not on the page. The service state —
  // status, expiry, cut-off day, expiry rule — stays.
  const money = can(profile.role, 'view_customer_billing_history')
  const none = <T,>(empty: T) => Promise.resolve(empty)


  const [
    payments, tickets, radius, networkHistory, plans, addons, miscCats, selectedAddonIds,
    balanceAdjustment, changeHistory, settings, caps, lastCharge, charges, paymentCategories,
    calendar, symbol, usage, devices, olts,
  ] = await Promise.all([
      money ? getCustomerPayments(company.id, customerId) : none([]),
      getCustomerTickets(company.id, customerId),
      // MAC for DHCP, PPPoE username for PPPoE — radcheck and radacct are both
      // keyed on that identity, so looking a PPPoE customer up by MAC finds
      // nothing at all.
      getRadiusStatus(
        radiusIdentity({
          customerType: customer.customerType,
          macAddress: customer.mac_address,
          pppoeUsername: customer.pppoeUsername,
        }),
        { companyId: company.id, customerId: customer.id }
      ),
      listNetworkHistory(company.id, customerId, 10),
      listServicePlans(company.id),
      listAdditionalServices(company.id),
      listMiscCategories(company.id),
      getCustomerAddonIds(company.id, customerId),
      // Marks a carried balance that was set by hand rather than by the bill
      // run. Log-derived, so there is no column and no migration behind it.
      money ? lastBalanceAdjustment(company.id, customerId) : none(null),
      // The edit trail for this record. Log-derived like the two above, so
      // there is no column and no migration behind it either.
      listCustomerChanges(company.id, customerId, 10),
      // The company's own word for the tax id, and whether the columns exist.
      getGeneralSettings(company.id),
      getSchemaCapabilities(),
      // The engine's latest charge (migration 0024), for the Last Billed row.
      money ? lastChargeFor(company.id, customerId) : none(null),
      // One-off charges (0025), and the category list a new one is filed
      // under. Both empty until 0025 is applied, and the card then hides.
      money ? listCustomerCharges(company.id, customerId) : none([]),
      money ? listPaymentCategories(company.id) : none([]),
      // Whether the prepaid calendar model applies, which makes the expiry
      // rule (0039) inert — the same test the payment path makes.
      prepaidCalendarFor(company.id),
      companySymbol(company.id),
      // Read off the routers by the usage poller (0053). Not from radacct,
      // which carries no octets for a DHCP customer — see the migration.
      // Absent until 0053 is applied, and the block then hides itself.
      customerUsage(company.id, customerId),
      // What is installed at the premises (0057). Null hides the row.
      customerDevices(company.id, customerId),
      listOlts(company.id),
    ])

  // The access point the customer's radio is on, from the lists of connected
  // radios saved for each access point: by their radio, the MAC on the
  // account, or the address their session has now.
  const accessPoint = await customerAccessPoint(
    company.id, customerId, customer.mac_address ?? null, radius.ip ?? null
  ).catch(() => null)

  const totalPaid = payments.reduce((sum, p) => sum + Number(p.amount ?? 0), 0)

  // The two dates Provision offers — read only when the button will show.
  const provision =
    can(profile.role, 'provision_customer') && canProvision(radius.status)
      ? await provisionPlan(company.id, customer.id)
      : null

  return (
    // A faint grey canvas so the white cards stand apart, as on the Network
    // page. The router setup banner above it is the layout's and stays put.
    <div className="space-y-4 rounded-2xl bg-[#F8FAFC] p-3 sm:p-5">
      {/* A technician or cashier reaches a record by searching and has no
          customer list to go back to; the link would bounce them off an
          access-denied redirect. */}
      <BackLink
        href={can(profile.role, 'view_customer_list') ? '/dashboard/customers' : '/dashboard'}
        className="inline-flex items-center gap-1 text-xs font-medium text-gray-500 transition hover:text-gray-300"
      >
        {can(profile.role, 'view_customer_list') ? 'Back to customers' : 'Back to dashboard'}
      </BackLink>

      <CustomerDetail
        customer={{
          id: customer.id,
          first_name: customer.first_name,
          last_name: customer.last_name,
          email: customer.email,
          phone: customer.phone,
          address: customer.address,
          gps: customer.gps,
          mac_address: customer.mac_address,
          cut_off_date: customer.cut_off_date,
          taxId: customer.taxId,
          taxIdAvailable: caps.taxId,
          taxIdLabel: taxIdLabel(settings.taxIdLabel, settings.country),
          country: settings.country || null,
          accountNumber: customer.accountNumber,
          smsAvailable: customer.smsAvailable,
          smsOptedOut: customer.smsOptedOut,
          emailAvailable: customer.emailAvailable,
          emailOptedOut: customer.emailOptedOut,
          billingAvailable: customer.billingAvailable,
          date_added: customer.date_added,
          customerType: customer.customerType,
          pppoeUsername: customer.pppoeUsername,
          accessPoint: customer.accessPoint,
          expiryMode: customer.expiryMode,
          expiryModeEditable: customer.expiryModeEditable,
          expiryRule: customer.expiryRule,
          anniversaryDay: customer.anniversaryDay,
          expiryRuleAvailable: customer.expiryRuleAvailable,
          calendarModel: calendar.enabled,
          todayYmd: instantToDateOnly(new Date(), settings.timezone),
          catalogAvailable: customer.catalogAvailable,
          connectionType: customer.connectionType,
          customerCategory: customer.customerCategory,
          notes: customer.notes,
          miscCategoryId: customer.miscCategoryId,
          miscCategoryName: customer.miscCategoryName,
          servicePlanId: customer.servicePlanId,
          // Built field by field: the plan row also carries its price, and
          // passing it whole would send that to every role's browser.
          servicePlan: customer.servicePlan
            ? {
                id: customer.servicePlan.id,
                name: customer.servicePlan.name,
                speed_down_mbps: customer.servicePlan.speed_down_mbps,
                speed_up_mbps: customer.servicePlan.speed_up_mbps,
              }
            : null,
        }}
        money={
          money
            ? {
                monthly_rate: customer.monthly_rate,
                balance: customer.balance,
                carried_balance: customer.carried_balance,
                bill_date: customer.bill_date,
                last_billed_date: customer.last_billed_date,
                lastCharge: lastCharge
                  ? { chargedOn: lastCharge.chargedOn, periodStart: lastCharge.periodStart, periodEnd: lastCharge.periodEnd }
                  : null,
                balanceAdjustment,
                paymentCount: payments.length,
                paymentsValue: totalPaid,
                // One-off charges still owed (installation and the like): kept
                // apart from the service balance, which alone drives cut-off.
                chargesOwing: (() => {
                  const open = (charges ?? []).filter((x) => x.status === 'open' && Number(x.outstanding) > 0)
                  return open.length ? { total: open.reduce((t, x) => t + Number(x.outstanding), 0), names: [...new Set(open.map((x) => x.category))] } : null
                })(),
              }
            : null
        }
        radius={radius}
        role={profile.role}
        // Without money: no plan catalogue (choosing a plan sets the rate), and
        // the active add-ons by name only.
        servicePlans={money ? plans : []}
        additionalServices={
          money
            ? addons
            : addons.filter((a) => selectedAddonIds.includes(a.id)).map(withoutPrice)
        }
        miscCategories={miscCats}
        selectedAddonIds={selectedAddonIds}
        provisionPlan={provision}
        devices={devices}
        accessPoint={accessPoint}
        olts={(olts ?? []).map((o) => ({ id: o.id, name: o.name }))}
      />

      {/* ---------------- Overview: what staff check first ---------------- */}
      <TabPanel tab="overview">
        <div className="grid gap-4 lg:grid-cols-2">
          <CustomerEquipment devices={devices} compact />
          {money ? (
            <section className="rounded-xl border border-gray-800 bg-gray-900">
              <header className="flex items-center justify-between gap-3 border-b border-gray-800 px-4 py-2.5">
                <h2 className="text-sm font-semibold text-white">Recent payments</h2>
                {payments.length ? <TabLink tab="billing">All {payments.length} payments</TabLink> : null}
              </header>
              {payments.length === 0 ? (
                <p className="px-4 py-4 text-sm text-gray-500">No payments recorded yet.</p>
              ) : (
                <ul className="divide-y divide-gray-800">
                  {payments.slice(0, 3).map((p) => (
                    <li key={p.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
                      <div className="min-w-0">
                        <p className="text-sm text-gray-200">
                          {formatInstant(p.payment_date, settings.timezone, { day: 'numeric', month: 'short', year: 'numeric' })}
                        </p>
                        <p className="truncate text-xs text-gray-500">
                          {(p.payment_type ?? 'other') + (p.months_paid ? ' · ' + p.months_paid + ' mo' : '') + (p.agent ? ' · ' + p.agent : '')}
                        </p>
                      </div>
                      <span className="font-semibold tabular-nums text-gray-100">{formatCurrency(p.amount, symbol)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ) : null}
        </div>
        <NetworkHistory entries={networkHistory.slice(0, 4)} />
        <div className="-mt-2 text-right"><TabLink tab="activity">All activity</TabLink></div>
      </TabPanel>

      {/* ---------------- Network ---------------- */}
      <TabPanel tab="network">
        {/* How much they have used. Null means migration 0053 is not applied,
            and the block hides rather than showing a zero that would be
            mistaken for a fact. */}
        {usage ? <UsageBlock usage={usage} polling={!usage.empty || caps.routerLogins} /> : null}
      </TabPanel>

      {/* ---------------- Activity: what was done to this record ---------------- */}
      <TabPanel tab="activity">
      <NetworkHistory entries={networkHistory} />

      {/* Sits beside Network History because they answer the same kind of
          question — what has been done to this record, by whom, and when —
          from the two halves of the log that record it. */}
      {/* Without money, an edit to the rate or bill day is left out of the
          trail — it would be the figure the record does not show. */}
      <ChangeHistory entries={changeHistory} hideMoney={!money} />
      </TabPanel>

      <TabPanel tab="billing">
      {caps.charges && money ? (
        <OneOffCharges
          customerId={customer.id}
          customerName={fullName(customer)}
          charges={charges}
          categories={paymentCategories}
          canAdd={can(profile.role, 'add_charge')}
          canManage={can(profile.role, 'manage_charges')}
        />
      ) : null}

      {/* Payment history, with the bill and statement links. Not rendered at
          all without money: there is no empty card saying something is hidden.
          The links' route refuses the role as well (api/customers/[id]/bill). */}
      {money ? (
        <PaymentHistory
          customerId={customer.id}
          customerName={[customer.first_name, customer.last_name].filter(Boolean).join(' ') || 'this customer'}
          symbol={symbol}
          totalLabel={formatCurrency(totalPaid, symbol)}
          lastLabel={payments[0] ? formatCurrency(payments[0].amount, symbol) : null}
          lastDate={payments[0] ? formatInstant(payments[0].payment_date, settings.timezone, { day: 'numeric', month: 'short', year: 'numeric' }) : null}
          canRecord={can(profile.role, 'record_payment')}
          payments={payments.map((p) => ({
            id: p.id,
            ymd: instantToDateOnly(new Date(p.payment_date), settings.timezone),
            date: formatInstant(p.payment_date, settings.timezone, { day: 'numeric', month: 'short', year: 'numeric' }),
            amount: Number(p.amount ?? 0),
            amountLabel: formatCurrency(p.amount, symbol),
            months: p.months_paid ?? null,
            type: p.payment_type ?? 'other',
            agent: p.agent ?? null,
            notes: p.notes ?? null,
            fee:
              Number(p.surcharge) > 0
                ? 'card fee ' + formatCurrency(p.surcharge ?? 0, symbol) + ', charged ' + formatCurrency(p.charged ?? 0, symbol)
                : null,
          }))}
        />
      ) : null}
      </TabPanel>

      <TabPanel tab="support">
      {/* Support tickets */}
      <section className="overflow-hidden rounded-xl border border-gray-800 bg-gray-900">
        <header className="flex items-center justify-between gap-3 border-b border-gray-800 px-5 py-3">
          <h2 className="text-sm font-semibold text-white">Support Tickets</h2>
          <div className="flex items-center gap-3">
            <p className="text-xs text-gray-500">
              {tickets.length} {tickets.length === 1 ? 'ticket' : 'tickets'}
            </p>
            {/* Pre-fills this customer on the create form. */}
            {can(profile.role, 'create_ticket') ? (
              <Link
                href={'/dashboard/tickets/new?customer=' + customer.id}
                className="inline-flex items-center gap-1 rounded-md bg-gray-800 px-2 py-1 text-[11px] font-semibold text-gray-300 transition hover:bg-gray-700"
              >
                <Plus className="h-3 w-3" aria-hidden />
                New Ticket
              </Link>
            ) : null}
          </div>
        </header>

        {tickets.length === 0 ? (
          <p className="px-5 py-10 text-center text-sm text-gray-600">
            No tickets for {fullName(customer)}.
          </p>
        ) : (
          <ul className="divide-y divide-gray-800">
            {tickets.map((t) => {
              return (
                <li key={t.id} className="flex items-center gap-3 px-5 py-2.5">
                  <Link
                    href={'/dashboard/tickets/' + t.id}
                    className="min-w-0 flex-1 truncate text-sm text-gray-200 transition hover:text-blue-400"
                  >
                    {t.title}
                  </Link>
                  <TicketPriorityBadge priority={t.priority} />
                  <TicketStatusBadge status={t.status} />
                  <span className="shrink-0 text-xs text-gray-500">{timeAgo(t.created_at)}</span>
                </li>
              )
            })}
          </ul>
        )}
      </section>
      </TabPanel>
    </div>
  )
}
