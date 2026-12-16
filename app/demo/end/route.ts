import { NextResponse } from 'next/server'

import { appOrigin } from '@/lib/demo'
import { createClient } from '@/lib/supabase/server'

/**
 * Where lib/session.ts sends a demo account whose link has run out or been
 * ended. A route rather than a page because signing out writes cookies.
 */
export const dynamic = 'force-dynamic'

export async function GET() {
  const supabase = await createClient()
  await supabase.auth.signOut()
  return NextResponse.redirect(appOrigin() + '/demo/ended', 303)
}
