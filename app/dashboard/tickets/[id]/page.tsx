import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowLeft } from 'lucide-react'

import { TicketDetail } from '@/components/tickets/TicketDetail'
import { TicketReply } from '@/components/tickets/TicketReply'
import { listAgents } from '@/lib/data/checkoff'
import { getTicket, listTicketMessages } from '@/lib/data/tickets'
import { listPaymentCategories } from '@/lib/data/payment-categories'
import { can } from '@/lib/permissions'
import { getSchemaCapabilities } from '@/lib/schema'
import { requirePermission } from '@/lib/session'
import { ticketRights } from '@/lib/ticket-rules'
import { DEFAULT_TIME_ZONE, formatInstant } from '@/lib/format'

export const metadata: Metadata = { title: 'Ticket · ISPMan' }

export default async function TicketDetailPage({
  params,
}: PageProps<'/dashboard/tickets/[id]'>) {
  const { id } = await params
  const ticketId = Number(id)
  if (!Number.isInteger(ticketId)) notFound()

  const { company, profile } = await requirePermission('view_support_tickets')

  const caps = await getSchemaCapabilities()
  const [ticket, agents, messages] = await Promise.all([
    getTicket(company.id, ticketId),
    listAgents(company.id),
    // Staff read the whole thread, internal notes included.
    caps.portalTier2 ? listTicketMessages(company.id, ticketId, 'staff') : Promise.resolve([]),
  ])

  if (!ticket) notFound()
  // The work done on a visit can be charged as the job is closed: offered for
  // a ticket on a customer, to anyone who may add a charge (technicians too).
  const chargeTypes =
    ticket.customer_id !== null && caps.charges && can(profile.role, 'add_charge')
      ? await listPaymentCategories(company.id)
      : null
  const mayReply = ticketRights(profile.role, profile.id, ticket).reply

  const fmt = (v: string) =>
    formatInstant(v, DEFAULT_TIME_ZONE, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }, 'en-GB')

  return (
    <div className="space-y-4">
      <Link
        href="/dashboard/tickets"
        className="inline-flex items-center gap-1 text-xs font-medium text-gray-500 transition hover:text-gray-300"
      >
        <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
        Back to tickets
      </Link>

      <TicketDetail ticket={ticket} agents={agents} role={profile.role} userId={profile.id} chargeTypes={chargeTypes} />

      {caps.portalTier2 ? (
        <section className="space-y-3 rounded-lg border border-gray-800 bg-gray-900/40 p-4">
          <h2 className="text-xs font-medium uppercase tracking-wide text-gray-500">Conversation</h2>
          {messages.length === 0 ? (
            <p className="text-sm text-gray-500">No messages yet.</p>
          ) : (
            <ol className="space-y-2">
              {messages.map((m) => (
                <li
                  key={m.id}
                  className={
                    'rounded-md border p-3 ' +
                    (m.internal ? 'border-amber-900/50 bg-amber-950/20' : 'border-gray-800')
                  }
                >
                  <div className="flex items-center justify-between gap-2 text-xs text-gray-500">
                    <span className="flex items-center gap-2">
                      {m.author === 'staff' ? m.authorName || 'Staff' : 'Customer'}
                      {/* Never shown to the customer: the portal's read leaves
                          these out (lib/data/tickets.ts#listTicketMessages). */}
                      {m.internal ? (
                        <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-400">
                          Internal note
                        </span>
                      ) : null}
                    </span>
                    <span>{fmt(m.createdAt)}</span>
                  </div>
                  {m.body ? <p className="mt-1 whitespace-pre-line text-sm text-gray-200">{m.body}</p> : null}
                  {m.photoPath ? (
                    <a
                      href={'/api/tickets/photo?path=' + encodeURIComponent(m.photoPath)}
                      target="_blank"
                      className="mt-1 inline-block text-xs text-indigo-400 underline"
                    >
                      View photo
                    </a>
                  ) : null}
                </li>
              ))}
            </ol>
          )}
          {mayReply ? <TicketReply ticketId={ticketId} notesAvailable={caps.ticketNotes} /> : null}
        </section>
      ) : null}
    </div>
  )
}
