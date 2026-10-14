CREATE TABLE support_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  category varchar(32) NOT NULL CHECK(category IN ('operation','access','billing','integration','other')),
  subject varchar(160) NOT NULL,
  message text NOT NULL,
  request_id varchar(120),
  release varchar(120) NOT NULL DEFAULT 'development',
  status varchar(24) NOT NULL DEFAULT 'open' CHECK(status IN ('open','in_progress','resolved')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX support_requests_company_created_idx
  ON support_requests(company_id, created_at DESC);
CREATE INDEX support_requests_status_created_idx
  ON support_requests(status, created_at DESC);

ALTER TABLE support_requests ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON support_requests
  USING(company_id=nullif(current_setting('app.company_id',true),'')::uuid)
  WITH CHECK(company_id=nullif(current_setting('app.company_id',true),'')::uuid);
