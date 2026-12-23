-- 0097: OLT CONFIGURATION TRACK, STAGE A — THE SAFETY ENGINE
-- (docs/network-upgrade.md, agreed with ChatGPT 23 Dec 2026).
--
-- Every change ISPMan makes to an OLT's settings now goes through one path:
-- lock the OLT, plan from what the OLT says now (refused if it differs from
-- what the person approved), back up and check the backup, run, read the OLT
-- back to check the change took, decide whether undo is safe, record it all.
--
-- olt_locks: one change at a time per OLT, held in the database so a second
-- server process or a restart cannot slip a second change in. A lock older
-- than 15 minutes is treated as left behind by a crash and can be taken.
--
-- olt_changes gains the record of each step: status, risk, the backup taken,
-- what each command did, what the read-back showed, and the recovery state
-- (Undo available / Recovery required / Manual recovery required).
-- Additive. Apply with ispman-migrate.

create table if not exists public.olt_locks (
  olt_id     BIGINT PRIMARY KEY REFERENCES public.olts(id) ON DELETE CASCADE,
  company_id BIGINT NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  holder     TEXT NOT NULL,
  locked_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
alter table public.olt_locks enable row level security;

alter table public.olt_changes add column if not exists status text not null default 'done';
alter table public.olt_changes add column if not exists risk text;
alter table public.olt_changes add column if not exists backup_id bigint;
alter table public.olt_changes add column if not exists journal jsonb not null default '[]'::jsonb;
alter table public.olt_changes add column if not exists verify text;
alter table public.olt_changes add column if not exists recovery text;
alter table public.olt_changes add column if not exists error text;
alter table public.olt_changes add column if not exists finished_at timestamptz;

alter table public.olt_changes drop constraint if exists olt_changes_status_check;
alter table public.olt_changes add constraint olt_changes_status_check
  check (status in ('backing_up', 'applying', 'verifying', 'done', 'failed', 'uncertain'));
alter table public.olt_changes drop constraint if exists olt_changes_recovery_check;
alter table public.olt_changes add constraint olt_changes_recovery_check
  check (recovery is null or recovery in ('undo_available', 'recovery_required', 'manual_recovery', 'nothing_changed'));
