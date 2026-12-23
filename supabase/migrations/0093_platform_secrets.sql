-- PLATFORM SECRETS (owner, 23 Dec 2026).
--
-- Keys for ISPMan's own outside services that the operator pastes in on a
-- Platform page rather than on the server: first, the WhatsApp app secret and
-- access token (app/superadmin/whatsapp). Stored encrypted with
-- ROUTER_SECRET_KEY (lib/crypto.ts). Service role only: no RLS policies.

CREATE TABLE IF NOT EXISTS public.platform_secrets (
  key         text PRIMARY KEY,
  value_enc   text NOT NULL,
  hint        text,                 -- last 4 characters, so the page can show which one is saved
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  bigint
);
ALTER TABLE public.platform_secrets ENABLE ROW LEVEL SECURITY;
