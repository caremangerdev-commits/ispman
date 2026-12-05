import { decodeChanges } from '@/lib/customer-changes'
import { logField, readLogDetail } from '@/lib/log-detail'

/** Shared display formatting. Keep every user-facing number/date going through here. */

/** How many changed fields a single activity-feed line names before it counts
 *  the rest. Three fits the panel; the customer's Change History card shows all. */
const EDIT_SUMMARY_MAX = 3

const LOCALE = 'en-US'

/**
 * THE FALLBACK SYMBOL, not the symbol.
 *
 * Every money formatter below takes the company's own symbol and uses this
 * only when none is given. It stays J$ because every tenant on the platform
 * when this was written billed in Jamaican dollars, so a call site not yet
 * carrying a symbol keeps printing exactly what it printed before.
 *
 * The symbol a company actually uses is resolved in ONE place —
 * lib/data/bill-settings.ts#getBillSettings, as `currency_symbol` falling back
 * to the code (JMD -> J$) — which is what its bills and its customer portal
 * have always used. lib/data/currency.ts hands the same value to the staff
 * screens, so a company cannot have its bills in US$ and its dashboard in J$.
 *
 * Jamaican dollars are conventionally written "J$". Intl offers no such form
 * for JMD — narrowSymbol collapses to a bare "$" (ambiguous against USD) and
 * symbol/code both give "JMD 51,000" — so the prefix is applied by hand.
 */
const SYMBOL = 'J$'

/**
 * The fallback symbol without a number attached — a placeholder in an input, a
 * column heading. A screen that knows its company should use that company's
 * symbol here too (components/money/Currency.tsx#useMoney gives it).
 */
export const CURRENCY_SYMBOL = SYMBOL

const CURRENCY_SYMBOLS: Record<string, string> = {
  JMD: 'J$',
  USD: 'US$',
  TTD: 'TT$',
  BBD: 'Bds$',
  GYD: 'G$',
  XCD: 'EC$',
}

/** Short prefix for a currency code, e.g. JMD -> "J$". Falls back to the code. */
export function currencySymbol(code: string): string {
  return CURRENCY_SYMBOLS[code] ?? code
}

/**
 * "J$2,500" — whole units, since ISP billing has no cents in practice.
 *
 * `symbol` is the company's own (lib/data/currency.ts on the server,
 * useMoney() in a client component). Omitted, it falls back to J$ and the
 * output is what it has always been.
 */
export function formatCurrency(
  value: number | string | null | undefined,
  symbol: string = SYMBOL
): string {
  const n = Number(value ?? 0)
  const safe = Number.isFinite(n) ? n : 0
  const digits = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 0 }).format(
    Math.abs(safe)
  )
  return (safe < 0 ? '-' : '') + symbol + digits
}

/**
 * Money to the cent, never rounded: "J$4,966.67", "-J$2,000.00".
 *
 * For a balance someone is reading or setting by hand, where formatCurrency's
 * whole dollars would hide what is actually stored (J$0.67 printed as J$1).
 */
export function formatCurrencyExact(
  value: number | string | null | undefined,
  symbol: string = SYMBOL
): string {
  const n = Number(value ?? 0)
  const safe = Number.isFinite(n) ? n : 0
  const digits = new Intl.NumberFormat(LOCALE, {
    minimumFractionDigits: 2, maximumFractionDigits: 2,
  }).format(Math.abs(safe))
  return (safe < 0 ? '-' : '') + symbol + digits
}

/**
 * Money in a COMPANY'S OWN symbol, for what a customer reads: the portal and
 * the bill. formatCurrency above is the staff screens' fixed J$; this takes the
 * symbol from lib/data/bill-settings.ts#getBillSettings, so a US$ or TT$
 * company is never shown J$ by the documents it hands its customers.
 *
 * `cents`: "J$3,043.48" for a bill's lines and totals, where the tax split
 * needs them; whole units otherwise, as the portal shows.
 */
export function formatMoney(
  value: number | string | null | undefined,
  symbol: string,
  opts: { cents?: boolean } = {}
): string {
  const n = Number(value ?? 0)
  const safe = Number.isFinite(n) ? n : 0
  const digits = new Intl.NumberFormat(LOCALE, opts.cents
    ? { minimumFractionDigits: 2, maximumFractionDigits: 2 }
    : { maximumFractionDigits: 0 }
  ).format(Math.abs(safe))
  return (safe < 0 ? '-' : '') + symbol + digits
}

/** Compact form for chart axes: "J$120k". */
export function formatCompactCurrency(value: number, symbol: string = SYMBOL): string {
  if (Math.abs(value) >= 1000) return symbol + Math.round(value / 1000) + 'k'
  return symbol + Math.round(value)
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** "just now", "12m ago", "3h ago", "2d ago", then an absolute date. */
export function timeAgo(input: string | Date | null | undefined, timeZone?: string): string {
  if (!input) return '—'
  const then = new Date(input).getTime()
  if (!Number.isFinite(then)) return '—'

  const diff = Date.now() - then
  if (diff < MINUTE) return 'just now'
  if (diff < HOUR) return Math.floor(diff / MINUTE) + 'm ago'
  if (diff < DAY) return Math.floor(diff / HOUR) + 'h ago'
  if (diff < 7 * DAY) return Math.floor(diff / DAY) + 'd ago'
  return formatInstant(input, timeZone, { month: 'short', day: 'numeric' })
}

/**
 * "Today" / "Yesterday" / "12 Mar" — for payment rows.
 *
 * `timeZone` is the company's. Without it the day boundary is the PROCESS's
 * midnight, which on the UTC server is 7:00 PM in Jamaica — so an evening
 * payment was labelled with tomorrow's day. Server components must pass it.
 */
export function formatRelativeDate(
  input: string | Date | null | undefined,
  timeZone: string = DEFAULT_TIME_ZONE
): string {
  if (!input) return '—'
  const d = new Date(input)
  if (!Number.isFinite(d.getTime())) return '—'

  const dayOf = (x: Date) => {
    if (timeZone) {
      const p = dateOnlyParts(instantToDateOnly(x, timeZone))
      if (p) return Date.UTC(p.year, p.month - 1, p.day)
    }
    return Date.UTC(x.getFullYear(), x.getMonth(), x.getDate())
  }
  const days = Math.round((dayOf(new Date()) - dayOf(d)) / DAY)

  if (days === 0) return 'Today'
  if (days === 1) return 'Yesterday'
  if (days < 7) return days + ' days ago'
  return d.toLocaleDateString(LOCALE, {
    day: 'numeric', month: 'short', ...(timeZone ? { timeZone } : {}),
  })
}

/** Used only when a company has no zone saved. */
export const DEFAULT_TIME_ZONE = 'America/Jamaica'

/**
 * An INSTANT formatted on the company's clock, with whatever fields the caller
 * wants. The general form of formatDateTime, for screens with their own layout.
 *
 * THE RULE: any timestamptz shown with a time of day goes through here (or
 * formatDateTime) with the company's zone. A bare toLocaleString() on the
 * server prints UTC — five hours ahead of Jamaica.
 */
export function formatInstant(
  input: string | Date | null | undefined,
  timeZone: string | null | undefined,
  options: Intl.DateTimeFormatOptions,
  locale: string = LOCALE
): string {
  if (!input) return '—'
  const d = new Date(input)
  if (!Number.isFinite(d.getTime())) return '—'
  try {
    return d.toLocaleString(locale, { ...options, timeZone: timeZone || DEFAULT_TIME_ZONE })
  } catch {
    // Unknown zone name: fall back rather than break the page.
    return d.toLocaleString(locale, { ...options, timeZone: DEFAULT_TIME_ZONE })
  }
}

/**
 * The first and last instants of a calendar-date range in a named zone, as ISO
 * strings for a timestamptz filter. `from + 'T00:00:00'` with no offset is read
 * as UTC by the database, which cut each day at 7:00 PM Jamaica time.
 */
export function zonedDayBounds(
  from: string | null | undefined,
  to: string | null | undefined,
  timeZone: string
): { start: string | null; end: string | null } {
  const start = from ? zonedDateTime(from, '00:00', timeZone) : null
  let end: Date | null = null
  if (to) {
    const p = dateOnlyParts(to)
    if (p) {
      const next = new Date(Date.UTC(p.year, p.month - 1, p.day + 1))
      const nextYmd = next.toISOString().slice(0, 10)
      const nextStart = zonedDateTime(nextYmd, '00:00', timeZone)
      end = nextStart ? new Date(nextStart.getTime() - 1) : null
    }
  }
  return { start: start ? start.toISOString() : null, end: end ? end.toISOString() : null }
}

/**
 * An INSTANT, rendered as a date and a time in the viewer's zone.
 *
 * For timestamptz columns only — never for a DATE. `formatDateOnly` exists for
 * those, and the long comment below says why mixing the two moves the day.
 *
 * Used where the exact moment is part of a record rather than a convenience:
 * when a batch of messages went out, when one of them was delivered. `timeAgo`
 * is the right choice everywhere the reader only wants "recently".
 */
export function formatDateTime(
  input: string | Date | null | undefined,
  /** Name a zone to print the company's clock rather than the server's. */
  timeZone?: string
): string {
  if (!input) return '—'
  const d = new Date(input)
  if (!Number.isFinite(d.getTime())) return '—'
  // No zone named: the company default, never the server's UTC.
  return formatInstant(d, timeZone, {
    day: 'numeric', month: 'short', year: 'numeric',
    hour: 'numeric', minute: '2-digit',
  })
}

/**
 * The calendar date inside a date-only value, as plain numbers.
 *
 * A DATE column ("2026-09-15") is a CALENDAR DATE, not an instant. It has no
 * time and no timezone, and the two obvious ways of reading it both move it:
 *
 *   new Date('2026-09-15')            parsed as UTC midnight by spec, so every
 *                                     viewer west of UTC renders 14 Sep.
 *   new Date('2026-09-15T00:00:00')   parsed as midnight in the PROCESS zone,
 *                                     which then shifts if it is re-rendered
 *                                     in any other zone — a UTC server writing
 *                                     for a UTC-5 company lands on 14 Sep.
 *
 * So the string is never turned into an instant at all. The digits are read
 * straight out of it and the caller formats those.
 *
 * Accepts a bare "YYYY-MM-DD" or anything beginning with one, which covers a
 * DATE column and a timestamp that has already been reduced to a date.
 */
export function dateOnlyParts(
  value: string | null | undefined
): { year: number; month: number; day: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec((value ?? '').trim())
  if (!m) return null

  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return null

  return { year, month, day }
}

/**
 * "15 Sep 2026" — the app's standard date, for a DATE column.
 *
 * THE ONLY WAY A DATE-ONLY VALUE SHOULD BE RENDERED. The Date it builds is
 * local midnight from local parts and is formatted in that same local zone, so
 * there is no conversion anywhere in the path and no way for it to slip a day.
 */
export function formatDateOnly(value: string | null | undefined): string {
  const p = dateOnlyParts(value)
  if (!p) return '—'
  return new Date(p.year, p.month - 1, p.day).toLocaleDateString(LOCALE, {
    day: 'numeric', month: 'short', year: 'numeric',
  })
}

/**
 * A date-only value as a Date at LOCAL midnight, for comparing against other
 * local dates. Null when there is no usable date.
 *
 * The only safe way to get a Date out of a DATE column. Comparing
 * `new Date('2026-09-01')` — UTC midnight — against a locally-built month
 * boundary is out by the whole UTC offset, which is enough to drop a customer
 * added on the 1st into the previous month.
 */
export function dateOnlyToLocalDate(value: string | null | undefined): Date | null {
  const p = dateOnlyParts(value)
  return p ? new Date(p.year, p.month - 1, p.day) : null
}

/**
 * Whole days from today to a date-only value. Negative once it has passed.
 *
 * Both sides are local midnight, so the answer is a count of calendar days and
 * never a fraction rounded across a timezone offset.
 */
export function daysUntilDateOnly(value: string | null | undefined): number | null {
  const target = dateOnlyToLocalDate(value)
  if (!target) return null
  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  return Math.round((target.getTime() - today.getTime()) / DAY)
}

/**
 * The calendar date a WALL-CLOCK Date spells out, as "YYYY-MM-DD".
 *
 * For a Date that was built from wall-clock parts and never meant an instant —
 * radcheck's `Expiration` ("15 Sep 2026 00:00") is parsed into one of these.
 * Sending such a Date to a browser as an instant and re-reading its parts there
 * shifts it by the difference between the two zones; taking the date here, in
 * the process that parsed it, is what keeps it the date FreeRADIUS was given.
 *
 * NOT for a genuine timestamp — use instantToDateOnly, which names its zone.
 */
export function localDateOnly(value: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return value.getFullYear() + '-' + pad(value.getMonth() + 1) + '-' + pad(value.getDate())
}

/**
 * The calendar date an INSTANT falls on, in a named zone, as "YYYY-MM-DD".
 *
 * The opposite direction to the above and the only conversion that is ever
 * correct: a real timestamp genuinely does fall on different dates in different
 * places, so the zone has to be named. en-CA is asked for because it returns
 * the parts already in YYYY-MM-DD order.
 */
export function instantToDateOnly(value: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(value)
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
  return get('year') + '-' + get('month') + '-' + get('day')
}

/**
 * The instant that is NOON ON A CALENDAR DATE IN A NAMED ZONE.
 *
 * `new Date(value + 'T12:00:00')` is noon in the SERVER's zone, and on a UTC
 * server billing Jamaica that is 7:00 AM — which is what every service payment
 * showed until 25 September 2026. This asks the zone what its clock reads at a
 * first guess and moves by the difference, then once more so a zone whose
 * offset changes across the guess (a DST edge) still lands on its own noon.
 */
export function zonedNoon(dateOnly: string, timeZone: string): Date | null {
  return zonedDateTime(dateOnly, '12:00', timeZone)
}

/**
 * The instant that is `HH:MM` on a calendar date in a named zone.
 *
 * The general form of zonedNoon, for a time a person typed rather than a fixed
 * one. Null when the date or the time does not parse.
 */
export function zonedDateTime(dateOnly: string, time: string, timeZone: string): Date | null {
  const p = dateOnlyParts(dateOnly)
  if (!p) return null

  const bits = time.split(':')
  if (bits.length !== 2) return null
  const hours = Number(bits[0])
  const minutes = Number(bits[1])
  if (!Number.isInteger(hours) || !Number.isInteger(minutes)) return null
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null

  const target = Date.UTC(p.year, p.month - 1, p.day, hours, minutes, 0)
  let instant = target
  for (let i = 0; i < 2; i++) {
    instant -= wallClockAsUtc(new Date(instant), timeZone) - target
  }
  return new Date(instant)
}

/** The wall-clock time an INSTANT reads in a named zone, as "HH:MM" (24-hour). */
export function instantToTimeOnly(value: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone, hourCycle: 'h23', hour: '2-digit', minute: '2-digit',
  }).formatToParts(value)
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00'
  return get('hour') + ':' + get('minute')
}

/** What the zone's wall clock reads at `value`, re-encoded as if it were UTC. */
function wallClockAsUtc(value: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(value)
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0)
  return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'))
}

/**
 * The instant a payment is stamped with, from the date the cashier stated.
 *
 * THE ONE DEFINITION. Every path that writes payments.payment_date goes
 * through this, so the column means one thing:
 *
 *   - stated today, in the company's zone: NOW, the real moment the money was
 *     taken, so the collections list orders by it and shows the true time;
 *   - back-dated: noon on that date in the company's zone. There is no true
 *     time to record for a payment entered days later, and noon reads as the
 *     stated date in any zone the office could be in.
 *
 * Null when the date does not parse; callers validate before this.
 */
export function paymentInstant(paidOn: string, now: Date, timeZone: string): Date | null {
  if (paidOn === instantToDateOnly(now, timeZone)) return now
  return zonedNoon(paidOn, timeZone)
}

/** MAC addresses are too wide for narrow panels — show the tail only. */
export function truncateMac(mac: string | null | undefined): string {
  if (!mac) return '—'
  const parts = mac.split(':')
  if (parts.length <= 3) return mac
  return '…' + parts.slice(-3).join(':')
}

export function initials(first?: string | null, last?: string | null): string {
  return ((first?.[0] ?? '') + (last?.[0] ?? '')).toUpperCase() || '?'
}

export function fullName(
  p: { first_name?: string | null; last_name?: string | null } | null | undefined
): string {
  if (!p) return 'Unknown'
  return [p.first_name, p.last_name].filter(Boolean).join(' ') || 'Unknown'
}

/**
 * A radcheck Expiration ("05 Jan 2027 13:00") as the company's own clock reads
 * it ("Jan 5, 2027, 8:00 AM").
 *
 * radcheck holds wall-clock text on the RADIUS box's clock, which is UTC (see
 * lib/radius/format.ts#applyExpiryClock), so the stored 13:00 IS 8:00 AM in
 * Jamaica. Shown raw it looked like a 1 PM cut-off. Anything not in that
 * shape is returned untouched.
 */
export function radiusExpiryForDisplay(value: string, timeZone: string = DEFAULT_TIME_ZONE): string {
  const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
  const m = /^(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})(?:\s+(\d{1,2}):(\d{2}))?$/.exec(value.trim())
  if (!m) return value
  const month = months.indexOf(m[2].toLowerCase())
  if (month === -1) return value
  const at = new Date(Date.UTC(Number(m[3]), month, Number(m[1]), Number(m[4] ?? 0), Number(m[5] ?? 0)))
  if (!Number.isFinite(at.getTime())) return value
  return formatInstant(at, timeZone, {
    day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit',
  })
}

/**
 * Turns a structured audit-log detail into something a person can read.
 *
 * The `log.details` column deliberately stores a machine-parseable record of
 * every network write — identity, old expiry, new expiry, operator — because
 * it is the audit trail. That format is not for customers or counter staff, so
 * it is rewritten here at display time. The stored row is never altered.
 *
 * Anything that does not match the structured shape is passed through, since
 * most log entries are already written as plain sentences.
 *
 * THE PLATFORM OPERATOR MARKER is handled here for every row, structured or
 * plain, and deliberately BEFORE the network-event rewrite below. That rewrite
 * rebuilds its sentence from named fields and drops anything it did not
 * capture, so a marker left in place would be written to the database and then
 * be invisible on the tenant's own activity log — worse than not marking at
 * all, and invisible on exactly the writes an ISP most needs the truth about.
 */
export function humaniseLogDetail(
  details: string | null | undefined,
  /** The company's zone, for the expiry time in network-access lines. */
  timeZone: string = DEFAULT_TIME_ZONE
): string {
  if (!details) return ''

  // Marker stripped from the text that gets rewritten, then re-attached to
  // whatever that rewrite produces. Both this and the field matcher come from
  // lib/log-detail.ts, which is the only definition of the format — this
  // function used to hold a second copy, and the copy in the Change History
  // card was the one that was wrong.
  const { body, viaPlatform, viaSystem } = readLogDetail(details)
  const attribute = (text: string) =>
    viaPlatform ? text + ' (platform operator)'
    : viaSystem ? text + ' (' + viaSystem + ' engine)'
    : text
  const field = (name: string) => logField(body, name)

  // A payment reversal carries every field a later report needs, which makes it
  // far too long to read in the activity panel. Summarised down to the two
  // things that matter at a glance — how much left the books, and whether the
  // customer kept their service — with the rest still in the stored row.
  const reversal = /^Payment #(\d+) (edited|deleted)\b/.exec(body.trim())
  if (reversal) {
    const [, id, action] = reversal
    const removed = field('amount_removed')
    const who = field('customer')
    const expiry = field('service_expiry_at_change')

    const amount = removed ? Number(removed) : null
    const money =
      amount === null || !Number.isFinite(amount)
        ? null
        : formatCurrency(Math.abs(amount)) + (amount < 0 ? ' added to' : ' removed from')

    // Only when a real date was captured. standingExpiry also writes "none (…)"
    // and "unknown (…)" markers, and neither is something service can be said
    // to run to.
    const runsTo = expiry && !/^(none|unknown)\b/.test(expiry) ? expiry : null
    const by = field('by')

    // Each clause carries its own punctuation, so a field that is missing takes
    // its separator with it rather than leaving a dangling dash behind.
    const subject = [money, who].filter(Boolean).join(' ')

    return attribute(
      'Payment #' + id + ' ' + action +
      (subject ? ' — ' + subject : '') +
      (runsTo ? '; service still runs to ' + runsTo : '') +
      (by ? ', by ' + by : '')
    )
  }

  // A customer edit carries one entry per field that moved, which is exact but
  // reads as machine output. Summarised to the labels and their values, capped
  // at three, because the activity panel is a feed and the customer's own
  // Change History card renders the whole list properly.
  const edit = /^(.+?) updated \| changes=([^|]*)/.exec(body.trim())
  if (edit) {
    const [, subject, encoded] = edit
    const by = field('by')
    const changes = decodeChanges(encoded)

    if (changes.length === 0) return attribute(body)

    const shown = changes
      .slice(0, EDIT_SUMMARY_MAX)
      .map((c) => (c.from && c.to ? c.label + ' ' + c.from + ' → ' + c.to : c.label + ' ' + c.to))
      .join(', ')

    const more = changes.length - EDIT_SUMMARY_MAX
    return attribute(
      subject.trim() + ': ' + shown +
      (more > 0 ? ' and ' + more + ' more' : '') +
      (by ? ', by ' + by : '')
    )
  }

  const m = /^RADIUS (\w+)(?: (FAILED))? \| identity=([^|]+?) \|/.exec(body.trim())
  if (!m) return attribute(body)

  const [, action, failed, identity] = m

  const who = field('by')
  const newExpiry = field('new_expiry')
  const subject = 'Network access for ' + identity.trim()

  const verb =
    action === 'provision' ? 'provisioned'
      : action === 'reconnect' ? 'reconnected'
      : action === 'extend' ? 'extended'
      : action === 'disconnect' ? 'disconnected'
      : action

  if (failed) {
    return attribute(subject + ' could not be ' + verb + (who ? ' by ' + who : ''))
  }

  const until =
    newExpiry && action !== 'disconnect' ? ' until ' + radiusExpiryForDisplay(newExpiry, timeZone) : ''

  return attribute(subject + ' ' + verb + until + (who ? ', by ' + who : ''))
}
