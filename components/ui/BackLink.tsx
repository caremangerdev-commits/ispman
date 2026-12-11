'use client'

import { ArrowLeft } from 'lucide-react'
import Link from 'next/link'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { useEffect, type ReactNode } from 'react'

/**
 * "Back to …" links that go back to the page you were actually on — page 3 of
 * the customer list with its filters — instead of always to the first page.
 *
 * HOW IT KNOWS. NavTracker (mounted once in the dashboard layout) counts the
 * pages seen in this tab in sessionStorage. If there is a page before this one
 * inside ISPMan, the link steps back in the browser's history, exactly like the
 * browser's own Back button. If this page was opened fresh (a bookmark, a link
 * in a message, a new tab), there is nothing to step back to, so it goes to
 * `href` as before.
 */

const KEY = 'ispman-nav-depth'

function depth(): number {
  try {
    return Number(sessionStorage.getItem(KEY) ?? '0') || 0
  } catch {
    return 0
  }
}

/** Counts in-app pages for this tab. Mount once, in the dashboard layout. */
export function NavTracker() {
  const pathname = usePathname()
  const params = useSearchParams()
  const where = pathname + '?' + params.toString()
  useEffect(() => {
    try {
      sessionStorage.setItem(KEY, String(depth() + 1))
    } catch {
      // Private mode: the links simply fall back to their own address.
    }
  }, [where])
  return null
}

export function BackLink({ href, children, className }: { href: string; children: ReactNode; className?: string }) {
  const router = useRouter()
  return (
    <Link
      href={href}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return
        if (depth() > 1 && window.history.length > 1) {
          e.preventDefault()
          router.back()
        }
      }}
      className={
        className ??
        'inline-flex items-center gap-1 text-xs font-medium text-gray-500 transition hover:text-gray-300'
      }
    >
      <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
      {children}
    </Link>
  )
}
