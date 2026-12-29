import { DatabaseSync } from 'node:sqlite';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { backfillRatings } from './ratings.mjs';
import { compactCatalog } from './compact.mjs';
import {
  backfillTitleKeys,
  customTitleKeys,
  refreshCustomTitleKeys,
} from './catalog-title-search.mjs';

export function openDatabase(
  filename = process.env.DATABASE_PATH || resolve('data/anime-note.sqlite'),
  { allowWatchlists = false } = {},
) {
  if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true });
  const db = new DatabaseSync(filename);
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;');
  const applied = () =>
    db.prepare("SELECT 1 FROM sqlite_master WHERE name='schema_migrations'").get()
      ? db.prepare('SELECT MAX(version) v FROM schema_migrations').get().v
      : 0;
  let version = applied();
  const migrations = [
    '001_initial.sql',
    '002_search_rowids.sql',
    '003_personal_data.sql',
    '004_calendar.sql',
    '005_rating_revisions.sql',
    '006_note_titles.sql',
    '007_tag_sources.sql',
    '008_rating_distributions.sql',
    '009_compact_catalog.sql',
    '010_poster_sources.sql',
    '011_archive_details.sql',
    '012_episode_release_dates.sql',
    '013_invite_auth.sql',
    '014_community.sql',
    '015_bangumi_connection.sql',
    '016_bangumi_rating_sync.sql',
    '017_companion.sql',
  ];
  try {
    while (version < migrations.length) {
      version = transaction(db, () => {
        const current = applied();
        if (current !== version) return current;
        const next = current + 1;
        if (next === 9) compactCatalog(db);
        db.exec(
          readFileSync(new URL('./migrations/' + migrations[current], import.meta.url), 'utf8'),
        );
        if (next === 8) backfillRatings(db);
        return next;
      });
    }
  } catch (error) {
    db.close();
    throw error;
  }
  if (version >= 17 && version < 20) {
    try {
      version = transaction(db, () => {
        const current = db
          .prepare('SELECT MAX(version) AS version FROM schema_migrations')
          .get().version;
        if (current >= 20) return current;
        if (current < 18)
          db.exec(
            readFileSync(
              new URL('./migrations/018_catalog_title_search.sql', import.meta.url),
              'utf8',
            ),
          );
        if (current < 19)
          db.exec(
            readFileSync(new URL('./migrations/019_catalog_refresh.sql', import.meta.url), 'utf8'),
          );
        db.exec(
          readFileSync(
            new URL('./migrations/020_catalog_subsequence.sql', import.meta.url),
            'utf8',
          ),
        );
        backfillTitleKeys(db);
        return 20;
      });
    } catch (error) {
      db.close();
      throw error;
    }
  }
  if (version >= 20 && version <= 30) {
    try {
      version = transaction(db, () => {
        if (applied() === 20)
          db.exec(
            readFileSync(new URL('./migrations/021_watched_retries.sql', import.meta.url), 'utf8'),
          );
        if (applied() === 21)
          db.exec(
            readFileSync(new URL('./migrations/022_account_email.sql', import.meta.url), 'utf8'),
          );
        if (applied() === 22)
          db.exec(
            readFileSync(new URL('./migrations/023_collection_sync.sql', import.meta.url), 'utf8'),
          );
        if (applied() === 23)
          db.exec(
            readFileSync(new URL('./migrations/024_collection_queue.sql', import.meta.url), 'utf8'),
          );
        if (applied() === 24)
          db.exec(
            readFileSync(new URL('./migrations/025_bangumi_writes.sql', import.meta.url), 'utf8'),
          );
        if (applied() === 25)
          db.exec(
            readFileSync(new URL('./migrations/026_operations.sql', import.meta.url), 'utf8'),
          );
        if (applied() === 26)
          db.exec(
            readFileSync(new URL('./migrations/027_restore_sync.sql', import.meta.url), 'utf8'),
          );
        if (applied() === 27)
          db.exec(
            readFileSync(
              new URL('./migrations/028_operation_details.sql', import.meta.url),
              'utf8',
            ),
          );
        if (applied() === 28)
          db.exec(readFileSync(new URL('./migrations/029_messages.sql', import.meta.url), 'utf8'));
        if (applied() === 29)
          db.exec(
            readFileSync(new URL('./migrations/030_removed_releases.sql', import.meta.url), 'utf8'),
          );
        if (applied() === 30)
          db.exec(readFileSync(new URL('./migrations/031_series.sql', import.meta.url), 'utf8'));
        return applied();
      });
    } catch (error) {
      db.close();
      throw error;
    }
  }
  if (version === 31) {
    try {
      version = transaction(db, () => {
        if (applied() === 31)
          db.exec(
            readFileSync(new URL('./migrations/032_series_admin.sql', import.meta.url), 'utf8'),
          );
        return applied();
      });
    } catch (error) {
      db.close();
      throw error;
    }
  }
  if (version === 32) {
    try {
      version = transaction(db, () => {
        if (applied() === 32)
          db.exec(readFileSync(new URL('./migrations/033_handbooks.sql', import.meta.url), 'utf8'));
        return applied();
      });
    } catch (error) {
      db.close();
      throw error;
    }
  }
  if (version === 33) {
    try {
      version = transaction(db, () => {
        if (applied() === 33)
          db.exec(readFileSync(new URL('./migrations/034_desktop.sql', import.meta.url), 'utf8'));
        return applied();
      });
    } catch (error) {
      db.close();
      throw error;
    }
  }
  if (version === 34) {
    try {
      version = transaction(db, () => {
        if (applied() === 34)
          db.exec(
            readFileSync(new URL('./migrations/035_search_terms.sql', import.meta.url), 'utf8'),
          );
        return applied();
      });
    } catch (error) {
      db.close();
      throw error;
    }
  }
  if (version === 35) {
    try {
      version = transaction(db, () => {
        if (applied() === 35)
          db.exec(
            readFileSync(new URL('./migrations/036_feedback_reports.sql', import.meta.url), 'utf8'),
          );
        return applied();
      });
    } catch (error) {
      db.close();
      throw error;
    }
  }
  // Opening a v36 file must never trigger the watchlist migration. Legacy
  // programs cannot safely run their personal export jobs against a v37 file.
  if (version !== 36 && !(version === 37 && allowWatchlists)) {
    db.close();
    throw new Error(`Unsupported database version: ${version}`);
  }
  if (version === 37 && !watchlistSchemaReady(db)) {
    db.close();
    throw new Error('Incomplete watchlist schema');
  }
  if (customTitleKeys(db)) {
    try {
      transaction(db, () => {
        const keys = customTitleKeys(db);
        if (keys) refreshCustomTitleKeys(db, keys);
      });
    } catch (error) {
      db.close();
      throw error;
    }
  }
  return db;
}

export function watchlistSchemaReady(db) {
  const history = db
    .prepare('SELECT count(*) n,min(version) first,max(version) last FROM schema_migrations')
    .get();
  if (history.last !== 37 || history.first !== 1 || history.n !== 37) return false;
  // Check the released definitions, including the partial unique index.
  // A version number and three STRICT tables alone do not establish compatibility.
  const sql = readFileSync(new URL('./migrations/037_watchlists.sql', import.meta.url), 'utf8');
  const definitions = [...sql.matchAll(/^CREATE (?:UNIQUE )?(?:TABLE|INDEX) (\w+)\b[^;]*;/gm)];
  const lookup = db.prepare(
    "SELECT sql FROM main.sqlite_schema WHERE name=? AND type IN ('table','index')",
  );
  const normalize = (s) => s?.replace(/\r\n/g, '\n').trim();
  return (
    definitions.length === 13 &&
    definitions.every(
      ([statement, name]) => normalize(lookup.get(name)?.sql) === normalize(statement.slice(0, -1)),
    )
  );
}

// No application, CLI or background task calls this function on startup.
export function migrateWatchlists(db) {
  if (db.isTransaction || !db.prepare('PRAGMA foreign_keys').get().foreign_keys)
    throw new Error('Watchlist migration requires a dedicated connection with foreign keys');
  const sql = readFileSync(new URL('./migrations/037_watchlists.sql', import.meta.url), 'utf8');
  return transaction(db, () => {
    const { n, first, last } = db
      .prepare('SELECT count(*) n,min(version) first,max(version) last FROM schema_migrations')
      .get();
    if (n !== 36 || first !== 1 || last !== 36) throw new Error('Expected complete schema v36');
    db.exec(sql);
    if (
      !watchlistSchemaReady(db) ||
      db.prepare('PRAGMA foreign_key_check').get() ||
      db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok'
    )
      throw new Error('Watchlist migration verification failed');
    return 37;
  });
}

export function transaction(db, fn) {
  const nested = db.isTransaction;
  db.exec(nested ? 'SAVEPOINT nested_transaction' : 'BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec(nested ? 'RELEASE nested_transaction' : 'COMMIT');
    return result;
  } catch (error) {
    // SQLITE_FULL can already have rolled back the entire transaction.
    if (db.isTransaction)
      db.exec(nested ? 'ROLLBACK TO nested_transaction; RELEASE nested_transaction' : 'ROLLBACK');
    throw error;
  }
}
