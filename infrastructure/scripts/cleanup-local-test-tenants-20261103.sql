-- One-off local cleanup after a verified backup.
-- Run on a restored backup first:
--   psql -v ON_ERROR_STOP=1 -v approved_local_cleanup=1 -f this-file.sql
--
-- This file intentionally preserves only the two demo companies that exist in
-- the 2026-11-03 local database. "Тёплый двор" was not present before cleanup.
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
SET LOCAL statement_timeout = '120s';

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename LOOP
    EXECUTE format('LOCK TABLE public.%I IN SHARE ROW EXCLUSIVE MODE', r.tablename);
  END LOOP;
END $$;

CREATE TEMP TABLE cleanup_keep(id uuid PRIMARY KEY, name text, slug text) ON COMMIT DROP;
INSERT INTO cleanup_keep(id,name,slug) VALUES
  ('10000000-0000-0000-0000-000000000001','Dentline','dentline'),
  ('10000000-0000-0000-0000-000000000002','DocMed','docmed');

DO $$
BEGIN
  IF (SELECT count(*) FROM companies c JOIN cleanup_keep k USING(id)
      WHERE c.name=k.name AND c.slug=k.slug) <> 2 THEN
    RAISE EXCEPTION 'Preserved company inventory changed; no changes made';
  END IF;
END $$;

CREATE TEMP TABLE cleanup_targets ON COMMIT DROP AS
SELECT id FROM companies WHERE id NOT IN (SELECT id FROM cleanup_keep);

DO $$
BEGIN
  IF (SELECT count(*) FROM cleanup_targets) <> 180 THEN
    RAISE EXCEPTION 'Expected exactly 180 test companies; no changes made';
  END IF;
  IF EXISTS (
    SELECT 1 FROM users
    WHERE role='super_admin' AND company_id IN (SELECT id FROM cleanup_targets)
  ) THEN
    RAISE EXCEPTION 'Cannot delete a company containing a platform administrator';
  END IF;
END $$;

-- Fingerprint every row that must survive. Sensitive values never leave the
-- transaction: only hashes are compared and they are not printed.
CREATE TEMP TABLE cleanup_preserved(
  table_name text,
  predicate text,
  fingerprint text
) ON COMMIT DROP;

DO $$
DECLARE r record; predicate text; fingerprint text;
BEGIN
  FOR r IN SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename LOOP
    predicate := 'true';
    IF r.tablename='companies' THEN
      predicate := 'id IN (SELECT id FROM cleanup_keep)';
    ELSIF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema='public' AND table_name=r.tablename AND column_name='company_id'
    ) THEN
      predicate := 'company_id IS NULL OR company_id IN (SELECT id FROM cleanup_keep)';
    END IF;
    EXECUTE format(
      'SELECT md5(coalesce(string_agg(row_data, chr(10) ORDER BY row_data), '''')) '
      'FROM (SELECT to_jsonb(t)::text row_data FROM public.%I t WHERE %s) s',
      r.tablename,
      predicate
    ) INTO fingerprint;
    INSERT INTO cleanup_preserved VALUES(r.tablename,predicate,fingerprint);
  END LOOP;
END $$;

CREATE TEMP TABLE cleanup_deleted(
  table_name text PRIMARY KEY,
  rows_deleted bigint
) ON COMMIT DROP;

DO $$
DECLARE r record; affected bigint; progress bigint; pass integer;
BEGIN
  -- Respect all foreign keys. A blocked table is retried after its children.
  FOR pass IN 1..100 LOOP
    progress := 0;
    FOR r IN
      SELECT table_name FROM information_schema.columns
      WHERE table_schema='public' AND column_name='company_id'
      ORDER BY table_name
    LOOP
      BEGIN
        EXECUTE format(
          'DELETE FROM public.%I WHERE company_id IN (SELECT id FROM cleanup_targets)',
          r.table_name
        );
        GET DIAGNOSTICS affected = ROW_COUNT;
        progress := progress + affected;
        IF affected > 0 THEN
          INSERT INTO cleanup_deleted VALUES(r.table_name,affected)
          ON CONFLICT(table_name) DO UPDATE
          SET rows_deleted=cleanup_deleted.rows_deleted+excluded.rows_deleted;
        END IF;
      EXCEPTION WHEN foreign_key_violation THEN
        NULL;
      END;
    END LOOP;
    EXIT WHEN progress=0;
  END LOOP;

  DELETE FROM companies WHERE id IN (SELECT id FROM cleanup_targets);
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 180 THEN
    RAISE EXCEPTION 'Unexpected company deletion count: %', affected;
  END IF;
  INSERT INTO cleanup_deleted VALUES('companies',affected);
END $$;

DO $$
DECLARE r record; actual text;
BEGIN
  FOR r IN SELECT * FROM cleanup_preserved LOOP
    EXECUTE format(
      'SELECT md5(coalesce(string_agg(row_data, chr(10) ORDER BY row_data), '''')) '
      'FROM (SELECT to_jsonb(t)::text row_data FROM public.%I t WHERE %s) s',
      r.table_name,
      r.predicate
    ) INTO actual;
    IF actual IS DISTINCT FROM r.fingerprint THEN
      RAISE EXCEPTION 'Retained rows changed in %, rolling back everything', r.table_name;
    END IF;
  END LOOP;
END $$;

SELECT * FROM cleanup_deleted ORDER BY table_name;
SELECT count(*) AS preserved_tables_verified FROM cleanup_preserved;
COMMIT;
