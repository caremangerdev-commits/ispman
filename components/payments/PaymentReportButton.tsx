'use client'

import { FileText } from 'lucide-react'
import { useState } from 'react'
import { createPortal } from 'react-dom'

import { Modal, settingsInput } from '@/components/settings/Modal'
import { DEFAULT_COLUMNS, REPORT_COLUMNS, type ReportColumn } from '@/lib/payments/report-columns'

const STORE = 'ispman.paymentReport.columns'

function remembered(): ReportColumn[] {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE) ?? 'null') as string[] | null
    const ok = (raw ?? []).filter((c): c is ReportColumn => c in REPORT_COLUMNS)
    return ok.length ? ok : DEFAULT_COLUMNS
  } catch {
    return DEFAULT_COLUMNS
  }
}

/**
 * "PDF report" beside Export CSV: the rows the filters show, as a printable
 * list in the columns picked. The picked columns are remembered on this
 * computer for next time.
 */
export function PaymentReportButton({ query }: { query: string }) {
  const [open, setOpen] = useState(false)
  const [cols, setCols] = useState<ReportColumn[]>(DEFAULT_COLUMNS)
  const [title, setTitle] = useState('')

  const start = () => {
    setCols(remembered())
    setOpen(true)
  }

  const toggle = (c: ReportColumn) =>
    setCols((cur) => (cur.includes(c) ? cur.filter((x) => x !== c) : [...cur, c]))

  // Columns print in the order they are listed here, not the order clicked.
  const ordered = (Object.keys(REPORT_COLUMNS) as ReportColumn[]).filter((c) => cols.includes(c))

  const go = () => {
    try {
      localStorage.setItem(STORE, JSON.stringify(ordered))
    } catch {}
    const p = new URLSearchParams(query)
    p.delete('page')
    p.set('cols', ordered.join(','))
    if (title.trim()) p.set('title', title.trim())
    window.open('/api/payments/report?' + p.toString(), '_blank', 'noopener')
    setOpen(false)
  }

  return (
    <>
      <button
        type="button"
        onClick={start}
        className="inline-flex items-center gap-1.5 rounded-lg bg-gray-800 px-3 py-2 text-xs font-semibold text-gray-300 transition hover:bg-gray-700"
      >
        <FileText className="h-3.5 w-3.5" aria-hidden />
        PDF report
      </button>
      {open
        ? createPortal(
          <Modal title="PDF report of these payments" onClose={() => setOpen(false)}>
            <div className="space-y-4">
              <p className="text-xs text-gray-400">
                The payments the filters show now (dates, times, agent, method and search), oldest first, with a total.
                Set the filters first, then pick what each line shows.
              </p>
              <fieldset>
                <legend className="mb-2 text-xs font-medium text-gray-400">Columns</legend>
                <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 sm:grid-cols-3">
                  {(Object.keys(REPORT_COLUMNS) as ReportColumn[]).map((c) => (
                    <label key={c} className="flex items-center gap-2 text-sm text-gray-200">
                      <input type="checkbox" checked={cols.includes(c)} onChange={() => toggle(c)} />
                      {REPORT_COLUMNS[c]}
                    </label>
                  ))}
                </div>
                <p className="mt-2 text-[11px] text-gray-500">More than five columns prints sideways (landscape).</p>
              </fieldset>
              <div>
                <label htmlFor="report-title" className="mb-1 block text-xs font-medium text-gray-400">
                  Title (optional)
                </label>
                <input
                  id="report-title"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Payments: and the date range"
                  maxLength={80}
                  className={settingsInput}
                />
              </div>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setOpen(false)} className="rounded-lg bg-gray-800 px-4 py-2 text-sm font-semibold text-gray-300 hover:bg-gray-700">
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={go}
                  disabled={ordered.length === 0}
                  className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-60"
                >
                  Open report
                </button>
              </div>
            </div>
          </Modal>,
          document.body
        )
        : null}
    </>
  )
}
