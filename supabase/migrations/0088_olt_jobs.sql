-- OLT BACKUPS AND LONG JOBS (owner, 21 Dec 2026).
--
-- olt_backups: the OLT's whole running configuration, as text, taken daily and
-- before ISPMan changes anything large. Kept so a change can be checked or put
-- back by hand, and so "what changed since" can be shown.
--
-- olt_jobs: work on an OLT that takes minutes, not seconds — setting up a
-- replaced card, putting back missing ONU settings. Runs on the server after
-- the button is pressed; the page reads its progress from here, so leaving the
-- page does not stop it.

CREATE TABLE IF NOT EXISTS public.olt_backups (
  id bigserial PRIMARY KEY,
  company_id bigint NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  olt_id bigint NOT NULL REFERENCES public.olts(id) ON DELETE CASCADE,
  taken_at timestamptz NOT NULL DEFAULT now(),
  taken_by text,
  -- 'daily', 'manual', or the job it was taken for.
  reason text NOT NULL DEFAULT 'manual',
  bytes integer NOT NULL DEFAULT 0,
  config text NOT NULL
);
CREATE INDEX IF NOT EXISTS olt_backups_olt ON public.olt_backups (olt_id, taken_at DESC);

CREATE TABLE IF NOT EXISTS public.olt_jobs (
  id bigserial PRIMARY KEY,
  company_id bigint NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  olt_id bigint NOT NULL REFERENCES public.olts(id) ON DELETE CASCADE,
  kind text NOT NULL,
  params jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- running | done | failed
  status text NOT NULL DEFAULT 'running',
  step text,
  done integer NOT NULL DEFAULT 0,
  total integer NOT NULL DEFAULT 0,
  result jsonb,
  error text,
  backup_id bigint REFERENCES public.olt_backups(id) ON DELETE SET NULL,
  started_by text,
  started_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX IF NOT EXISTS olt_jobs_olt ON public.olt_jobs (olt_id, started_at DESC);

ALTER TABLE public.olt_backups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.olt_jobs ENABLE ROW LEVEL SECURITY;
