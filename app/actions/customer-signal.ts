'use server'

import { customerSignal, type CustomerSignal } from '@/lib/network/radio-jobs'
import { can } from '@/lib/permissions'
import { getSession } from '@/lib/session'

/** The customer's radio signal, read now from the access point it is connected to. */
export async function loadCustomerSignal(customerId: number): Promise<CustomerSignal> {
  const session = await getSession()
  if (!can(session.profile.role, 'view_customer_tech_info')) {
    return { ok: false, reason: 'error', error: 'You do not have permission to see this.' }
  }
  try {
    return await customerSignal(session.company.id, Number(customerId))
  } catch (err) {
    return { ok: false, reason: 'error', error: err instanceof Error ? err.message : String(err) }
  }
}
