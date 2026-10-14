-- Known local fixtures are not production identities. Never delete them here.
BEGIN READ ONLY;
SET LOCAL statement_timeout = '15s';
SET LOCAL row_security = off;
DO $$ BEGIN
  IF to_regclass('public.companies') IS NOT NULL THEN
    IF to_regclass('public.schema_migrations') IS NULL THEN
      RAISE EXCEPTION 'untracked legacy schema refused in production';
    END IF;
    IF EXISTS (SELECT 1 FROM public.companies WHERE id IN (
      '10000000-0000-0000-0000-000000000001',
      '10000000-0000-0000-0000-000000000002',
      'de000001-0000-4000-8000-000000000001'
    )) THEN
      RAISE EXCEPTION 'known demo company refused in production; use a clean production database';
    END IF;
  END IF;
  IF to_regclass('public.users') IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM public.users WHERE id IN (
      '30000000-0000-0000-0000-000000000001',
      '30000000-0000-0000-0000-000000000002',
      '30000000-0000-0000-0000-000000000099'
    )) THEN
      RAISE EXCEPTION 'known demo account refused in production; use a clean production database';
    END IF;
  END IF;
END $$;
COMMIT;
