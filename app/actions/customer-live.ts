'use server'

import { getCustomer } from '@/lib/data/customers'
import { isDemoCompany } from '@/lib/demo'
import { liveSession, type LiveSession } from '@/lib/network/live-session'
import { can } from '@/lib/permissions'
import { getSession } from '@/lib/session'

/**
 * Asks the customer's router, right now, whether they are connected
 * (lib/network/live-session.ts). Called by the customer page after it opens,
 * so the page never waits on a router.
 */
export async function checkCustomerOnline(customerId: number): Promise<LiveSession> {
  const checkedAt = new Date().toISOString()
  const session = await getSession()
  if (!can(session.profile.role, 'view_customer')) return { state: 'unknown', reason: 'You do not have permission to see this.', checkedAt }
  const companyId = session.company.id

  // The demo company has no routers: a believable answer instead.
  if (await isDemoCompany(companyId)) {
    await new Promise((r) => setTimeout(r, 900))
    if (Number(customerId) % 9 === 4) return { state: 'offline', routers: 1, checkedAt }
    return { state: 'online', router: 'Core router', address: '10.20.' + (Number(customerId) % 200) + '.' + (20 + (Number(customerId) % 180)), uptime: ((n) => n + (n === 1 ? ' day' : ' days'))(1 + (Number(customerId) % 6)), how: 'arp', checkedAt }
  }

  const c = await getCustomer(companyId, Number(customerId))
  if (!c) return { state: 'unknown', reason: 'Customer not found.', checkedAt }
  const type = c.customerType === 'pppoe' ? 'pppoe' : c.customerType === 'hotspot' ? 'hotspot' : 'dhcp'
  try {
    return await liveSession(companyId, c.id, { type, mac: c.mac_address ?? null, username: c.pppoeUsername ?? null })
  } catch (err) {
    return { state: 'unknown', reason: err instanceof Error ? err.message : 'Could not check the router.', checkedAt }
  }
}
