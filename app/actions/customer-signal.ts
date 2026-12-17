'use server'

import { customerSignal, type CustomerSignal } from '@/lib/network/radio-jobs'
import { can } from '@/lib/permissions'
import { getSession } from '@/lib/session'

/** The customer's radio signal, read now from the access point it is connected to. */
export async function loadCustomerSignal(customerId: number, currentIp?: string | null): Promise<CustomerSignal> {
  const session = await getSession()
  if (!can(session.profile.role, 'view_customer_tech_info')) {
    return { ok: false, reason: 'error', error: 'You do not have permission to see this.' }
  }
  try {
    // Only an address shape is passed on; it is used to find a radio among
    // this company's own access points, nothing else.
    const ip = typeof currentIp === 'string' && /^\d{1,3}(\.\d{1,3}){3}$/.test(currentIp) ? currentIp : null
    return await customerSignal(session.company.id, Number(customerId), ip)
  } catch (err) {
    return { ok: false, reason: 'error', error: err instanceof Error ? err.message : String(err) }
  }
}
