DROP TRIGGER subject_title_keys_insert;
DROP TRIGGER subject_title_keys_delete;
DROP TABLE subject_title_search;
DROP TABLE subject_title_keys;

CREATE TABLE subject_title_keys (
  subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  origin INTEGER NOT NULL CHECK (origin IN (0, 1, 2)),
  tokens TEXT NOT NULL,
  PRIMARY KEY (subject_id, key, origin)
);

CREATE INDEX subject_title_custom ON subject_title_keys(subject_id, key) WHERE origin=2;

CREATE VIRTUAL TABLE subject_title_search USING fts5(
  tokens, content='subject_title_keys', tokenize='unicode61', detail=none, columnsize=0
);

CREATE TRIGGER subject_title_keys_insert AFTER INSERT ON subject_title_keys BEGIN
  INSERT INTO subject_title_search (rowid, tokens) VALUES (new.rowid, new.tokens);
END;

CREATE TRIGGER subject_title_keys_delete AFTER DELETE ON subject_title_keys BEGIN
  INSERT INTO subject_title_search (subject_title_search, rowid, tokens)
    VALUES ('delete', old.rowid, old.tokens);
END;

INSERT INTO schema_migrations VALUES (20, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
