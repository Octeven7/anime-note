CREATE TABLE companion_batches (
  note_id TEXT PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE,
  images TEXT NOT NULL
);
INSERT INTO schema_migrations VALUES(17,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
