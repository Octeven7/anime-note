ALTER TABLE bangumi_connections ADD COLUMN sync_rating INTEGER NOT NULL DEFAULT 0 CHECK(sync_rating IN (0,1));
CREATE TABLE bangumi_private_subjects (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id,subject_id)
);
INSERT INTO schema_migrations VALUES(16,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
