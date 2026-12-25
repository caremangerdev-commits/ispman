'use client'

import { Check, Copy, ExternalLink } from 'lucide-react'
import { useCallback, useMemo, useState } from 'react'

import { EquipmentPanel } from '@/components/network/EquipmentPanel'

/**
 * AN IP ADDRESS YOU CAN CLICK (owner, 25 Dec 2026: "make all IPs on the
 * customer page clickable"; behaviour agreed with ChatGPT).
 *
 * Known equipment (an access point, the customer's radio, an ONU), matched by
 * its record in ISPMan and never by the address alone: the click opens that
 * equipment's details, with a copy button beside it.
 *
 * Anything else (the customer's own address): the click copies it, and a
 * small open button opens the device's own web page in a new tab, for staff
 * who can reach it.
 */
export function IpLink({
  ip,
  equipment,
  className,
}: {
  ip: string
  equipment?: { type: 'device' | 'router' | 'olt'; id: number } | null
  className?: string
}) {
  const [copied, setCopied] = useState(false)
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  const eqType = equipment?.type
  const eqId = equipment?.id
  const target = useMemo(() => (eqType && eqId ? { type: eqType, id: eqId } : null), [eqType, eqId])
  const valid = /^(\d{1,3}\.){3}\d{1,3}$/.test(ip.trim())

  const copy = () => {
    void navigator.clipboard?.writeText(ip).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    })
  }

  const copyBtn = (
    <button
      type="button"
      onClick={(e) => { e.stopPropagation(); copy() }}
      title={copied ? 'Copied' : 'Copy address'}
      aria-label={copied ? 'Copied' : 'Copy ' + ip}
      className="rounded p-0.5 text-gray-500 hover:text-gray-200"
    >
      {copied ? <Check className="h-3 w-3 text-green-400" aria-hidden /> : <Copy className="h-3 w-3" aria-hidden />}
    </button>
  )

  if (target && target.id > 0) {
    return (
      <span className={'inline-flex items-center gap-1 font-mono ' + (className ?? '')}>
        <button
          type="button"
          onClick={() => setOpen(true)}
          title="Open this equipment"
          className="text-blue-400 underline-offset-2 hover:text-blue-300 hover:underline"
        >
          {ip}
        </button>
        {copyBtn}
        {open ? <EquipmentPanel target={target} onClose={close} /> : null}
      </span>
    )
  }

  return (
    <span className={'inline-flex items-center gap-1 font-mono ' + (className ?? '')}>
      <button
        type="button"
        onClick={copy}
        title={copied ? 'Copied' : 'Click to copy'}
        className="text-blue-400 underline-offset-2 hover:text-blue-300 hover:underline"
      >
        {copied ? 'Copied' : ip}
      </button>
      {valid ? (
        <a
          href={'http://' + ip.trim()}
          target="_blank"
          rel="noopener noreferrer"
          title="Open its web page"
          aria-label={'Open ' + ip + ' in a new tab'}
          className="rounded p-0.5 text-gray-500 hover:text-gray-200"
        >
          <ExternalLink className="h-3 w-3" aria-hidden />
        </a>
      ) : null}
    </span>
  )
}
