-- THE DEMO'S NETWORK STATE (owner, 22 Dec 2026). See lib/demo.ts.
-- Each demo customer's RADIUS expiry, as minutes from when the starting point
-- was saved, so the nightly reset can put it back the same distance from now.
CREATE TABLE IF NOT EXISTS public.demo_radius_offsets (
  company_id bigint NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  mac text NOT NULL,
  offset_minutes integer NOT NULL,
  PRIMARY KEY (company_id, mac)
);
ALTER TABLE public.demo_radius_offsets ENABLE ROW LEVEL SECURITY;
