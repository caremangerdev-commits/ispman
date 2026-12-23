-- 0096: NETWORK UPGRADE, PHASE 4 — WHERE EACH THING SITS ON THE MAP.
--
-- A person drags equipment on the Overview map; its place is kept here, per
-- company, so the next scan does not shuffle the map. "Re-arrange" clears a
-- company's rows and lets the automatic layout place everything again.
-- Additive. Apply with ispman-migrate.

create table if not exists public.network_map_positions (
  company_id  BIGINT NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  -- 'router-3', 'olt-2', 'device-88'
  node_key    TEXT NOT NULL,
  view        TEXT NOT NULL DEFAULT 'topology',
  x           DOUBLE PRECISION NOT NULL,
  y           DOUBLE PRECISION NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, view, node_key)
);
alter table public.network_map_positions enable row level security;
drop policy if exists network_map_positions_company on public.network_map_positions;
create policy network_map_positions_company on public.network_map_positions
  for all to authenticated
  using (company_id = public.current_company_id())
  with check (company_id = public.current_company_id());
