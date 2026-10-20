ALTER TABLE companies ADD COLUMN auth_epoch bigint NOT NULL DEFAULT 0 CHECK (auth_epoch >= 0);
ALTER TABLE support_sessions ADD COLUMN company_auth_epoch bigint NOT NULL DEFAULT 0 CHECK (company_auth_epoch >= 0);
UPDATE companies SET auth_epoch=1 WHERE status<>'active' OR deleted_at IS NOT NULL;

CREATE FUNCTION revoke_company_sessions_on_restriction() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF (NEW.status IS DISTINCT FROM OLD.status AND NEW.status<>'active')
       OR (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL) THEN
        NEW.auth_epoch := OLD.auth_epoch + 1;
    ELSE
        NEW.auth_epoch := GREATEST(OLD.auth_epoch, NEW.auth_epoch);
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER companies_revoke_sessions BEFORE UPDATE ON companies
FOR EACH ROW EXECUTE FUNCTION revoke_company_sessions_on_restriction();
