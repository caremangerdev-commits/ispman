-- 0098: OLT SAFETY ENGINE, THE FIVE FAILURE CASES (ChatGPT review, 23 Dec 2026).
--
-- change:        what was asked for, so an undo can be planned fresh from the
--                OLT as it is now and refused when the OLT no longer matches.
-- reconciled_*:  a change cut off part way (server restart, lost reply) blocks
--                every further write on that OLT until a person has looked at
--                the OLT and marked it checked.
-- onus_before / onus_after: ONUs online just before and just after, so a
--                change that took customers off is reported as a failure.
-- Additive. Apply with ispman-migrate.

alter table public.olt_changes add column if not exists change jsonb;
alter table public.olt_changes add column if not exists reconciled_at timestamptz;
alter table public.olt_changes add column if not exists reconciled_by text;
alter table public.olt_changes add column if not exists onus_before integer;
alter table public.olt_changes add column if not exists onus_after integer;
