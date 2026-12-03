CREATE TABLE bangumi_connections (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  bangumi_id INTEGER NOT NULL,
  username TEXT NOT NULL,
  credentials TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  sync_watched INTEGER NOT NULL DEFAULT 0 CHECK(sync_watched IN (0,1))
);

INSERT INTO schema_migrations VALUES(15,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
