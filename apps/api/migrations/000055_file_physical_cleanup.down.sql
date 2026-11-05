ALTER TABLE files DROP CONSTRAINT files_physical_delete_requires_logical_delete;
ALTER TABLE files DROP COLUMN physically_deleted_at;
