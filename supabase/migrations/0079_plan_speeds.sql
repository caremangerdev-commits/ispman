-- 0079: plan speeds sent to routers, per router.
--
-- Safe before or after the deploy: the code reads these columns and treats an
-- error as "off", so without them no speed is ever sent and every router keeps
-- its own queues exactly as today.
--
-- HOW IT WORKS. When a router is switched on, each customer on it with a
-- service plan gets a Mikrotik-Rate-Limit row in the RADIUS radreply table
-- ("<up>M/<down>M"). The RouterOS DHCP server (use-radius=yes) turns that into
-- a dynamic simple queue for the customer's address when their device next
-- gets a lease. A customer without a plan gets nothing, so the router's own
-- per-address queues still apply to them: nobody is left unlimited.
--
-- WHY PER ROUTER. radreply has no idea which router asks, so the switch decides
-- WHICH CUSTOMERS get a row: those whose last session was on a switched-on
-- router. Turning a router on is therefore a decision about that router only.
--
-- plan_speeds_only: empty means every customer on the router; otherwise a
-- comma list of MAC addresses, for trying it on one device first.

ALTER TABLE router_tunnels ADD COLUMN IF NOT EXISTS plan_speeds boolean NOT NULL DEFAULT false;
ALTER TABLE router_tunnels ADD COLUMN IF NOT EXISTS plan_speeds_only text NULL;
