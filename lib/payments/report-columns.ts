/** The columns a payments PDF report can show (lib/payments/report-pdf.ts). Safe for the browser. */

export const REPORT_COLUMNS = {
  recorded: 'Date / Time',
  paid_on: 'Payment date',
  customer: 'Customer',
  account: 'Account',
  receipt: 'Receipt',
  amount: 'Amount',
  method: 'Method',
  reference: 'Reference',
  agent: 'Agent',
  months: 'Months',
  purpose: 'For',
  checked: 'Checked off',
  notes: 'Notes',
} as const

export type ReportColumn = keyof typeof REPORT_COLUMNS
export const DEFAULT_COLUMNS: ReportColumn[] = ['recorded', 'customer', 'amount']

export function parseColumns(raw: string | null | undefined): ReportColumn[] {
  const picked = (raw ?? '').split(',').map((s) => s.trim()).filter((s): s is ReportColumn => s in REPORT_COLUMNS)
  return picked.length ? [...new Set(picked)] : DEFAULT_COLUMNS
}

