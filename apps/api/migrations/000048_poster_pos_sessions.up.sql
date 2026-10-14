CREATE TABLE poster_pos_installations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  connection_id uuid NOT NULL REFERENCES integration_connections(id) ON DELETE CASCADE,
  poster_account_id varchar(200) NOT NULL,
  poster_application_id varchar(80) NOT NULL,
  bootstrap_secret_hash char(64) NOT NULL,
  secret_prefix varchar(12) NOT NULL,
  status varchar(24) NOT NULL DEFAULT 'active' CHECK(status IN ('active','revoked','disconnected')),
  scopes varchar(80)[] NOT NULL DEFAULT ARRAY['poster:customer:resolve','poster:customer:link','poster:order:prepare','poster:transaction:ingest','poster:loyalty:read'],
  installed_by uuid REFERENCES users(id) ON DELETE SET NULL,
  installed_at timestamptz NOT NULL DEFAULT now(),
  last_session_at timestamptz,
  revoked_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(connection_id),
  UNIQUE(poster_application_id,poster_account_id)
);

CREATE TABLE poster_pos_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  installation_id uuid NOT NULL REFERENCES poster_pos_installations(id) ON DELETE CASCADE,
  poster_account_id varchar(200) NOT NULL,
  terminal_id varchar(200) NOT NULL,
  spot_id varchar(200) NOT NULL,
  scopes varchar(80)[] NOT NULL,
  issued_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  last_seen_at timestamptz,
  revoked_at timestamptz,
  revoke_reason varchar(240)
);
CREATE INDEX poster_pos_sessions_active_idx ON poster_pos_sessions(installation_id,terminal_id,expires_at) WHERE revoked_at IS NULL;

ALTER TABLE poster_pos_installations ENABLE ROW LEVEL SECURITY;
ALTER TABLE poster_pos_sessions ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON poster_pos_installations
  USING(company_id=nullif(current_setting('app.company_id',true),'')::uuid)
  WITH CHECK(company_id=nullif(current_setting('app.company_id',true),'')::uuid);
CREATE POLICY tenant_isolation ON poster_pos_sessions
  USING(company_id=nullif(current_setting('app.company_id',true),'')::uuid)
  WITH CHECK(company_id=nullif(current_setting('app.company_id',true),'')::uuid);
