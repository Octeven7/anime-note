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
  if (version !== 36) {
    db.close();
    throw new Error(`Unsupported database version: ${version}`);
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

export function transaction(db, fn) {
  const nested = db.isTransaction;
  db.exec(nested ? 'SAVEPOINT nested_transaction' : 'BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec(nested ? 'RELEASE nested_transaction' : 'COMMIT');
    return result;
  } catch (error) {
    db.exec(nested ? 'ROLLBACK TO nested_transaction; RELEASE nested_transaction' : 'ROLLBACK');
    throw error;
  }
}
