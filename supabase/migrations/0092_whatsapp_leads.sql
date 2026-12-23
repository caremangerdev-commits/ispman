-- ISPMAN'S OWN WHATSAPP (owner, 23 Dec 2026).
--
-- Internet providers who message ISPMan on WhatsApp are asked a few questions,
-- one at a time (app/api/whatsapp/webhook, lib/whatsapp/lead-bot.ts). Their
-- answers are a lead; every message in and out is kept so the conversation can
-- be read back. Platform-level tables: no company_id, no RLS policies, so only
-- the server (service role) can read or write them.

CREATE TABLE IF NOT EXISTS public.whatsapp_leads (
  wa_id         text PRIMARY KEY,            -- the sender's WhatsApp number, digits only
  profile_name  text,
  step          text NOT NULL DEFAULT 'new',
  business      text,
  customers     text,
  network       text,
  olt           text,
  mikrotik      text,
  need          text,
  demo_link     text,
  completed_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.whatsapp_messages (
  id          bigserial PRIMARY KEY,
  wa_id       text NOT NULL,
  direction   text NOT NULL CHECK (direction IN ('in', 'out')),
  wamid       text UNIQUE,                   -- WhatsApp's message id; stops a retried webhook being handled twice
  kind        text,
  body        text,
  status      text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS whatsapp_messages_by_number ON public.whatsapp_messages (wa_id, created_at);

ALTER TABLE public.whatsapp_leads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_messages ENABLE ROW LEVEL SECURITY;
