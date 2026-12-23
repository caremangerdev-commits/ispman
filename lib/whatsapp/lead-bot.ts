import { createDemoGuest, demoCompany, demoLink } from '@/lib/demo'
import { createAdminClient } from '@/lib/supabase/admin'
import { sendButtons, sendList, sendText, type Button, type ListRow } from './cloud'

/**
 * ISPMAN'S WHATSAPP LEAD QUESTIONS (owner + ChatGPT, 23 Dec 2026).
 *
 * An internet provider messages ISPMan's number. We ask one question at a
 * time, with tap-to-answer choices where there are fixed answers, then send a
 * live demo link and email the answers to the platform inbox. "start over"
 * at any time begins again. After the questions, messages are passed to the
 * inbox so a person answers.
 */

type Lead = {
  wa_id: string
  profile_name: string | null
  step: string
  business: string | null
  customers: string | null
  network: string | null
  olt: string | null
  mikrotik: string | null
  need: string | null
  demo_link: string | null
  completed_at: string | null
  updated_at: string
}

export type Incoming = { from: string; name: string | null; text: string; choiceId: string | null }

const DEMO_HOURS = 2
const INBOX = process.env.DEMO_REQUEST_TO || 'info@ispman.online'

const CUSTOMERS: ListRow[] = [
  { id: 'c_150', title: 'Under 150' },
  { id: 'c_500', title: '151 – 500' },
  { id: 'c_1500', title: '501 – 1,500' },
  { id: 'c_more', title: 'More than 1,500' },
  { id: 'c_none', title: 'Not started yet' },
]
const NETWORK: Button[] = [
  { id: 'n_wireless', title: 'Wireless' },
  { id: 'n_fibre', title: 'Fibre' },
  { id: 'n_both', title: 'Both' },
]
const OLT: ListRow[] = [
  { id: 'o_zte', title: 'ZTE' },
  { id: 'o_huawei', title: 'Huawei' },
  { id: 'o_vsol', title: 'V-SOL' },
  { id: 'o_hsgq', title: 'HSGQ' },
  { id: 'o_other', title: 'Another brand' },
  { id: 'o_unsure', title: 'Not sure' },
]
const MIKROTIK: Button[] = [
  { id: 'm_yes', title: 'Yes' },
  { id: 'm_some', title: 'Some of them' },
  { id: 'm_no', title: 'No' },
]
const NEED: ListRow[] = [
  { id: 'd_paid', title: 'Getting paid on time', description: 'Bills, reminders, payments, cut-offs' },
  { id: 'd_online', title: 'Keeping customers online', description: 'Know when something goes down, and why' },
  { id: 'd_fibre', title: 'Managing my fibre / OLT', description: 'Add, find and fix ONUs' },
  { id: 'd_switch', title: 'Moving from my system', description: 'Bring customers over from what I use now' },
  { id: 'd_start', title: 'Starting a new ISP', description: 'Set up billing and logins from day one' },
  { id: 'd_other', title: 'Something else' },
]

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

/** A tap gives the option's id; typing its name or its number works too. */
function pick(options: { id: string; title: string }[], m: Incoming): { id: string; title: string } | null {
  if (m.choiceId) return options.find((o) => o.id === m.choiceId) ?? null
  const t = norm(m.text)
  if (!t) return null
  const n = Number(t)
  if (Number.isInteger(n) && n >= 1 && n <= options.length) return options[n - 1]
  return options.find((o) => norm(o.title) === t) ?? options.find((o) => norm(o.title).startsWith(t) || t.startsWith(norm(o.title))) ?? null
}

async function save(wa: string, patch: Partial<Lead>) {
  await createAdminClient()
    .from('whatsapp_leads')
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq('wa_id', wa)
}

/* --- the questions ------------------------------------------------------- */

const askBusiness = (to: string, name: string | null) =>
  sendText(
    to,
    'Hi' + (name ? ' ' + name.split(' ')[0] : '') + ', thanks for messaging ISPMan.\n\n' +
      'ISPMan helps internet providers bill their customers, get paid on time and keep everyone online.\n\n' +
      'A few quick questions so we can help you properly (type *start over* at any time).\n\n' +
      '*What is the name of your internet business?*',
  )
const askCustomers = (to: string) => sendList(to, 'About how many customers do you have?', 'Choose', CUSTOMERS)
const askNetwork = (to: string) => sendButtons(to, 'Is your network wireless, fibre or both?', NETWORK)
const askOlt = (to: string) => sendList(to, 'Which OLT brand do you use for fibre?', 'Choose', OLT)
const askMikrotik = (to: string) => sendButtons(to, 'Do you use MikroTik routers?', MIKROTIK)
const askNeed = (to: string) => sendList(to, 'What would help you most right now?', 'Choose', NEED)

const ASK: Record<string, (to: string, lead: Lead) => Promise<unknown>> = {
  business: (to, l) => askBusiness(to, l.profile_name),
  customers: (to) => askCustomers(to),
  network: (to) => askNetwork(to),
  olt: (to) => askOlt(to),
  mikrotik: (to) => askMikrotik(to),
  need: (to) => askNeed(to),
}

/* --- the inbox ----------------------------------------------------------- */

async function email(subject: string, rows: [string, string][]) {
  const key = process.env.RESEND_API_KEY
  const domain = process.env.EMAIL_FROM_DOMAIN
  if (!key || !domain) return
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string)
  try {
    await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: 'ISPMan WhatsApp <notifications@' + domain + '>',
        to: [INBOX],
        subject,
        text: rows.map(([k, v]) => k + ': ' + v).join('\n'),
        html:
          '<table cellpadding="6" style="font-family:Arial,sans-serif;font-size:14px">' +
          rows.map(([k, v]) => '<tr><td style="color:#6B7A93">' + esc(k) + '</td><td><b>' + esc(v) + '</b></td></tr>').join('') +
          '</table>',
      }),
      signal: AbortSignal.timeout(10_000),
    })
  } catch (err) {
    console.error('[whatsapp] could not email the inbox:', err instanceof Error ? err.message : err)
  }
}

async function finish(to: string, lead: Lead) {
  let link = lead.demo_link
  if (!link) {
    const demo = await demoCompany()
    if (demo) {
      const made = await createDemoGuest({
        companyId: demo.id,
        name: lead.profile_name || lead.business || 'WhatsApp lead',
        business: lead.business,
        phone: '+' + to,
        expiresAt: new Date(Date.now() + DEMO_HOURS * 3_600_000).toISOString(),
        source: 'whatsapp',
      })
      if (made.ok) link = demoLink(made.token)
      else console.error('[whatsapp] demo link failed:', made.error)
    }
  }
  await save(to, { step: 'done', completed_at: new Date().toISOString(), demo_link: link })

  await sendText(
    to,
    'Thank you! That is everything we need.\n\n' +
      (link
        ? 'Here is a live demo you can try now. It is a sample internet provider with made-up customers, open for the next ' + DEMO_HOURS + ' hours:\n' + link + '\n\n'
        : '') +
      'Someone from ISPMan will message you here shortly. You can also book a call at https://ispman.online',
  )

  await email('WhatsApp lead: ' + (lead.business || '+' + to), [
    ['WhatsApp', '+' + to],
    ['Name on WhatsApp', lead.profile_name || '—'],
    ['Business', lead.business || '—'],
    ['Customers', lead.customers || '—'],
    ['Network', lead.network || '—'],
    ['OLT', lead.olt || '—'],
    ['MikroTik', lead.mikrotik || '—'],
    ['Needs help with', lead.need || '—'],
    ['Demo link sent', link ? 'Yes (' + DEMO_HOURS + ' hours)' : 'No'],
  ])
}

/* --- one incoming message ------------------------------------------------ */

export async function handleIncoming(m: Incoming): Promise<void> {
  const admin = createAdminClient()
  const to = m.from
  const { data } = await admin.from('whatsapp_leads').select('*').eq('wa_id', to).maybeSingle()
  let lead = data as Lead | null

  if (!lead) {
    const { data: made } = await admin
      .from('whatsapp_leads')
      .insert({ wa_id: to, profile_name: m.name, step: 'business' })
      .select('*')
      .single()
    await askBusiness(to, m.name)
    if (!made) console.error('[whatsapp] could not save a new lead', to)
    return
  }
  if (m.name && m.name !== lead.profile_name) await save(to, { profile_name: m.name })

  // Promised on ispman.online/privacy and /data-deletion.
  const said = norm(m.text)
  if (said === 'stop' || said === 'unsubscribe') {
    await save(to, { step: 'stopped' })
    await sendText(to, 'Done. We will not send you any more messages. Send START if you change your mind.')
    await email('WhatsApp STOP from +' + to, [['WhatsApp', '+' + to], ['Business', lead.business || '—']])
    return
  }
  if (said === 'delete my data') {
    await save(to, { step: 'stopped' })
    await sendText(to, 'Got it. We will delete what we hold about this number within 30 days and tell you here when it is done.')
    await email('Delete my data: +' + to, [['WhatsApp', '+' + to], ['Business', lead.business || '—'], ['Do', 'Delete this lead and its messages within 30 days, then confirm on WhatsApp']])
    return
  }
  if (lead.step === 'stopped') {
    if (said !== 'start') return
    await save(to, { step: lead.completed_at ? 'done' : 'business' })
    if (!lead.completed_at) await askBusiness(to, m.name ?? lead.profile_name)
    else await sendText(to, 'Welcome back. Send your question and someone from ISPMan will reply here.')
    return
  }

  if (/^(start over|restart|reset|menu)$/.test(said)) {
    await save(to, { step: 'business', business: null, customers: null, network: null, olt: null, mikrotik: null, need: null, completed_at: null })
    await askBusiness(to, m.name ?? lead.profile_name)
    return
  }

  const again = (ask: () => Promise<unknown>) => sendText(to, 'Please choose one of the options below.').then(ask)

  switch (lead.step) {
    case 'business': {
      const business = m.text.replace(/\s+/g, ' ').trim().slice(0, 120)
      if (business.length < 2) return void (await sendText(to, 'What is the name of your internet business?'))
      await save(to, { business, step: 'customers' })
      await askCustomers(to)
      return
    }
    case 'customers': {
      const c = pick(CUSTOMERS, m)
      if (!c) return void (await again(() => askCustomers(to)))
      await save(to, { customers: c.title, step: 'network' })
      await askNetwork(to)
      return
    }
    case 'network': {
      const n = pick(NETWORK, m)
      if (!n) return void (await again(() => askNetwork(to)))
      // A wireless-only network has no OLT to ask about.
      const next = n.id === 'n_wireless' ? 'mikrotik' : 'olt'
      await save(to, { network: n.title, step: next, ...(next === 'mikrotik' ? { olt: 'No fibre' } : {}) })
      await (next === 'olt' ? askOlt(to) : askMikrotik(to))
      return
    }
    case 'olt': {
      const o = pick(OLT, m)
      const olt = o ? o.title : m.text.trim().slice(0, 60)
      if (!olt) return void (await again(() => askOlt(to)))
      await save(to, { olt, step: 'mikrotik' })
      await askMikrotik(to)
      return
    }
    case 'mikrotik': {
      const k = pick(MIKROTIK, m)
      if (!k) return void (await again(() => askMikrotik(to)))
      await save(to, { mikrotik: k.title, step: 'need' })
      await askNeed(to)
      return
    }
    case 'need': {
      const d = pick(NEED, m)
      const need = d ? d.title : m.text.trim().slice(0, 300)
      if (!need) return void (await again(() => askNeed(to)))
      await save(to, { need })
      const { data: fresh } = await admin.from('whatsapp_leads').select('*').eq('wa_id', to).single()
      await finish(to, fresh as Lead)
      return
    }
    case 'done': {
      // A person takes it from here. Say it landed, at most once every 6 hours.
      const since = new Date(Date.now() - 6 * 3_600_000).toISOString()
      const { count } = await admin.from('whatsapp_messages').select('id', { count: 'exact', head: true }).eq('wa_id', to).eq('kind', 'ack').gte('created_at', since)
      if (!count) await sendText(to, 'Thanks, we have your message. Someone from ISPMan will reply here shortly.', 'ack')
      await email('WhatsApp message from ' + (lead.business || '+' + to), [
        ['WhatsApp', '+' + to],
        ['Business', lead.business || '—'],
        ['Message', m.text || '(not text)'],
      ])
      return
    }
    default: {
      const ask = ASK[lead.step] ?? ASK.business
      await ask(to, lead)
    }
  }
}
