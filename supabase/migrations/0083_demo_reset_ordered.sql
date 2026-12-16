-- THE DEMO RESET WITHOUT SWITCHING CHECKS OFF (16 Dec 2026).
--
-- 0082 put the demo company back by deleting its rows and inserting the saved
-- ones with triggers and foreign-key checks switched off for the transaction.
-- The database does not allow that from inside a function, so this does it
-- the ordinary way, with every check on:
--
--   1. Rows added since the starting point are deleted, children before
--      parents (by the foreign keys between the tables).
--   2. The saved rows are written back over what is there, by primary key,
--      parents before children. Rows that were never touched are rewritten
--      with the same values; nothing that points at them is disturbed.
--   3. Every date is moved forward by the days since the starting point.
--
-- A table with no primary key is emptied and filled again.

CREATE OR REPLACE FUNCTION public.demo_pk(t text, OUT cols text[], OUT name text)
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT array_agg(a.attname::text ORDER BY array_position(i.indkey::int2[], a.attnum)), max(con.conname::text)
  FROM pg_index i
  JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey::int2[])
  JOIN pg_constraint con ON con.conindid = i.indexrelid AND con.contype = 'p'
  WHERE i.indrelid = ('public.' || quote_ident(t))::regclass AND i.indisprimary
$$;

CREATE OR REPLACE FUNCTION public.demo_reset(p_company bigint) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  saved timestamptz;
  days integer;
  n integer := 0;
  ordered text[] := '{}';
  remaining text[];
  t text;
  progress boolean;
  r jsonb;
  pk text[];
  pkname text;
  pkx text;
  pkp text;
  upd text;
  sets text;
  cols text;
  i integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM companies WHERE id = p_company AND is_demo) THEN
    RAISE EXCEPTION 'Company % is not a demo company', p_company;
  END IF;
  SELECT min(taken_at) INTO saved FROM demo_snapshot WHERE company_id = p_company;
  IF saved IS NULL THEN
    RAISE EXCEPTION 'No starting point saved for company %', p_company;
  END IF;
  days := (now() AT TIME ZONE 'America/Jamaica')::date - (saved AT TIME ZONE 'America/Jamaica')::date;

  SELECT coalesce(array_agg(s.table_name ORDER BY s.table_name), '{}') INTO remaining
    FROM demo_snapshot s
   WHERE s.company_id = p_company AND s.table_name <> 'companies'
     AND to_regclass('public.' || quote_ident(s.table_name)) IS NOT NULL;

  -- Parents before children.
  LOOP
    EXIT WHEN cardinality(remaining) = 0;
    progress := false;
    FOREACH t IN ARRAY remaining LOOP
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint c
         WHERE c.contype = 'f'
           AND c.conrelid = ('public.' || quote_ident(t))::regclass
           AND c.confrelid <> c.conrelid
           AND (SELECT relname::text FROM pg_class WHERE oid = c.confrelid) = ANY (remaining)
      ) THEN
        ordered := ordered || t;
        remaining := array_remove(remaining, t);
        progress := true;
      END IF;
    END LOOP;
    EXIT WHEN NOT progress;
  END LOOP;
  ordered := ordered || remaining;

  -- 1. What was added since, children first.
  FOR i IN REVERSE cardinality(ordered)..1 LOOP
    t := ordered[i];
    SELECT s.rows INTO r FROM demo_snapshot s WHERE s.company_id = p_company AND s.table_name = t;
    SELECT d.cols INTO pk FROM demo_pk(t) d;
    IF pk IS NULL THEN
      EXECUTE format('DELETE FROM public.%I WHERE company_id = $1', t) USING p_company;
    ELSE
      SELECT string_agg('x.' || quote_ident(c), ', '), string_agg(quote_ident(c), ', ') INTO pkx, pkp FROM unnest(pk) c;
      EXECUTE format(
        'DELETE FROM public.%I x WHERE x.company_id = $1 AND (%s) NOT IN (SELECT %s FROM jsonb_populate_recordset(NULL::public.%I, $2))',
        t, pkx, pkp, t
      ) USING p_company, r;
    END IF;
  END LOOP;

  -- 2. The saved rows written back, parents first. 3. Dates moved up.
  FOR i IN 1..cardinality(ordered) LOOP
    t := ordered[i];
    SELECT s.rows INTO r FROM demo_snapshot s WHERE s.company_id = p_company AND s.table_name = t;
    SELECT d.cols, d.name INTO pk, pkname FROM demo_pk(t) d;
    IF pk IS NULL THEN
      EXECUTE format('INSERT INTO public.%I OVERRIDING SYSTEM VALUE SELECT * FROM jsonb_populate_recordset(NULL::public.%I, $1)', t, t)
        USING r;
    ELSE
      SELECT string_agg(quote_ident(c), ', ') INTO pkp FROM unnest(pk) c;
      SELECT string_agg(format('%1$I = EXCLUDED.%1$I', column_name), ', ') INTO upd
        FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = t AND column_name <> ALL (pk);
      EXECUTE format(
        'INSERT INTO public.%I OVERRIDING SYSTEM VALUE SELECT * FROM jsonb_populate_recordset(NULL::public.%I, $1) ORDER BY %s ON CONFLICT ON CONSTRAINT %I DO %s',
        t, t, pkp, pkname, CASE WHEN upd IS NULL THEN 'NOTHING' ELSE 'UPDATE SET ' || upd END
      ) USING r;
    END IF;
    n := n + jsonb_array_length(r);

    IF days <> 0 THEN
      SELECT string_agg(
               CASE WHEN data_type = 'date'
                    THEN format('%1$I = %1$I + %2$s', column_name, days)
                    ELSE format('%1$I = %1$I + interval %2$L', column_name, days || ' days') END,
               ', ')
        INTO sets
        FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = t
         AND data_type IN ('date', 'timestamp with time zone', 'timestamp without time zone');
      IF sets IS NOT NULL THEN
        EXECUTE format('UPDATE public.%I SET %s WHERE company_id = $1', t, sets) USING p_company;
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
  ) USING (SELECT s.rows -> 0 FROM demo_snapshot s WHERE s.company_id = p_company AND s.table_name = 'companies'), p_company;

  UPDATE companies SET demo_reset_at = now() WHERE id = p_company;
  RETURN n;
END $$;

REVOKE ALL ON FUNCTION public.demo_pk(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.demo_reset(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.demo_reset(bigint) TO service_role;
