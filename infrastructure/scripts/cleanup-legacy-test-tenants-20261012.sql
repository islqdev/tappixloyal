-- One-off local repair. Run on a restored backup first, never on production.
-- psql -v ON_ERROR_STOP=1 -v approved_local_cleanup=1 -f this-file.sql
\if :{?approved_local_cleanup}
\else
DO $$ BEGIN RAISE EXCEPTION 'Explicit approved_local_cleanup is required'; END $$;
\endif
\if :approved_local_cleanup
\else
DO $$ BEGIN RAISE EXCEPTION 'approved_local_cleanup must be enabled'; END $$;
\endif
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename LOOP
    EXECUTE format('LOCK TABLE public.%I IN SHARE ROW EXCLUSIVE MODE', r.tablename);
  END LOOP;
END $$;

CREATE TEMP TABLE cleanup_targets ON COMMIT DROP AS
SELECT id FROM companies WHERE created_at < '2026-10-01'::timestamptz AND (
  (name = 'Adversarial Booking' AND slug ~ '^adversarial-booking-[0-9]+$') OR
  (name = 'Ingest Characterization' AND slug ~ '^ingest-characterization-[0-9]+$') OR
  (name = 'Staff Mode QA' AND slug ~ '^staff-mode-[0-9a-f]{32}$') OR
  (id = '91000000-0000-0000-0000-000000000001' AND name = 'Stage 3 Analytics' AND slug = 'stage3-analytics')
);
DO $$ BEGIN
  IF (SELECT count(*) FROM cleanup_targets) <> 151 THEN
    RAISE EXCEPTION 'Expected exactly 151 inventoried test companies; no changes made';
  END IF;
  IF EXISTS (SELECT 1 FROM users WHERE role = 'super_admin' AND company_id IN (SELECT id FROM cleanup_targets)) THEN
    RAISE EXCEPTION 'Cannot delete administrator';
  END IF;
END $$;

-- Compare all retained rows, including globals, credentials and cross-tenant links.
-- Fingerprints never leave this transaction and no sensitive values are printed.
CREATE TEMP TABLE cleanup_preserved (table_name text, predicate text, fingerprint text) ON COMMIT DROP;
DO $$
DECLARE r record; predicate text; fingerprint text;
BEGIN
  FOR r IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename LOOP
    predicate := 'true';
    IF r.tablename = 'companies' THEN
      predicate := 'id NOT IN (SELECT id FROM cleanup_targets)';
    ELSIF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = r.tablename AND column_name = 'company_id') THEN
      predicate := 'company_id IS NULL OR company_id NOT IN (SELECT id FROM cleanup_targets)';
    END IF;
    EXECUTE format('SELECT md5(coalesce(string_agg(row_data, chr(10) ORDER BY row_data), '''')) FROM (SELECT to_jsonb(t)::text row_data FROM public.%I t WHERE %s) s', r.tablename, predicate) INTO fingerprint;
    INSERT INTO cleanup_preserved VALUES (r.tablename, predicate, fingerprint);
  END LOOP;
END $$;

CREATE TEMP TABLE cleanup_deleted (table_name text PRIMARY KEY, rows_deleted bigint) ON COMMIT DROP;
DO $$
DECLARE r record; affected bigint; progress bigint; pass integer;
BEGIN
  -- Respect existing FKs; never disable triggers, truncate or cascade a schema.
  -- Failed deletes are rolled back by the inner exception block and retried
  -- after their dependent rows have been removed.
  FOR pass IN 1..80 LOOP
    progress := 0;
    FOR r IN SELECT table_name FROM information_schema.columns
      WHERE table_schema = 'public' AND column_name = 'company_id' ORDER BY table_name LOOP
      BEGIN
        EXECUTE format('DELETE FROM public.%I WHERE company_id IN (SELECT id FROM cleanup_targets)', r.table_name);
        GET DIAGNOSTICS affected = ROW_COUNT;
        progress := progress + affected;
        IF affected > 0 THEN
          INSERT INTO cleanup_deleted VALUES (r.table_name, affected)
          ON CONFLICT (table_name) DO UPDATE SET rows_deleted = cleanup_deleted.rows_deleted + excluded.rows_deleted;
        END IF;
      EXCEPTION WHEN foreign_key_violation THEN NULL;
      END;
    END LOOP;
    EXIT WHEN progress = 0;
  END LOOP;
  DELETE FROM companies WHERE id IN (SELECT id FROM cleanup_targets);
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 151 THEN RAISE EXCEPTION 'Unexpected company deletion count'; END IF;
  INSERT INTO cleanup_deleted VALUES ('companies', affected);
END $$;

DO $$
DECLARE r record; actual text;
BEGIN
  FOR r IN SELECT * FROM cleanup_preserved LOOP
    EXECUTE format('SELECT md5(coalesce(string_agg(row_data, chr(10) ORDER BY row_data), '''')) FROM (SELECT to_jsonb(t)::text row_data FROM public.%I t WHERE %s) s', r.table_name, r.predicate) INTO actual;
    IF actual IS DISTINCT FROM r.fingerprint THEN
      RAISE EXCEPTION 'Retained rows changed in %, rolling back everything', r.table_name;
    END IF;
  END LOOP;
END $$;
SELECT * FROM cleanup_deleted ORDER BY table_name;
SELECT count(*) AS preserved_tables_verified FROM cleanup_preserved;
COMMIT;
