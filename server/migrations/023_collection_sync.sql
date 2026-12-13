ALTER TABLE bangumi_connections ADD COLUMN sync_collection INTEGER NOT NULL DEFAULT 0 CHECK(sync_collection IN (0,1));
INSERT INTO schema_migrations VALUES(23,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
