CREATE TABLE subject_title_keys (
  subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  is_alias INTEGER NOT NULL CHECK (is_alias IN (0, 1)),
  PRIMARY KEY (subject_id, key)
);

CREATE VIRTUAL TABLE subject_title_search USING fts5(
  key, content='subject_title_keys', tokenize='trigram'
);

CREATE TRIGGER subject_title_keys_insert AFTER INSERT ON subject_title_keys BEGIN
  INSERT INTO subject_title_search (rowid, key) VALUES (new.rowid, new.key);
END;

CREATE TRIGGER subject_title_keys_delete AFTER DELETE ON subject_title_keys BEGIN
  INSERT INTO subject_title_search (subject_title_search, rowid, key)
    VALUES ('delete', old.rowid, old.key);
END;

INSERT INTO schema_migrations VALUES (18, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
