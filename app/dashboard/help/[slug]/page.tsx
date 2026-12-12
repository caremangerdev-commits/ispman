import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { BackLink } from '@/components/ui/BackLink'
import { helpArticle } from '@/lib/help/articles'
import { can } from '@/lib/permissions'
import { getSession } from '@/lib/session'

export const dynamic = 'force-dynamic'

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const a = helpArticle((await params).slug)
  return { title: (a ? a.title : 'Help') + ' · ISPMan' }
}

export default async function HelpArticlePage({ params }: { params: Promise<{ slug: string }> }) {
  const { profile } = await getSession()
  const a = helpArticle((await params).slug)
  if (!a || !can(profile.role, a.permission)) notFound()
  return (
    <article className="max-w-3xl">
      <BackLink href="/dashboard/help">Back to Help</BackLink>
      <h1 className="mt-3 text-xl font-semibold text-white">{a.title}</h1>
      <div className="mt-4">{a.body}</div>
    </article>
  )
}
