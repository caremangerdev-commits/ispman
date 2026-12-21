import { getSession } from '@/lib/session'
import { tenantClient } from '@/lib/supabase/tenant'

/** Downloads one OLT backup as a text file, for the company that owns it. */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await getSession()
  const { id } = await ctx.params
  const { data } = await tenantClient()
    .from('olt_backups')
    .select('config, taken_at, olt_id, olts(name)')
    .eq('company_id', session.company.id)
    .eq('id', Number(id))
    .maybeSingle()
  const row = data as { config: string; taken_at: string; olts: { name: string } | null } | null
  if (!row) return new Response('Not found', { status: 404 })
  const name = (row.olts?.name ?? 'olt').replace(/[^A-Za-z0-9-]+/g, '-') + '-' + row.taken_at.slice(0, 16).replace(/[:T]/g, '-') + '.txt'
  return new Response(row.config, {
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'content-disposition': 'attachment; filename="' + name + '"',
      'cache-control': 'no-store',
    },
  })
}
