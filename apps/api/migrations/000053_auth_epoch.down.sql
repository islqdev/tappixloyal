-- Revoke business/platform sessions before deploying a pre-epoch application.
ALTER TABLE users DROP COLUMN auth_epoch;
