CREATE TABLE telegram_link_requests (
    token_hash text PRIMARY KEY,
    company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL,
    consumed_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX telegram_link_requests_customer_idx ON telegram_link_requests(company_id, customer_id, created_at DESC);

CREATE TABLE telegram_pending_links (
    telegram_user_id bigint PRIMARY KEY,
    chat_id bigint NOT NULL,
    token_hash text NOT NULL REFERENCES telegram_link_requests(token_hash) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
);

CREATE TABLE telegram_customer_links (
    company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
    telegram_user_id bigint NOT NULL,
    chat_id bigint NOT NULL,
    consent_at timestamptz,
    consent_nonce varchar(16) NOT NULL DEFAULT left(replace(gen_random_uuid()::text, '-', ''), 16),
    linked_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (company_id, customer_id),
    UNIQUE (company_id, telegram_user_id)
);
CREATE INDEX telegram_customer_links_audience_idx ON telegram_customer_links(company_id, consent_at) WHERE consent_at IS NOT NULL;
CREATE INDEX telegram_customer_links_user_idx ON telegram_customer_links(telegram_user_id);

ALTER TABLE telegram_link_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE telegram_customer_links ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON telegram_link_requests
    USING (company_id = nullif(current_setting('app.company_id', true), '')::uuid)
    WITH CHECK (company_id = nullif(current_setting('app.company_id', true), '')::uuid);
CREATE POLICY tenant_isolation ON telegram_customer_links
    USING (company_id = nullif(current_setting('app.company_id', true), '')::uuid)
    WITH CHECK (company_id = nullif(current_setting('app.company_id', true), '')::uuid);
