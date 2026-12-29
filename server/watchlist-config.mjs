import { watchlistSchemaReady } from './database.mjs';

export function watchlistOptions(db, env) {
  const mode = env.WATCHLIST_MODE ?? 'off';
  if (mode === 'off') return { mode, exportOnly: true };
  if (mode !== 'readOnly' && mode !== 'enabled') throw Error('Invalid WATCHLIST_MODE');
  if (!watchlistSchemaReady(db)) throw Error('Watchlists require a complete v37 database');
  if (mode === 'readOnly') return { mode };
  const value = env.WATCHLIST_DB_MAX_MIB ?? '';
  const maxBytes = Number(value) * 1024 ** 2;
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(maxBytes)) {
    throw Error('Set WATCHLIST_DB_MAX_MIB to the whole database limit in MiB');
  }
  const used = db
    .prepare(
      'SELECT (page_count-freelist_count)*page_size n FROM pragma_page_count,pragma_freelist_count,pragma_page_size',
    )
    .get().n;
  if (used >= maxBytes) throw Error('Insufficient WATCHLIST_DB_MAX_MIB capacity');
  return { mode, file: db.location(), policy: { perMinute: 30, globalPerMinute: 120, maxBytes } };
}
