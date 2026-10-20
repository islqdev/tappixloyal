DROP TRIGGER companies_revoke_sessions ON companies;
DROP FUNCTION revoke_company_sessions_on_restriction();
ALTER TABLE support_sessions DROP COLUMN company_auth_epoch;
ALTER TABLE companies DROP COLUMN auth_epoch;
