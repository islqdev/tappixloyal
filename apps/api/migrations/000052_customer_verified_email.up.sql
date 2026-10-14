CREATE TABLE customer_verified_emails (
    company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
    email text NOT NULL CHECK (email = lower(email)),
    verified_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (company_id, customer_id),
    UNIQUE (company_id, email)
);
ALTER TABLE customer_verified_emails ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON customer_verified_emails
    USING (company_id = nullif(current_setting('app.company_id', true), '')::uuid)
    WITH CHECK (company_id = nullif(current_setting('app.company_id', true), '')::uuid);
