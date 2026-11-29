-- Invite-only accounts. The existing local-user profile remains a local-only row and
-- intentionally receives no credential, so it cannot be used to sign in or claim data.
ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'member' CHECK(role IN ('member','admin'));

CREATE TABLE account_credentials (
 user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
 username TEXT NOT NULL UNIQUE CHECK(length(username) BETWEEN 3 AND 32),
 password_hash TEXT NOT NULL CHECK(length(password_hash)=64),
 password_salt TEXT NOT NULL CHECK(length(password_salt)>=32),
 kdf_version INTEGER NOT NULL,
 kdf_n INTEGER NOT NULL CHECK(kdf_n>1),
 kdf_r INTEGER NOT NULL CHECK(kdf_r>0),
 kdf_p INTEGER NOT NULL CHECK(kdf_p>0),
 created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX account_credentials_username ON account_credentials(username);

CREATE TABLE invite_codes (
 id TEXT PRIMARY KEY,
 code_hash TEXT NOT NULL UNIQUE CHECK(length(code_hash)=64),
 created_at TEXT NOT NULL,
 expires_at TEXT NOT NULL,
 used_at TEXT,
 used_by TEXT REFERENCES users(id) ON DELETE SET NULL,
 revoked_at TEXT,
 CHECK(used_at IS NULL OR used_by IS NOT NULL)
);
CREATE INDEX invite_codes_open ON invite_codes(expires_at, used_at, revoked_at);

CREATE TABLE auth_sessions (
 id TEXT PRIMARY KEY,
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 token_hash TEXT NOT NULL UNIQUE CHECK(length(token_hash)=64),
 created_at TEXT NOT NULL,
 expires_at TEXT NOT NULL,
 revoked_at TEXT
);
CREATE INDEX auth_sessions_user ON auth_sessions(user_id, revoked_at, expires_at);
CREATE INDEX auth_sessions_expiry ON auth_sessions(expires_at);

INSERT INTO schema_migrations VALUES(13,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
