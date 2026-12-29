import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { BangumiClient } from './bangumi.mjs';
import { openDatabase } from './database.mjs';
import {
  detailSyncStatus,
  initializeDetailSyncState,
  syncCatalogDetails,
} from './catalog-detail-sync.mjs';

let db;
let state;
try {
  const { values } = parseArgs({
    options: {
      limit: { type: 'string', default: '100' },
      workers: { type: 'string', default: '1' },
      'interval-ms': { type: 'string', default: '2500' },
      'refresh-hours': { type: 'string' },
      status: { type: 'boolean' },
    },
  });
  const workers = Number(values.workers);
  const intervalMs = Number(values['interval-ms']);
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 60 || intervalMs > 60000)
    throw new Error('全局请求间隔须为 60 至 60000 毫秒');
  const refreshMs = values['refresh-hours'] === undefined
    ? null
    : Math.round(Number(values['refresh-hours']) * 3600000);
  if (refreshMs !== null && (!Number.isSafeInteger(refreshMs) || refreshMs < 60000 || refreshMs > 86400000))
    throw new Error('刷新周期须为 1 分钟至 24 小时');
  const filename = resolve(process.env.DATABASE_PATH || 'data/anime-note.sqlite');
  if (!existsSync(filename)) throw new Error('找不到现有资料库，请先导入番剧归档');
  db = values.status
    ? new DatabaseSync(filename, { readOnly: true })
    : openDatabase(filename, { allowWatchlists: true });
  if (refreshMs === null) {
    state = new DatabaseSync(join(dirname(filename), 'catalog-detail-sync.sqlite'));
    state.exec('PRAGMA busy_timeout=5000');
    initializeDetailSyncState(state);
  } else {
    state = db;
  }
  const client = new BangumiClient({ intervalMs, pipeline: workers > 1, retryCatalogReads: refreshMs !== null, onReadRetry: reason=>console.log(JSON.stringify({catalogReadRetry:reason})) });
  const startedAt = Date.now();
  const result = values.status
    ? detailSyncStatus(db, state, Date.now(), refreshMs)
    : await syncCatalogDetails(db, state, client, {
        limit: Number(values.limit),
        workers,
        refreshMs,
        onRateChange(recoveryLevel) {
          client.intervalMs = intervalMs * 2 ** Math.min(recoveryLevel, 3);
          console.log(JSON.stringify({ recoveryLevel, intervalMs: client.intervalMs }));
        },
        onProgress(event) {
          const every = Number(values.limit) >= 1000 ? 100 : 10;
          if (event.error || event.succeeded % every === 0) console.log(JSON.stringify(event));
        },
      });
  console.log(
    JSON.stringify(values.status ? result : { ...result, elapsedMs: Date.now() - startedAt }),
  );
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  if (state !== db) state?.close();
  db?.close();
}
