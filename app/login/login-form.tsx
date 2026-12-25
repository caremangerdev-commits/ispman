'use client'

import { useRouter } from 'next/navigation'
import { useState, type FormEvent } from 'react'

import { signInStaff } from '@/app/actions/sign-in'

export function LoginForm({ redirectTo }: { redirectTo: string | null }) {
  const router = useRouter()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setLoading(true)
    setError(null)

    // Signed in on the server, which refuses a run of wrong passwords
    // (app/actions/sign-in.ts) and writes the session cookies.
    const result = await signInStaff(email, password).catch(() => ({
      ok: false as const,
      error: 'Could not reach ISPMan. Check your connection and try again.',
    }))

    if (!result.ok) {
      setError(result.error)
      setLoading(false)
      return
    }

    // Always through the root page, never straight to the target. This form
    // has the auth session and nothing else — no role — and where a sign-in
    // lands depends on the role: a cashier goes to record payment whatever
    // page they were on. The root page has the profile and decides; see
    // lib/home.ts#landingPathFor.
    router.replace(redirectTo ? '/?redirectTo=' + encodeURIComponent(redirectTo) : '/')
    // Re-render Server Components so they observe the new session cookie.
    router.refresh()
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-5">
      <div className="space-y-2">
        <label
          htmlFor="email"
          className="block text-sm font-medium text-slate-300"
        >
          Email
        </label>
        <input
          id="email"
          name="email"
          type="email"
          required
          autoComplete="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          placeholder="you@yourisp.com"
          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-4 py-2.5 text-slate-100 placeholder:text-slate-600 outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/40"
        />
      </div>

      <div className="space-y-2">
        <label
          htmlFor="password"
          className="block text-sm font-medium text-slate-300"
        >
          Password
        </label>
        <input
          id="password"
          name="password"
          type="password"
          required
          autoComplete="current-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          placeholder="••••••••"
          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-4 py-2.5 text-slate-100 placeholder:text-slate-600 outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/40"
        />
      </div>

      {error ? (
        <p
          role="alert"
          className="rounded-lg border border-red-900/60 bg-red-950/50 px-3 py-2 text-sm text-red-300"
        >
          {error}
        </p>
      ) : null}

      <button
        type="submit"
        disabled={loading}
        className="w-full rounded-lg bg-blue-600 px-4 py-2.5 font-semibold text-white transition hover:bg-blue-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400 disabled:cursor-not-allowed disabled:opacity-60"
      >
        {loading ? 'Signing in…' : 'Sign in'}
      </button>
    </form>
  )
}
