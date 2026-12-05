-- ISPMan: a short handover carries forward.
--
-- When a cashier hands over less than the system shows (Michelle Bennett, 5 Dec
-- 2026: J$149,250 of J$191,800), the payments are still checked off, but the
-- J$42,550 short must not vanish. The next handover for that cashier expects
-- it on top of the new collections. carried_in records what a handover took
-- over from the one before it, so every handover's discrepancy reads against
-- what was really owed: discrepancy = amount_received - (system_total + carried_in).

ALTER TABLE public.checkoff_records
  ADD COLUMN IF NOT EXISTS carried_in DECIMAL(10,2) NOT NULL DEFAULT 0;
