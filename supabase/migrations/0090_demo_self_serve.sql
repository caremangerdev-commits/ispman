-- LIVE DEMO FROM THE WEBSITE (owner, 22 Dec 2026).
--
-- The "Try the live demo" button on ispman.online makes a short guest login
-- into the demo company by itself (app/api/demo-start). These two columns say
-- where a link came from, and let the route limit how many one visitor makes.

ALTER TABLE public.demo_access ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'operator';
ALTER TABLE public.demo_access ADD COLUMN IF NOT EXISTS client_ip text;

CREATE INDEX IF NOT EXISTS demo_access_web_recent ON public.demo_access (created_at) WHERE source = 'website';
