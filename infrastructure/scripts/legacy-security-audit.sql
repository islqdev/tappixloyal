\set ON_ERROR_STOP on
BEGIN READ ONLY;
SET LOCAL statement_timeout = '20s';
SELECT json_build_object(
  'companies', (SELECT count(*) FROM companies WHERE deleted_at IS NULL),
  'customers', (SELECT count(*) FROM customers WHERE deleted_at IS NULL),
  'foreign_employee_branches', (SELECT count(*) FROM users u JOIN branches b ON b.id=u.branch_id WHERE u.company_id IS DISTINCT FROM b.company_id),
  'wheel_attempts_within_seven_days', (SELECT count(*) FROM (
    SELECT created_at,lag(created_at) OVER (PARTITION BY company_id,customer_id ORDER BY created_at,id) AS previous
    FROM customer_wheel_spins
  ) spins WHERE created_at < previous + interval '7 days'),
  'wheel_awarded_points', (SELECT coalesce(sum(prize_value),0) FROM customer_wheel_spins),
  'active_file_bytes', (SELECT coalesce(sum(size_bytes),0) FROM files WHERE deleted_at IS NULL),
  'largest_company_file_bytes', (SELECT coalesce(max(bytes),0) FROM (SELECT sum(size_bytes) AS bytes FROM files WHERE deleted_at IS NULL GROUP BY company_id) usage),
  'queued_notifications', (SELECT count(*) FROM notifications WHERE status='queued'),
  'queued_reports', (SELECT count(*) FROM report_runs WHERE status='queued'),
  'auth_epoch_migrated', EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='users' AND column_name='auth_epoch')
);
COMMIT;
