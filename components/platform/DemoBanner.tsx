/**
 * Shown to a prospect signed in through a demo link (lib/demo.ts), on every
 * dashboard page. Says what they are looking at and when it ends.
 */
export function DemoBanner({ name, expiresAt }: { name: string; expiresAt: string }) {
  const first = name.split(/\s+/)[0] || name
  // A website demo lasts hours and its visitor can be anywhere, so a short one
  // says how long is left rather than a clock time in the wrong time zone.
  const left = new Date(expiresAt).getTime() - Date.now()
  const mins = Math.max(1, Math.round(left / 60_000))
  const ends =
    left < 86_400_000
      ? 'Your access ends in about ' +
        (mins >= 60 ? Math.floor(mins / 60) + (Math.floor(mins / 60) === 1 ? ' hour' : ' hours') + (mins % 60 ? ' ' + (mins % 60) + ' min' : '') : mins + ' min') +
        '.'
      : 'Your access runs until ' +
        new Date(expiresAt).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'America/Jamaica' }) +
        '.'

  return (
    <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-blue-900/60 bg-blue-950/40 px-4 py-3">
      <p className="text-sm text-blue-100">
        <span className="font-semibold">Welcome, {first}.</span>{' '}
        This is a sample internet provider with made-up customers. Try anything: nothing here is sent to anyone.{' '}
        {ends}
      </p>
      <a
        href="mailto:info@ispman.online?subject=ISPMan%20demo"
        className="shrink-0 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-blue-500"
      >
        Ask a question
      </a>
    </div>
  )
}
