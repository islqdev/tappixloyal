-- Historical tombstones remain charged until filesystem cleanup is confirmed.
ALTER TABLE files ADD COLUMN physically_deleted_at timestamptz;
ALTER TABLE files ADD CONSTRAINT files_physical_delete_requires_logical_delete
    CHECK (physically_deleted_at IS NULL OR deleted_at IS NOT NULL);
