export type Role =
  | 'super_admin'
  | 'company_admin'
  | 'manager'
  | 'csr'
  | 'cashier'
  | 'technician'
  // A TECHNICIAN WHO ALSO COLLECTS (owner, 2 Nov 2026).
  //
  // Identical to technician in every respect but two: this role may see a
  // customer's billing history and may record a payment. It exists because
  // removing technician from those two on 21 Oct was right for a technician
  // and wrong for the people who do both jobs — install in the morning and
  // take cash at the gate in the afternoon. Trevor Case at Northwind is the
  // case it was added for.
  //
  // A SEPARATE ROLE RATHER THAN GIVING IT BACK TO technician, because
  // `technician` is not one company's word: ten of them exist across five
  // tenants, and handing the role money would open customer balances inside
  // other operators' businesses without them asking. This way the access is
  // granted one person at a time.
  //
  // It is NOT a cashier with tools. A cashier's home is the till and they get
  // no dashboard; this role keeps the technician's home, the technician's job
  // list, and the technician's lack of authority to put an account on the
  // network.
  | 'field_technician'
  // DOOR-TO-DOOR SALES (owner, 3 Nov 2026).
  //
  // The narrowest role in the app. A rep signs prospects up at the gate and
  // sees their own prospects — nothing else. No customer book, no payments
  // screen, no tickets, no network. They are not staff of the office; they are
  // often not staff at all.
  //
  // They CAN take installation money at the door (owner, 3 Nov 2026), which is
  // the one thing that makes this role more than a form. That money is taken
  // against the prospect they just signed, not through the till, so a rep can
  // never collect from a customer they did not sell — see convert_lead.
  | 'sales_rep'
  // A DEMO GUEST (owner, 22 Dec 2026). Never stored in users.role: lib/session.ts
  // gives it to a demo link's login. A manager who can look at everything and
  // take payments in the made-up company, but cannot reach real equipment or
  // make logins. Since the website's "Try the live demo" button, anyone on the
  // internet can be one, so anything that connects the server to an address
  // (routers, tunnels, OLTs, radios, devices) or creates access is left out.
  | 'demo_guest'

export type Permission =
  | 'view_dashboard_kpis'
  | 'view_customer_list'
  | 'view_customer'
  | 'view_customer_billing_history'
  | 'view_customer_tech_info'
  | 'add_customer'
  | 'edit_customer'
  | 'import_customers'
  | 'activate_customer'
  | 'provision_customer'
  | 'extend_disconnect_customer'
  | 'correct_expiry'
  | 'adjust_carried_balance'
  | 'add_charge'
  | 'manage_charges'
  | 'record_payment'
  | 'view_all_payments'
  | 'edit_payment'
  | 'delete_payment'
  | 'delete_customer'
  | 'view_checkoff'
  | 'edit_checkoff'
  | 'view_revenue_reports'
  | 'view_support_tickets'
  | 'create_ticket'
  | 'reply_ticket'
  | 'edit_ticket'
  | 'assign_ticket'
  | 'resolve_ticket'
  | 'resolve_any_ticket'
  | 'reopen_ticket'
  | 'view_network_infrastructure'
  | 'view_nas_management'
  | 'manage_users'
  | 'manage_company_settings'
  | 'manage_router_tunnels'
  | 'apply_router_tunnels_on_server'
  | 'send_bulk_sms'
  | 'view_super_admin_dashboard'
  | 'assign_company_admin'
  // Signing a prospect up at the door, and working the ones you signed.
  | 'manage_leads'
  // Everybody's prospects, not just your own. The office view.
  | 'view_all_leads'
  // Turning a prospect into a customer — and, where money was taken at the
  // door, recording it.
  | 'convert_lead'
  // Deleting a prospect outright. Admin only.
  | 'delete_lead'

const PERMISSIONS: Record<Permission, Role[]> = {
  view_dashboard_kpis: ['super_admin', 'company_admin', 'manager'],
  // Browsing the whole customer book. Roles without it (cashier, technician)
  // reach a customer only by searching — two characters, twenty matches, no
  // paging (lib/search.ts#isSearchQuery) — in every box that searches,
  // including the ticket area's. The SAME ROLE LIST is written into
  // supabase/migrations/0040_customers_browse_rls.sql, which stops the others
  // reading customers directly from the database; change both together.
  view_customer_list: ['super_admin', 'company_admin', 'manager', 'csr'],
  // Opening ONE customer's record, and finding them by search to get there:
  // who they are, where they are, how they connect, and whether their service
  // is on and until when. Every role. It is what /api/search and the customer
  // record page ask for. It carries NO money — that is the next permission.
  view_customer: ['super_admin', 'company_admin', 'manager', 'csr', 'cashier', 'technician', 'field_technician'],
  // A CUSTOMER'S MONEY, every form of it: their balance and credit, their rate
  // and the prices on their plan and add-ons, their bill day and last bill,
  // one-off charges, their payment history, and their statement and bill PDFs.
  // Also the "paid online" bell notifications, which name an amount.
  //
  // TECHNICIAN REMOVED (owner, 21 Oct 2026). A technician is sent out when
  // someone is off, so they keep the service state — active or not, and
  // "expired on 5 Nov" — through view_customer above. What the customer owes
  // is a call to the office, not a number on their screen. This used to be
  // the gate on the record page and the search as well, which is why every
  // role held it; those now ask for view_customer, and this one means money
  // alone. Without it the money is not merely hidden: the server never loads
  // it, and never sends it to the browser (/api/search strips it from hits).
  //
  // Directly from the database, payments and the other money tables are
  // readable by a narrower list still — see
  // supabase/migrations/0041_money_and_ticket_rls.sql.
  // field_technician added with record_payment (owner, 2 Nov 2026): the payment
  // form is built from the customer's balance, so the two travel together.
  view_customer_billing_history: ['super_admin', 'company_admin', 'manager', 'csr', 'cashier', 'field_technician'],
  view_customer_tech_info: ['super_admin', 'company_admin', 'manager', 'csr', 'technician', 'field_technician'],
  add_customer: ['super_admin', 'company_admin', 'manager', 'csr', 'technician', 'field_technician'],
  edit_customer: ['super_admin', 'company_admin', 'manager', 'csr', 'technician', 'field_technician'],
  // Deliberately NOT folded into add_customer. Adding one customer at the
  // counter is routine CSR work; loading someone else's spreadsheet writes
  // hundreds of rows in one unattended pass, decides how every name is split
  // and creates service plans as a side effect. That belongs to whoever answers
  // for the resulting data, so it stops at manager.
  import_customers: ['super_admin', 'company_admin', 'manager'],
  activate_customer: ['super_admin', 'company_admin', 'manager', 'csr'],
  // Creating a subscriber's radcheck rows for the first time is a CSR and
  // management action. Deliberately excludes cashier (billing only) and
  // technician (no authority to put an account on the network).
  provision_customer: ['super_admin', 'company_admin', 'manager', 'csr'],
  extend_disconnect_customer: ['super_admin', 'company_admin', 'manager', 'csr'],
  // UNDOING an extension is narrower than making one. Extending is routine
  // counter work and a CSR does it all day; pulling an expiry BACK takes access
  // away from a customer who can see they were given it, so it stops at
  // manager — the same line edit_payment draws for restating money.
  //
  // The consequence is deliberate: a CSR who extends too far cannot correct it
  // themselves and must escalate. That is the point. The alternative is letting
  // the role that makes the mistake quietly erase it.
  correct_expiry: ['super_admin', 'company_admin', 'manager'],
  // Writing a customer's carried balance by hand bypasses the bill run and
  // every payment. It is the same authority as restating a payment, so it sits
  // on the same line — and pointedly excludes cashier, who may take money but
  // may not decide what is owed.
  adjust_carried_balance: ['super_admin', 'company_admin', 'manager'],
  // Putting a one-off charge on a customer, or voiding one, decides what they
  // owe — the same authority as adjusting the carried balance, for the same
  // reason. Anyone who may record a payment may TAKE money against a charge.
  // Technicians record the work they did on a visit; only the office voids.
  add_charge: ['super_admin', 'company_admin', 'manager', 'technician', 'field_technician'],
  manage_charges: ['super_admin', 'company_admin', 'manager'],
  // TECHNICIAN REMOVED (owner, 21 Oct 2026), with view_customer_billing_history
  // and for the same reason: taking a payment shows what the customer owes, and
  // the screen leads with the taker's own collections and totals. Every role
  // left here also holds view_customer_billing_history, and must — the payment
  // form is built from a customer's balance. A technician who collects cash in
  // the field needs a role that may see money.
  //
  // FIELD TECHNICIAN ADDED (owner, 2 Nov 2026). The role above, for somebody
  // who installs and collects. It does not reopen this to `technician`.
  record_payment: ['super_admin', 'company_admin', 'manager', 'csr', 'cashier', 'field_technician'],
  // The whole payments book — every payment the company has ever taken, by
  // anyone. NARROWED FROM csr AND cashier, who used to hold this.
  //
  // Taking money and reviewing all of it are different jobs. A cashier cashes
  // up against their OWN collections, which the record-payment screen shows
  // them directly: running totals since their last checkoff and the list of
  // payments behind them (components/payments/MyCollections.tsx). That is the
  // figure they answer for, and it is a better one for the purpose than the
  // company-wide list, which was never scoped to them or to the checkoff
  // boundary.
  //
  // A CSR keeps the answer to "did this customer's payment go through" — the
  // Payment History on the customer's own record, which
  // view_customer_billing_history still grants them.
  //
  // The role list is currently IDENTICAL to view_revenue_reports and the two
  // are deliberately not merged: this one means "may read the payments book",
  // that one means "may see aggregate revenue". Handing a CSR the list back
  // should not also hand them revenue reporting.
  //
  // THE SAME ROLE LIST is written into
  // supabase/migrations/0041_money_and_ticket_rls.sql: the roles that may read
  // payments and the other money tables directly from the database. Change both
  // together.
  view_all_payments: ['super_admin', 'company_admin', 'manager'],
  // Correcting a recorded payment is a management action: a cashier may take a
  // payment but may not go back and restate one.
  edit_payment: ['super_admin', 'company_admin', 'manager'],
  // Destroying the record of money received is the narrowest right in the app.
  delete_payment: ['super_admin', 'company_admin'],
  // ON THE SAME LINE AS delete_payment, AND FOR THE SAME REASON. Deleting a
  // customer deletes every payment they ever made — plus their tickets and
  // their audit trail — so it is that right exercised in bulk and cannot sit
  // below it. The largest single delete available today would destroy 11
  // payments worth J$80,000.
  //
  // Its own permission rather than a narrowing of manage_company_settings,
  // which used to gate it. That one also carries the whole Settings section —
  // company profile, service plans, add-ons, misc categories, the NAS test —
  // and taking those from a manager to move one button would be a large price
  // for a small fix. Managers keep Settings and lose only this.
  delete_customer: ['super_admin', 'company_admin'],
  view_checkoff: ['super_admin', 'company_admin', 'manager'],
  // RESTATING A HANDOVER IS NARROWER THAN RECORDING ONE. A manager may check an
  // agent off, but changing when it happened, who it was, or how much was
  // handed over rewrites the record of money — the same line delete_payment
  // draws. Every edit needs a reason and is logged with both values.
  edit_checkoff: ['super_admin', 'company_admin'],
  view_revenue_reports: ['super_admin', 'company_admin', 'manager'],
  // Cashier included deliberately: they already see tickets on a customer
  // record, so excluding them from the dashboard panel only made the two
  // surfaces disagree.
  view_support_tickets: ['super_admin', 'company_admin', 'manager', 'csr', 'cashier', 'technician', 'field_technician'],
  // A TECHNICIAN DOES THEIR OWN WORK; SOMEONE ELSE DECIDES WHO DOES WHAT
  // (owner, 21 Oct 2026). The office roles raise, reword, reprioritise, assign,
  // resolve and reopen any ticket. A technician opens tickets, talks on them —
  // replies, internal notes, photos — and resolves the ones assigned to them.
  // Every rule that depends on WHICH ticket (is it theirs?) is in
  // lib/ticket-rules.ts, read by the actions and the page alike.
  //
  // Opening a ticket. A technician's lands at the default priority, assigned
  // to them or to nobody: choosing someone else, or a priority, is
  // assign_ticket and edit_ticket below, checked in createTicket.
  create_ticket: ['super_admin', 'company_admin', 'manager', 'csr', 'cashier', 'technician', 'field_technician'],
  // Adding to the conversation: a reply to the customer, an internal note, a
  // photo. Any ticket the role can see — a note on a ticket that is not yours
  // is how the person it is assigned to finds out what you saw.
  reply_ticket: ['super_admin', 'company_admin', 'manager', 'csr', 'cashier', 'technician', 'field_technician'],
  // Deciding what a ticket IS: its title, description and priority, after it is
  // opened or while opening it. The description is the opener's own words, so
  // a technician adds a note instead of rewriting it.
  //
  // THIS ROLE LIST is also the one 0041_money_and_ticket_rls.sql lets write
  // support_tickets and ticket_messages directly. Change both together.
  edit_ticket: ['super_admin', 'company_admin', 'manager', 'csr', 'cashier'],
  // Deciding who works it — anyone other than yourself, at any point.
  assign_ticket: ['super_admin', 'company_admin', 'manager', 'csr', 'cashier'],
  // Resolving a ticket assigned to YOU. The app has one finished state,
  // Resolved; "work done" is that.
  resolve_ticket: ['super_admin', 'company_admin', 'manager', 'csr', 'cashier', 'technician', 'field_technician'],
  // Resolving a ticket assigned to somebody else, or to nobody.
  resolve_any_ticket: ['super_admin', 'company_admin', 'manager', 'csr', 'cashier'],
  // Putting a resolved ticket back into play overrides whoever resolved it.
  reopen_ticket: ['super_admin', 'company_admin', 'manager', 'csr', 'cashier'],
  view_network_infrastructure: ['super_admin', 'company_admin', 'manager', 'csr', 'technician', 'field_technician'],
  view_nas_management: ['super_admin', 'company_admin', 'manager'],
  // Manager included: they run the team day to day. The guardrails that matter
  // live in app/actions/users.ts and are checked against the TARGET row, not
  // the caller — nobody may touch their own account, an admin row, or hand out
  // an admin role, whichever role they hold.
  manage_users: ['super_admin', 'company_admin', 'manager'],
  manage_company_settings: ['super_admin', 'company_admin', 'manager'],
  // Company admin and above (owner, 13 Oct 2026; was the platform operator
  // alone). Adding a router writes a client entry on the RADIUS server every
  // tenant shares and hands out that router's RADIUS secret, so it stops above
  // manager. A company sees and changes only its own routers; the gateway in
  // lib/radius/operations.ts refuses any address outside the tunnel network.
  manage_router_tunnels: ['super_admin', 'company_admin'],
  // The other half of every tunnel change needs root on the server — adding
  // the WireGuard peer, restarting the RADIUS server — and only the platform
  // operator has that. So only they are shown the server blocks and how the
  // server is set up; a tenant is told the operator does that half.
  apply_router_tunnels_on_server: ['super_admin'],
  // Texting the customer base is not a counter action. A cashier records a
  // payment for one person standing in front of them; this reaches every
  // customer at once, from the company's own number, and cannot be recalled
  // once the relay has it. Manager and above, deliberately excluding cashier
  // and CSR.
  //
  // NOT folded into manage_company_settings even though the roles match today:
  // that permission is about configuring the tenant, this one is about speaking
  // to its customers, and the day those two want different answers they must be
  // separately adjustable. Configuring SMS still needs
  // manage_company_settings — turning the feature on and using it are different
  // acts.
  send_bulk_sms: ['super_admin', 'company_admin', 'manager'],
  view_super_admin_dashboard: ['super_admin'],
  assign_company_admin: ['super_admin'],
  // DOOR-TO-DOOR PROSPECTS (owner, 3 Nov 2026).
  //
  // Adding one, and working the ones you added. A rep holds this and almost
  // nothing else; the office roles hold it because somebody has to be able to
  // fix a number typed wrong at a gate.
  //
  // NOT given to technician or field_technician: a technician's job list is
  // installs, and a prospect is not an install until somebody has sold it.
  manage_leads: ['super_admin', 'company_admin', 'manager', 'csr', 'sales_rep'],
  // WHOSE PROSPECTS YOU SEE. Without this the list is filtered to your own
  // rows (lib/data/leads.ts), which is the whole of a rep's view: one rep must
  // not be able to read another's book, work their doors, or see what they
  // quoted.
  view_all_leads: ['super_admin', 'company_admin', 'manager', 'csr'],
  // TURNING A PROSPECT INTO A CUSTOMER. Creates the customer row, raises the
  // installation fee as a one-off charge, and records any money handed over.
  //
  // A REP HOLDS THIS, which is the deliberate part: they agreed the price and
  // they are holding the cash, so the record has to be able to exist at the
  // moment the money changes hands. Anything else means a rep's takings are
  // invisible until the office types them in, which is how money goes missing.
  //
  // It is narrower than record_payment and does not imply it. A rep may only
  // convert a prospect THEY can see, so with view_all_leads absent that is a
  // prospect they signed up themselves. They cannot reach the till, cannot
  // search the customer book, and cannot take a payment from anybody else.
  convert_lead: ['super_admin', 'company_admin', 'manager', 'csr', 'sales_rep'],
  // DELETING A PROSPECT. Admin only (owner, 10 Nov 2026).
  //
  // Deliberately narrower than manage_leads, which lets anyone who can see a
  // prospect EDIT it. Editing leaves a record that can be corrected again;
  // deleting does not, and the row is a rep's work — a knocked door, a quoted
  // price, and sometimes the only trace of money that changed hands. One rep
  // must not be able to make another's day disappear, and a rep must not be
  // able to tidy away a prospect they mishandled.
  //
  // Not given to manager: a manager can mark a prospect not interested, which
  // is the honest way to close one off, and that is reversible.
  delete_lead: ['super_admin', 'company_admin'],
}

/** What a demo guest may NOT do that a manager may (see the demo_guest role). */
const DEMO_GUEST_WITHHELD = new Set<Permission>([
  'manage_router_tunnels',
  'apply_router_tunnels_on_server',
  'manage_users',
  'manage_company_settings',
  'send_bulk_sms',
  'import_customers',
  'delete_customer',
])
for (const [permission, roles] of Object.entries(PERMISSIONS) as [Permission, Role[]][]) {
  if (roles.includes('manager') && !DEMO_GUEST_WITHHELD.has(permission)) roles.push('demo_guest')
}

export function can(role: Role, permission: Permission): boolean {
  return PERMISSIONS[permission]?.includes(role) ?? false
}

export function canAny(role: Role, permissions: Permission[]): boolean {
  return permissions.some((p) => can(role, p))
}

export const ROLES: Role[] = [
  'super_admin', 'company_admin', 'manager', 'csr', 'cashier',
  'technician', 'field_technician', 'sales_rep',
]

/** Human labels for the UI. */
export const ROLE_LABELS: Record<Role, string> = {
  super_admin: 'Super Admin',
  company_admin: 'Company Admin',
  manager: 'Manager',
  csr: 'CSR',
  cashier: 'Cashier',
  technician: 'Technician',
  // Named for the job and not for the extra right, so the person picking it
  // from a list recognises it. "Technician (payments)" would read as a
  // permission setting; this reads as a job somebody has.
  field_technician: 'Field Technician',
  sales_rep: 'Sales Rep',
  demo_guest: 'Demo guest',
}

const VALID_ROLES = new Set<string>(ROLES)

/**
 * Coerces whatever is stored in `users.role` to a known Role.
 *
 * The column is a plain varchar, so legacy or mistyped values are possible.
 * Anything unrecognised falls back to the least-privileged role rather than
 * defaulting open.
 */
export function toRole(value: string | null | undefined): Role {
  return VALID_ROLES.has(value ?? '') ? (value as Role) : 'technician'
}
