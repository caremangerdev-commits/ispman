'use client'

import { useState, useTransition } from 'react'
import { RefreshCw } from 'lucide-react'

import { loadOnuDetail } from '@/app/actions/olts'

/**
 * Reads one ONU from its OLT now, for when the background reading is old.
 * Shows what came back beside the button; nothing is saved by it.
 */
export function OnuRefresh({
  oltId, onuRef, onReading,
}: {
  oltId: number
  onuRef: string
  onReading: (r: { online: boolean; rx: number | null; distance: string | null; onlineFor: string | null; at: number; history: { up: string; down: string | null; cause: string | null }[] }) => void
}) {
  const [pending, start] = useTransition()
  const [error, setError] = useState<string | null>(null)
  return (
    <span className="inline-flex flex-col items-end">
      <button
        type="button"
        disabled={pending}
        onClick={() =>
          start(async () => {
            setError(null)
            const res = await loadOnuDetail(oltId, onuRef)
            if (!res.ok) {
              setError(res.error)
              return
            }
            onReading({
              online: res.detail.online,
              rx: res.detail.onuRx,
              distance: res.detail.distance,
              onlineFor: res.detail.onlineFor,
              at: Date.now(),
              history: res.detail.history,
            })
          })
        }
        className="inline-flex items-center gap-1 rounded-md bg-gray-800 px-2.5 py-1 text-xs font-semibold text-gray-300 transition hover:bg-gray-700 disabled:opacity-60"
      >
        <RefreshCw className={'h-3.5 w-3.5 ' + (pending ? 'animate-spin' : '')} aria-hidden />
        {pending ? 'Reading the OLT…' : 'Refresh'}
      </button>
      {error ? <span className="mt-1 max-w-[16rem] text-right text-[11px] text-red-400">{error}</span> : null}
    </span>
  )
}
