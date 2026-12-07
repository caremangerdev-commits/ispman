import { PAYMENT_METHOD_LABELS } from '@/lib/data/checkoff'
import type { PaymentListRow } from '@/lib/data/payments'
import { A4, buildPdfDocument, textOp, textWidth, type PdfFont } from '@/lib/pdf-writer'
import { receiptNumber } from '@/lib/receipt'
import { REPORT_COLUMNS, type ReportColumn } from '@/lib/payments/report-columns'

export { DEFAULT_COLUMNS, parseColumns, REPORT_COLUMNS, type ReportColumn } from '@/lib/payments/report-columns'

/**
 * A printable payments report: the rows the Payments page's filters produced,
 * in the columns staff pick, oldest first, with a total. The kind of list a
 * cashier's checkoff is checked against ("Michelle Bennett, 6 PM 6 Nov to 17
 * Nov"), which until 7 Dec 2026 had to be asked of Claude.
 *
 * Drawn with lib/pdf-writer.ts like the bills. Portrait for up to five
 * columns, landscape beyond, so nothing is squeezed.
 */

/** Relative widths; the page width is shared out by these. */
const WEIGHT: Record<ReportColumn, number> = {
  recorded: 2.2, paid_on: 1.3, customer: 2.4, account: 1, receipt: 1.1, amount: 1.1,
  method: 1.2, reference: 1.4, agent: 1.6, months: 0.8, purpose: 1.4, checked: 1, notes: 2.4,
}
const RIGHT: ReportColumn[] = ['amount', 'months']

type Rgb = [number, number, number]
const INK: Rgb = [17, 24, 39]
const MUTED: Rgb = [107, 114, 128]
const BAND: Rgb = [243, 244, 246]

export function paymentsReportPdf(opts: {
  companyName: string
  title: string
  subtitle: string[]
  rows: PaymentListRow[]
  columns: ReportColumn[]
  total: number
  symbol: string
  timeZone: string
}): Uint8Array {
  const landscape = opts.columns.length > 5
  const W = landscape ? A4.height : A4.width
  const H = landscape ? A4.width : A4.height
  const M = 40
  const usable = W - M * 2
  const weights = opts.columns.map((c) => WEIGHT[c])
  const sum = weights.reduce((a, b) => a + b, 0)
  const widths = weights.map((w) => (w / sum) * usable)
  const xs = widths.map((_, i) => M + widths.slice(0, i).reduce((a, b) => a + b, 0))

  const money = (n: number) =>
    opts.symbol + n.toLocaleString('en-US', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })
  const when = (iso: string) => {
    try {
      return new Date(iso).toLocaleString('en-US', {
        timeZone: opts.timeZone, month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
      })
    } catch {
      return iso
    }
  }
  const day = (ymd: string | null) => {
    if (!ymd) return ''
    const [y, m, d] = ymd.slice(0, 10).split('-').map(Number)
    return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' })
  }
  const cell = (r: PaymentListRow, c: ReportColumn): string => {
    switch (c) {
      case 'recorded': return when(r.payment_date)
      case 'paid_on': return day(r.paid_on ?? r.payment_date)
      case 'customer': return r.customerName
      case 'account': return r.accountNumber ?? ''
      case 'receipt': return receiptNumber(r.id)
      case 'amount': return money(r.amount)
      case 'method': return PAYMENT_METHOD_LABELS[r.method] ?? r.method
      case 'reference': return r.reference ?? ''
      case 'agent': return r.agent ?? ''
      case 'months': return r.months_paid == null ? '' : String(r.months_paid)
      case 'purpose': return r.kind === 'other' ? r.purpose ?? 'Other' : 'Service'
      case 'checked': return r.checkedOff ? 'Yes' : 'No'
      case 'notes': return r.notes ?? ''
    }
  }

  /** Cuts text to fit its column, with an ellipsis. */
  const fit = (t: string, w: number, font: PdfFont, size: number) => {
    if (textWidth(t, size, font) <= w) return t
    let s = t
    while (s.length > 1 && textWidth(s + '…', size, font) > w) s = s.slice(0, -1)
    return s + '…'
  }

  const pages: string[][] = [[]]
  let ops = pages[0]
  const text = (t: string, x: number, top: number, size: number, o: { font?: PdfFont; colour?: Rgb; right?: number } = {}) => {
    if (!t) return
    const font = o.font ?? 'F1'
    const at = o.right !== undefined ? o.right - textWidth(t, size, font) : x
    ops.push(textOp(t, at, H - top, size, { font, colour: o.colour ?? INK }))
  }
  const rect = (x: number, top: number, w: number, h: number, c: Rgb) =>
    ops.push((c[0] / 255).toFixed(3) + ' ' + (c[1] / 255).toFixed(3) + ' ' + (c[2] / 255).toFixed(3) +
      ' rg ' + x.toFixed(2) + ' ' + (H - top - h).toFixed(2) + ' ' + w.toFixed(2) + ' ' + h.toFixed(2) + ' re f')
  const rule = (top: number, weight = 0.8) =>
    ops.push('0 0 0 RG ' + weight + ' w ' + M + ' ' + (H - top).toFixed(2) + ' m ' + (W - M) + ' ' + (H - top).toFixed(2) + ' l S')

  const SIZE = 9.5
  const ROW = 17
  const PAD = 4

  const header = (top: number) => {
    opts.columns.forEach((c, i) => {
      const label = REPORT_COLUMNS[c]
      if (RIGHT.includes(c)) text(label, 0, top, SIZE, { font: 'F2', right: xs[i] + widths[i] - PAD })
      else text(label, xs[i] + PAD, top, SIZE, { font: 'F2' })
    })
    rule(top + 5)
    return top + ROW
  }

  // Title block, first page only.
  let y = M + 6
  text(opts.companyName, M, y, 9.5, { colour: MUTED })
  y += 24
  text(opts.title, M, y, 17, { font: 'F2' })
  y += 6
  for (const line of opts.subtitle) {
    y += 15
    text(line, M, y, 10)
  }
  y += 26
  y = header(y)

  const ordered = [...opts.rows].sort((a, b) => a.payment_date.localeCompare(b.payment_date) || a.id - b.id)
  ordered.forEach((r, n) => {
    if (y + ROW > H - M - 20) {
      pages.push([])
      ops = pages[pages.length - 1]
      y = header(M + 10)
    }
    if (n % 2 === 1) rect(M, y - 12, usable, ROW, BAND)
    opts.columns.forEach((c, i) => {
      const t = fit(cell(r, c), widths[i] - PAD * 2, 'F1', SIZE)
      if (RIGHT.includes(c)) text(t, 0, y, SIZE, { right: xs[i] + widths[i] - PAD })
      else text(t, xs[i] + PAD, y, SIZE)
    })
    y += ROW
  })

  if (y + ROW > H - M) {
    pages.push([])
    ops = pages[pages.length - 1]
    y = M + 10
  }
  rule(y - 11)
  y += 4
  const label = 'Total (' + opts.rows.length + ' payment' + (opts.rows.length === 1 ? '' : 's') + ')'
  text(label, M + PAD, y, SIZE + 0.5, { font: 'F2' })
  const amountAt = opts.columns.indexOf('amount')
  const right = amountAt >= 0 ? xs[amountAt] + widths[amountAt] - PAD : W - M - PAD
  text(money(opts.total), 0, y, SIZE + 0.5, { font: 'F2', right })

  // Page numbers when there is more than one page.
  if (pages.length > 1) {
    pages.forEach((p, i) => {
      ops = p
      text('Page ' + (i + 1) + ' of ' + pages.length, 0, H - M + 14, 8, { colour: MUTED, right: W - M })
    })
  }

  return buildPdfDocument({ width: W, height: H, pages: pages.map((p) => p.join('\n')), images: [] })
}
