import { NextResponse, type NextRequest } from 'next/server'

import { listMiscCategories } from '@/lib/data/catalog'
import { PAYMENT_METHOD_LABELS, type PaymentMethod } from '@/lib/data/checkoff'
import { getGeneralSettings } from '@/lib/data/company'
import { companySymbol } from '@/lib/data/currency'
import { listPayments } from '@/lib/data/payments'
import { paymentsReportPdf, parseColumns } from '@/lib/payments/report-pdf'
import { can } from '@/lib/permissions'
import { getSession } from '@/lib/session'

/**
 * GET /api/payments/report — the Payments page's filtered rows as a PDF,
 * in the columns picked (?cols=recorded,customer,amount). Same filters and
 * the same permission as the CSV export beside it.
 */
export async function GET(request: NextRequest) {
  const { company, profile } = await getSession()
  if (!can(profile.role, 'view_revenue_reports')) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const sp = request.nextUrl.searchParams
  const one = (k: string) => sp.get(k) ?? ''
  const hhmm = (v: string) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : '')

  const [settings, symbol, cats] = await Promise.all([
    getGeneralSettings(company.id),
    companySymbol(company.id),
    listMiscCategories(company.id),
  ])
  const from = one('from')
  const to = one('to')
  const fromTime = from ? hhmm(one('fromTime')) : ''
  const toTime = to ? hhmm(one('toTime')) : ''

  const result = await listPayments({
    companyId: company.id,
    from, to, fromTime, toTime, timeZone: settings.timezone,
    type: one('type'),
    query: one('q'),
    agent: one('agent'),
    checked: one('checked'),
    category: one('category'),
    all: true,
  })

  // "Nov 6, 2026, 6:00 PM to Nov 17, 2026", from the filters as given.
  const dayText = (ymd: string) => {
    const [y, m, d] = ymd.split('-').map(Number)
    return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' })
  }
  const timeText = (t: string) => {
    const [h, mi] = t.split(':').map(Number)
    return (h % 12 || 12) + ':' + String(mi).padStart(2, '0') + ' ' + (h < 12 ? 'AM' : 'PM')
  }
  const end = (d: string, t: string) => dayText(d) + (t ? ', ' + timeText(t) : '')
  const range = from && to
    ? (from === to && !fromTime && !toTime ? dayText(from) : end(from, fromTime) + ' to ' + end(to, toTime))
    : from ? 'From ' + end(from, fromTime)
    : to ? 'Up to ' + end(to, toTime)
    : 'All dates'

  const custom = one('title').trim().slice(0, 80)
  const title = custom || 'Payments: ' + range
  const subtitle: string[] = []
  if (custom) subtitle.push(range)
  if (one('agent')) subtitle.push('Agent: ' + one('agent'))
  if (one('type')) subtitle.push('Method: ' + (PAYMENT_METHOD_LABELS[one('type') as PaymentMethod] ?? one('type')))
  if (one('category')) {
    const c = one('category')
    subtitle.push('Category: ' + (c === 'none' ? 'Uncategorised' : cats.find((x) => String(x.id) === c)?.name ?? c))
  }
  if (one('checked') === 'yes') subtitle.push('Checked off only')
  if (one('checked') === 'no') subtitle.push('Not yet checked off')
  if (one('q')) subtitle.push('Search: ' + one('q'))

  const pdf = paymentsReportPdf({
    companyName: company.name,
    title,
    subtitle,
    rows: result.rows,
    columns: parseColumns(one('cols')),
    total: result.totalCollected,
    symbol,
    timeZone: settings.timezone,
  })

  const name = (one('agent') ? one('agent') + ' ' : '') + 'payments ' + (from || 'all') + (to && to !== from ? ' to ' + to : '')
  const filename = name.replace(/[^A-Za-z0-9 ._-]/g, '').trim() + '.pdf'
  return new NextResponse(Buffer.from(pdf), {
    headers: {
      'Content-Type': 'application/pdf',
      // Opens in the browser's viewer, where it can be printed or saved.
      'Content-Disposition': 'inline; filename="' + filename + '"',
      'Cache-Control': 'no-store',
    },
  })
}
