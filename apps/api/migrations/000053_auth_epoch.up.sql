ALTER TABLE users ADD COLUMN auth_epoch bigint NOT NULL DEFAULT 0 CHECK (auth_epoch >= 0);
