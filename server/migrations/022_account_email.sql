CREATE TABLE account_emails (
  user_id TEXT PRIMARY KEY REFERENCES account_credentials(user_id) ON DELETE CASCADE,
  email TEXT NOT NULL UNIQUE,
  verified_at INTEGER NOT NULL
);

CREATE TABLE auth_email_challenges (
  token_hash TEXT PRIMARY KEY,
  purpose TEXT NOT NULL CHECK(purpose IN ('register','bind','reset')),
  email TEXT NOT NULL,
  user_id TEXT REFERENCES account_credentials(user_id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  CHECK((purpose='register') = (user_id IS NULL))
);
CREATE INDEX auth_email_challenges_expiry ON auth_email_challenges(expires_at);
CREATE INDEX auth_email_challenges_user ON auth_email_challenges(user_id);
CREATE INDEX auth_email_challenges_email ON auth_email_challenges(email);

CREATE TABLE auth_email_deliveries (
  email_hash TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK(purpose IN ('register','bind','reset')),
  sent_at INTEGER NOT NULL
);
CREATE INDEX auth_email_delivery_time ON auth_email_deliveries(sent_at);
CREATE INDEX auth_email_delivery_recipient ON auth_email_deliveries(email_hash,sent_at);

CREATE TRIGGER auth_email_invalidate_password_change AFTER UPDATE OF password_salt ON account_credentials
WHEN OLD.password_salt<>NEW.password_salt BEGIN
  DELETE FROM auth_email_challenges WHERE user_id=NEW.user_id;
END;
INSERT INTO schema_migrations VALUES(22,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
