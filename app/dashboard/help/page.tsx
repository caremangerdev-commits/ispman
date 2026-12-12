import type { Metadata } from 'next'
import Link from 'next/link'

import { HELP_ARTICLES } from '@/lib/help/articles'
import { can } from '@/lib/permissions'
import { getSession } from '@/lib/session'

export const metadata: Metadata = { title: 'Help · ISPMan' }
export const dynamic = 'force-dynamic'

/** The Help section: step-by-step guides, each shown to the roles that use its pages. */
export default async function HelpPage() {
  const { profile } = await getSession()
  const articles = HELP_ARTICLES.filter((a) => can(profile.role, a.permission))
  return (
    <div className="max-w-3xl space-y-4">
      <h1 className="text-xl font-semibold text-white">Help</h1>
      {articles.length ? (
        <ul className="divide-y divide-gray-800 rounded-xl border border-gray-800 bg-gray-900">
          {articles.map((a) => (
            <li key={a.slug}>
              <Link href={'/dashboard/help/' + a.slug} className="block px-4 py-3 transition hover:bg-gray-800/60">
                <span className="block text-sm font-semibold text-white">{a.title}</span>
                <span className="mt-0.5 block text-xs text-gray-400">{a.summary}</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-gray-400">No guides for your role yet.</p>
      )}
    </div>
  )
}
