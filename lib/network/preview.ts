import 'server-only'

import { createAdminClient } from '@/lib/supabase/admin'

/**
 * The switch for the upgraded Network pages (migration 0094,
 * companies.network_preview). The demo company first, then West Central,
 * then the others. False before the migration, so nothing changes early.
 */
export async function networkPreview(companyId: number): Promise<boolean> {
  const { data, error } = await createAdminClient().from('companies').select('network_preview').eq('id', companyId).maybeSingle()
  if (error) return false
  return Boolean((data as { network_preview?: boolean } | null)?.network_preview)
}
