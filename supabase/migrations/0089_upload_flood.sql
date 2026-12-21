-- Spotting a customer's router that has been taken over and is flooding.
--
-- Seen on WCN, 21 Dec 2026: two cheap fibre routers were sending 90 Mbps of
-- junk upload in bursts. Their speed limit cut it at the main router, but only
-- after it had crossed the backhaul, so everyone behind that link had
-- dropouts. The tell: upload far past the limit (the queue drops thousands of
-- packets a second) with almost nothing coming back.
--
-- The usage poller already reads every queue; these keep what it needs to
-- notice that pattern across two passes and raise the bell once a day.
alter table public.usage_state
  add column if not exists last_drop_up    BIGINT,
  add column if not exists flood_hits      INTEGER NOT NULL DEFAULT 0,
  add column if not exists flood_alerted_at TIMESTAMPTZ;
