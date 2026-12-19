-- HOTSPOT VOUCHERS (owner, 19 Dec 2026).
--
-- A hotspot company sells codes. Each code belongs to a batch, and each batch
-- is made from a voucher plan: how long a code lasts from its first sign-in,
-- an optional data allowance, a speed and a price.
--
-- These tables are the record. What lets a code on the network is its row in
-- the RADIUS database (radcheck, radreply and ispman_voucher there), written
-- when the batch is made — see lib/hotspot/radius.ts. Whether a code has been
-- used, and when it runs out, is read back from RADIUS, which is the only side
-- that sees a sign-in.

CREATE TABLE IF NOT EXISTS public.hotspot_plans (
  id bigserial PRIMARY KEY,
  company_id bigint NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  name text NOT NULL,
  price numeric(12,2) NOT NULL DEFAULT 0,
  minutes integer NOT NULL CHECK (minutes > 0),
  data_mb integer CHECK (data_mb IS NULL OR data_mb > 0),
  speed_down_mbps numeric(8,2),
  speed_up_mbps numeric(8,2),
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS hotspot_plans_company ON public.hotspot_plans (company_id);

CREATE TABLE IF NOT EXISTS public.hotspot_batches (
  id bigserial PRIMARY KEY,
  company_id bigint NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  plan_id bigint REFERENCES public.hotspot_plans(id) ON DELETE SET NULL,
  -- Copied from the plan when the batch is made, so a later change to the plan
  -- never rewrites what is printed on codes already sold.
  plan_name text NOT NULL,
  price numeric(12,2) NOT NULL DEFAULT 0,
  minutes integer NOT NULL,
  data_mb integer,
  speed_down_mbps numeric(8,2),
  speed_up_mbps numeric(8,2),
  quantity integer NOT NULL CHECK (quantity > 0),
  note text,
  created_by bigint,
  created_by_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  voided_at timestamptz
);
CREATE INDEX IF NOT EXISTS hotspot_batches_company ON public.hotspot_batches (company_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.hotspot_vouchers (
  id bigserial PRIMARY KEY,
  company_id bigint NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  batch_id bigint NOT NULL REFERENCES public.hotspot_batches(id) ON DELETE CASCADE,
  code text NOT NULL UNIQUE,
  voided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS hotspot_vouchers_batch ON public.hotspot_vouchers (batch_id);
CREATE INDEX IF NOT EXISTS hotspot_vouchers_company ON public.hotspot_vouchers (company_id);

ALTER TABLE public.hotspot_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hotspot_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hotspot_vouchers ENABLE ROW LEVEL SECURITY;
