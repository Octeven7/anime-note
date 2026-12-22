CREATE TABLE desktop_grants (
 digest TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 session_id TEXT REFERENCES auth_sessions(id) ON DELETE CASCADE,
 expires INTEGER NOT NULL
);
INSERT INTO schema_migrations VALUES(34,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
