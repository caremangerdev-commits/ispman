-- PUTTING THE DEMO COMPANY BACK EVERY NIGHT (owner, 16 Dec 2026).
--
-- Prospects let in with a demo link (0080) are managers of the demo company
-- and can change anything: take payments, edit customers, change settings.
-- So the demo company has a starting point, saved here, and every night it is
-- put back to it.
--
-- KEPT CURRENT. Every date in the starting point is moved forward by the days
-- since it was saved, so payments stay recent, accounts stay paid up and the
-- usage charts always end today.
--
-- WHAT IS PUT BACK: every table with a company_id, except the ones below,
-- which are people, sign-ins and secrets, and are left exactly as they are:
--   users, demo_access          the staff and the prospects' links
--   router_tunnels, router_setup_tokens, radio_logins, radio_extra_logins,
--   payment_gateways, sms_devices, customer_otp
-- and the company's own row, apart from is_demo and demo_reset_at.
--
-- (The restore itself is replaced by 0083, which keeps every check on.)
--
-- ONLY EVER A DEMO COMPANY. Both functions refuse any company whose is_demo
-- is not true, whoever calls them, and only the server's own key may call
-- them. Restoring turns off triggers and foreign-key checks for that one
-- transaction (session_replication_role), so rows go back exactly as saved,
-- with no payment trigger running twice.

ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS demo_reset_at timestamptz;

CREATE TABLE IF NOT EXISTS public.demo_snapshot (
  company_id bigint NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  table_name text NOT NULL,
  rows jsonb NOT NULL,
  taken_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, table_name)
);
ALTER TABLE public.demo_snapshot ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.demo_tables() RETURNS SETOF text
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT c.table_name::text
  FROM information_schema.columns c
  JOIN information_schema.tables t
    ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
  WHERE c.table_schema = 'public'
    AND c.column_name = 'company_id'
    AND c.table_name NOT IN (
      'users', 'demo_access', 'demo_snapshot', 'router_tunnels', 'router_setup_tokens',
      'radio_logins', 'radio_extra_logins', 'payment_gateways', 'sms_devices', 'customer_otp'
    )
  ORDER BY 1
$$;

CREATE OR REPLACE FUNCTION public.demo_snapshot_take(p_company bigint) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  t text;
  j jsonb;
  n integer := 0;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM companies WHERE id = p_company AND is_demo) THEN
    RAISE EXCEPTION 'Company % is not a demo company', p_company;
  END IF;
  DELETE FROM demo_snapshot WHERE company_id = p_company;
  FOR t IN SELECT * FROM demo_tables() LOOP
    EXECUTE format('SELECT coalesce(jsonb_agg(to_jsonb(x)), ''[]''::jsonb) FROM public.%I x WHERE company_id = $1', t)
      INTO j USING p_company;
    INSERT INTO demo_snapshot (company_id, table_name, rows) VALUES (p_company, t, j);
    n := n + jsonb_array_length(j);
  END LOOP;
  SELECT to_jsonb(c) INTO j FROM companies c WHERE id = p_company;
  INSERT INTO demo_snapshot (company_id, table_name, rows) VALUES (p_company, 'companies', jsonb_build_array(j));
  UPDATE companies SET demo_reset_at = now() WHERE id = p_company;
  RETURN n;
END $$;

CREATE OR REPLACE FUNCTION public.demo_reset(p_company bigint) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  s record;
  n integer := 0;
  saved timestamptz;
  days integer;
  sets text;
  cols text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM companies WHERE id = p_company AND is_demo) THEN
    RAISE EXCEPTION 'Company % is not a demo company', p_company;
  END IF;
  SELECT min(taken_at) INTO saved FROM demo_snapshot WHERE company_id = p_company;
  IF saved IS NULL THEN
    RAISE EXCEPTION 'No starting point saved for company %', p_company;
  END IF;
  days := (now() AT TIME ZONE 'America/Jamaica')::date - (saved AT TIME ZONE 'America/Jamaica')::date;

  PERFORM set_config('session_replication_role', 'replica', true);

  FOR s IN SELECT table_name, rows FROM demo_snapshot WHERE company_id = p_company AND table_name <> 'companies' LOOP
    -- A table dropped since the starting point was saved is skipped.
    CONTINUE WHEN to_regclass('public.' || quote_ident(s.table_name)) IS NULL;
    EXECUTE format('DELETE FROM public.%I WHERE company_id = $1', s.table_name) USING p_company;
    EXECUTE format(
      'INSERT INTO public.%I OVERRIDING SYSTEM VALUE SELECT * FROM jsonb_populate_recordset(NULL::public.%I, $1)',
      s.table_name, s.table_name
    ) USING s.rows;
    n := n + jsonb_array_length(s.rows);
    IF days <> 0 THEN
      SELECT string_agg(
               CASE WHEN data_type = 'date'
                    THEN format('%1$I = %1$I + %2$s', column_name, days)
                    ELSE format('%1$I = %1$I + interval %2$L', column_name, days || ' days') END,
               ', ')
        INTO sets
        FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = s.table_name
         AND data_type IN ('date', 'timestamp with time zone', 'timestamp without time zone');
      IF sets IS NOT NULL THEN
        EXECUTE format('UPDATE public.%I SET %s WHERE company_id = $1', s.table_name, sets) USING p_company;
      END IF;
    END IF;
  END LOOP;

  -- The company's own details, as saved.
  SELECT string_agg(format('%1$I = r.%1$I', column_name), ', ')
    INTO cols
    FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'companies'
     AND column_name NOT IN ('id', 'is_demo', 'demo_reset_at');
  EXECUTE format(
    'UPDATE public.companies c SET %s FROM jsonb_populate_record(NULL::public.companies, $1) r WHERE c.id = $2',
    cols
  ) USING (SELECT rows -> 0 FROM demo_snapshot WHERE company_id = p_company AND table_name = 'companies'), p_company;

  UPDATE companies SET demo_reset_at = now() WHERE id = p_company;
  RETURN n;
END $$;

REVOKE ALL ON FUNCTION public.demo_snapshot_take(bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.demo_reset(bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.demo_tables() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.demo_snapshot_take(bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.demo_reset(bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.demo_tables() TO service_role;
