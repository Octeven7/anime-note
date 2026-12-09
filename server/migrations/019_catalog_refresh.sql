CREATE TABLE catalog_refresh (
  subject_id TEXT PRIMARY KEY REFERENCES subjects(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL DEFAULT 0,
  succeeded_at INTEGER,
  unavailable INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE detail_failures (
  bangumi_id INTEGER PRIMARY KEY, retry_at INTEGER NOT NULL, reason TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE detail_cooldown (
  id INTEGER PRIMARY KEY CHECK(id=1), until_at INTEGER NOT NULL, reason TEXT NOT NULL
);
CREATE TABLE detail_recovery (
  id INTEGER PRIMARY KEY CHECK(id=1), level INTEGER NOT NULL, successes INTEGER NOT NULL DEFAULT 0
);

INSERT INTO schema_migrations VALUES (19, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
