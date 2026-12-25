'use client'

import { Check, Copy, ExternalLink } from 'lucide-react'
import { useState } from 'react'

/**
 * An address with no equipment behind it to open, or one shown inside that
 * equipment's own panel. `click="copy"` (the customer page): the address
 * copies, a small button opens its web page. `click="open"` (the equipment
 * panel, owner 25 Dec 2026: "the IP address on it is not clickable"): the
 * address opens the device's web page in a new tab, a small button copies.
 *
 * Kept apart from IpLink so EquipmentPanel can use it without importing IpLink,
 * which itself opens EquipmentPanel.
 */
export function PlainIpLink({ ip, click = 'copy', className }: { ip: string; click?: 'copy' | 'open'; className?: string }) {
  const [copied, setCopied] = useState(false)
  const clean = ip.trim()
  const valid = /^(\d{1,3}\.){3}\d{1,3}$/.test(clean)
  const href = 'http://' + clean

  const copy = () => {
    void navigator.clipboard?.writeText(clean).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    })
  }

  const linkCls = 'text-blue-400 underline-offset-2 hover:text-blue-300 hover:underline'
  const iconCls = 'rounded p-0.5 text-gray-500 hover:text-gray-200'

  if (click === 'open' && valid) {
    return (
      <span className={'inline-flex items-center gap-1 font-mono ' + (className ?? '')}>
        <a href={href} target="_blank" rel="noopener noreferrer" title="Open its web page" className={linkCls}>
          {clean}
        </a>
        <button type="button" onClick={copy} title={copied ? 'Copied' : 'Copy address'} aria-label={copied ? 'Copied' : 'Copy ' + clean} className={iconCls}>
          {copied ? <Check className="h-3 w-3 text-green-400" aria-hidden /> : <Copy className="h-3 w-3" aria-hidden />}
        </button>
      </span>
    )
  }

  return (
    <span className={'inline-flex items-center gap-1 font-mono ' + (className ?? '')}>
      <button type="button" onClick={copy} title={copied ? 'Copied' : 'Click to copy'} className={linkCls}>
        {copied ? 'Copied' : clean}
      </button>
      {valid ? (
        <a href={href} target="_blank" rel="noopener noreferrer" title="Open its web page" aria-label={'Open ' + clean + ' in a new tab'} className={iconCls}>
          <ExternalLink className="h-3 w-3" aria-hidden />
        </a>
      ) : null}
    </span>
  )
}
