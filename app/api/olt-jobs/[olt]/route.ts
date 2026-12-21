import { listOltBackups, oltJobs } from '@/app/actions/olt-jobs'

/**
 * Backups and jobs for one OLT, for OLT tools and the progress banner.
 *
 * A plain GET rather than server actions: the browser runs server actions one
 * at a time, so these sat behind the OLT's ONU list (which can take half a
 * minute on a big OLT) and the page showed "Checking backups…" all that time.
 */
export async function GET(req: Request, ctx: { params: Promise<{ olt: string }> }) {
  const { olt } = await ctx.params
  const id = Number(olt)
  if (!Number.isFinite(id)) return Response.json({ error: 'bad olt' }, { status: 400 })
  const only = new URL(req.url).searchParams.get('only')
  const [backups, jobs] = await Promise.all([
    only === 'latest' ? Promise.resolve(null) : listOltBackups(id),
    oltJobs(id, only === 'latest' ? 1 : 10),
  ])
  return Response.json({ backups, jobs }, { headers: { 'cache-control': 'no-store' } })
}
