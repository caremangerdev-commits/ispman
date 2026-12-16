import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'Demo · ISPMan' }

const TEXT: Record<string, { title: string; body: string }> = {
  invalid: {
    title: 'This demo link does not work',
    body: 'Check that the whole link was copied. If it still does not open, ask us for a new one.',
  },
  busy: {
    title: 'The demo could not open just now',
    body: 'Wait a minute, then open your link again.',
  },
  ended: {
    title: 'Your demo has ended',
    body: 'Thank you for trying ISPMan. To keep going or to set up your own company, get in touch and we will extend it.',
  },
}

export default async function DemoEndedPage({ searchParams }: PageProps<'/demo/ended'>) {
  const why = (await searchParams).why
  const t = TEXT[typeof why === 'string' && why in TEXT ? why : 'ended']
  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-950 px-4 py-12">
      <div className="w-full max-w-md text-center">
        <h1 className="text-3xl font-bold tracking-tight text-white">
          ISP<span className="text-blue-500">Man</span>
        </h1>
        <div className="mt-8 rounded-2xl border border-slate-800 bg-slate-900 p-6 text-left">
          <h2 className="text-lg font-semibold text-white">{t.title}</h2>
          <p className="mt-2 text-sm text-slate-400">{t.body}</p>
          <p className="mt-4 text-sm text-slate-300">
            Email <a className="font-semibold text-blue-400 hover:text-blue-300" href="mailto:info@ispman.online">info@ispman.online</a>{' '}
            or visit <a className="font-semibold text-blue-400 hover:text-blue-300" href="https://ispman.online">ispman.online</a>.
          </p>
        </div>
      </div>
    </main>
  )
}
