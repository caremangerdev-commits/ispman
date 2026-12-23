-- 0100: ONE PIECE OF EQUIPMENT, ONE PLACE ON THE MAP (owner's map review, 23 Dec 2026).
--
-- A router connected to ISPMan is also seen by the other routers, and
-- discovery added it a second time as ordinary equipment ("Wcnet Ccr1036"
-- in ISPMan and "ccr1036" found next door). same_as_router marks the
-- second record as that router; the lists and the map show it once, and
-- its connections belong to the router.
--
-- router_tunnels.board / identity: what the router reports about itself
-- (model and name), read during discovery, for its picture on the map.
-- Additive. Apply with ispman-migrate.

alter table public.network_devices add column if not exists same_as_router bigint references public.router_tunnels(id) on delete set null;
alter table public.router_tunnels add column if not exists board text;
alter table public.router_tunnels add column if not exists identity text;
