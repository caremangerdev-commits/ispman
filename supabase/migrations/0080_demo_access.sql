-- DEMO ACCESS (owner, 16 Dec 2026).
--
-- Northwind Broadband is the demo company: made-up customers, made-up money.
-- A prospect is let in with a link the platform operator makes for them. The
-- link signs them straight in as a manager of the demo company, with no
-- password, until it runs out or is ended.
--
-- companies.is_demo marks a company whose outgoing messages are never sent
-- (lib/messaging/enqueue.ts), so a prospect who presses "Send" on a reminder
-- reaches nobody.
--
-- demo_access is one row per link. The sign-in account behind it uses a made-up
-- address on demo.ispman.online, so it can never collide with a real staff
-- login, and its users row is named "Demo Guest" so one prospect never sees
-- another's name anywhere in the demo company. The prospect's real name and
-- contact details live only here, which only the server can read.

ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS is_demo boolean NOT NULL DEFAULT false;

UPDATE public.companies SET is_demo = true WHERE slug = 'demo';

CREATE TABLE IF NOT EXISTS public.demo_access (
  id bigserial PRIMARY KEY,
  company_id bigint NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  user_id bigint REFERENCES public.users(id) ON DELETE SET NULL,
  login_email text NOT NULL UNIQUE,
  token text NOT NULL UNIQUE,
  name text NOT NULL,
  business text,
  contact_email text,
  contact_phone text,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by bigint,
  last_opened_at timestamptz,
  opened_count integer NOT NULL DEFAULT 0
);

ALTER TABLE public.demo_access ENABLE ROW LEVEL SECURITY;
