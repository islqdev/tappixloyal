-- Read-only verification. Compare snapshots before activation, after, and after rerun.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '30s';
DO $verify$
DECLARE
  t record;
  predicate text;
  other_count bigint; demo_count bigint;
  other_hash text; demo_hash text;
  tenant constant text := 'de000001-0000-4000-8000-000000000001';
BEGIN
  FOR t IN SELECT table_name FROM information_schema.tables
           WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name LOOP
    IF t.table_name = 'companies' THEN
      predicate := format('r.id = %L::uuid', tenant);
    ELSIF EXISTS (SELECT 1 FROM information_schema.columns c
                  WHERE c.table_schema = 'public' AND c.table_name = t.table_name AND c.column_name = 'company_id') THEN
      predicate := format('r.company_id IS NOT DISTINCT FROM %L::uuid', tenant);
    ELSE
      predicate := 'false';
    END IF;
    EXECUTE format('SELECT count(*), md5(coalesce(string_agg(to_jsonb(r)::text, %L ORDER BY to_jsonb(r)::text), %L)) FROM public.%I r WHERE NOT (%s)',
      '', '', t.table_name, predicate) INTO other_count, other_hash;
    EXECUTE format('SELECT count(*), md5(coalesce(string_agg(to_jsonb(r)::text, %L ORDER BY to_jsonb(r)::text), %L)) FROM public.%I r WHERE %s',
      '', '', t.table_name, predicate) INTO demo_count, demo_hash;
    RAISE NOTICE 'SNAPSHOT %', json_build_object('table',t.table_name,'otherCount',other_count,
      'otherHash',other_hash,'demoCount',demo_count,'demoHash',demo_hash);
  END LOOP;
END;
$verify$;
SELECT json_build_object(
  'guests', (SELECT count(*) FROM customers WHERE company_id = 'de000001-0000-4000-8000-000000000001'),
  'levelMismatches', (SELECT count(*) FROM customers WHERE company_id = 'de000001-0000-4000-8000-000000000001'
    AND level <> CASE WHEN total_visits >= 50 THEN 'vip' WHEN total_visits >= 25 THEN 'gold'
                     WHEN total_visits >= 10 THEN 'silver' ELSE 'basic' END),
  'visits', (SELECT count(*) FROM visits WHERE company_id = 'de000001-0000-4000-8000-000000000001'),
  'sales', (SELECT count(*) FROM sales_transactions WHERE company_id = 'de000001-0000-4000-8000-000000000001'),
  'payments', (SELECT count(*) FROM payments WHERE company_id = 'de000001-0000-4000-8000-000000000001'),
  'points', (SELECT coalesce(sum(total_points),0) FROM customers WHERE company_id = 'de000001-0000-4000-8000-000000000001'),
  'ledger', (SELECT coalesce(sum(amount),0) FROM bonus_ledger WHERE company_id = 'de000001-0000-4000-8000-000000000001'),
  'lots', (SELECT coalesce(sum(remaining_amount),0) FROM bonus_lots WHERE company_id = 'de000001-0000-4000-8000-000000000001'),
  'rewardDefinitions', (SELECT count(*) FROM reward_definitions WHERE company_id = 'de000001-0000-4000-8000-000000000001'),
  'rewardHistory', (SELECT count(*) FROM reward_transactions WHERE company_id = 'de000001-0000-4000-8000-000000000001'),
  'rewards', (SELECT json_object_agg(status,n) FROM (
    SELECT status,count(*) n FROM customer_rewards WHERE company_id = 'de000001-0000-4000-8000-000000000001' GROUP BY status) r),
  'ownerMustChangePassword', (SELECT must_change_password FROM users
    WHERE company_id = 'de000001-0000-4000-8000-000000000001' AND email = 'owner@teply-dvor.example.invalid'),
  'notifications', (SELECT count(*) FROM notifications WHERE company_id = 'de000001-0000-4000-8000-000000000001'),
  'outbox', (SELECT count(*) FROM outbox_events WHERE company_id = 'de000001-0000-4000-8000-000000000001'),
  'campaignRecipients', (SELECT count(*) FROM campaign_recipients WHERE company_id = 'de000001-0000-4000-8000-000000000001'),
  'integrationJobs', (SELECT count(*) FROM integration_jobs WHERE company_id = 'de000001-0000-4000-8000-000000000001')
);
COMMIT;
