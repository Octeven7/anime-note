CREATE TABLE restore_sync(
 user_id TEXT NOT NULL REFERENCES bangumi_connections(user_id) ON DELETE CASCADE,
 subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
 batch TEXT NOT NULL, target INTEGER NOT NULL, payload TEXT NOT NULL,
 result TEXT, PRIMARY KEY(user_id,subject_id)
);
CREATE INDEX restore_pending ON restore_sync(result) WHERE result IS NULL;
INSERT INTO schema_migrations VALUES(27,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
