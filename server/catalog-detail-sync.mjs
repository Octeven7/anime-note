import { InputError, storeBundle } from './catalog.mjs';
import { UpstreamError } from './bangumi.mjs';
import { transaction } from './database.mjs';
import { distribution } from './ratings.mjs';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const MINUTE = 60 * 1000;
const RETRY_DELAYS = [MINUTE, 2 * MINUTE, 4 * MINUTE, 8 * MINUTE, 15 * MINUTE];
const SUCCESSES_TO_SPEED_UP = 20;

export function detailSyncStatus(db, state, now = Date.now(), refreshMs = null) {
  const coverage = refreshMs === null
    ? db.prepare(
      `SELECT count(*) AS count FROM subjects s
     LEFT JOIN source_records r ON r.subject_id=s.id
     WHERE s.nsfw=0 AND coalesce(r.detail_complete,0)=0`,
    ).get()
    : db.prepare(
      `SELECT count(*) AS total, count(*) FILTER (WHERE c.succeeded_at>?) AS fresh24h,
        count(*) FILTER (WHERE c.succeeded_at>?) AS freshHour,
        count(*) FILTER (WHERE c.succeeded_at IS NULL) AS neverRefreshed,
        count(*) FILTER (WHERE c.succeeded_at IS NULL OR c.succeeded_at<=?) AS count,
        count(*) FILTER (WHERE c.unavailable=1) AS unavailable,
        min(c.succeeded_at) AS oldestSuccessAt
      FROM subjects s LEFT JOIN catalog_refresh c ON c.subject_id=s.id WHERE s.nsfw=0`,
    ).get(now - DAY, now - HOUR, now - refreshMs);
  const { count: remaining, ...metrics } = coverage;
  const waiting = (refreshMs === null ? state : db)
    .prepare('SELECT count(*) AS count FROM detail_failures WHERE retry_at>?')
    .get(now).count;
  const cooldown = state
    .prepare('SELECT until_at AS until, reason FROM detail_cooldown WHERE id=1')
    .get();
  const recoveryLevel =
    state.prepare('SELECT level FROM detail_recovery WHERE id=1').get()?.level ?? 0;
  return { remaining, waiting, ...metrics, cooldown: cooldown?.until > now ? cooldown : null, recoveryLevel };
}

export function initializeDetailSyncState(state) {
  state.exec(`
    CREATE TABLE IF NOT EXISTS detail_failures (
      bangumi_id INTEGER PRIMARY KEY, retry_at INTEGER NOT NULL, reason TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS detail_cooldown (
      id INTEGER PRIMARY KEY CHECK(id=1), until_at INTEGER NOT NULL, reason TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS detail_recovery (
      id INTEGER PRIMARY KEY CHECK(id=1), level INTEGER NOT NULL
    );
  `);
}

export async function syncCatalogDetails(
  db,
  state,
  client,
  {
    limit = 100, workers = 1, refreshMs = null, now = Date.now, random = Math.random,
    onProgress = () => {}, onRateChange = () => {},
  } = {},
) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 5000)
    throw new Error('每批数量须为 1 至 5000');
  if (!Number.isSafeInteger(workers) || workers < 1 || workers > 12)
    throw new Error('并发作品数须为 1 至 12');
  const periodic = refreshMs !== null;
  if (periodic && (!Number.isSafeInteger(refreshMs) || refreshMs < MINUTE || refreshMs > DAY))
    throw new Error('刷新周期须为 1 分钟至 24 小时');
  if (periodic && db !== state) throw new Error('周期任务须使用主数据库保存状态');
  if (!periodic) initializeDetailSyncState(state);
  const startedAt = now();
  const initial = detailSyncStatus(db, state, startedAt, refreshMs);
  const result = { processed: 0, succeeded: 0, failed: 0, ...initial };
  if (initial.cooldown) return result;

  const waiting = !periodic && new Set(
    state
      .prepare('SELECT bangumi_id FROM detail_failures WHERE retry_at>?')
      .all(now())
      .map((row) => row.bangumi_id),
  );
  const candidates = periodic
    ? db.prepare(
      `SELECT s.bangumi_id FROM subjects s LEFT JOIN catalog_refresh c ON c.subject_id=s.id
       LEFT JOIN detail_failures f USING (bangumi_id)
       WHERE s.nsfw=0 AND (c.succeeded_at IS NULL OR c.succeeded_at<=?)
         AND (f.retry_at IS NULL OR f.retry_at<=?)
       ORDER BY c.succeeded_at,s.bangumi_id LIMIT ?`,
    ).all(startedAt - refreshMs, startedAt, limit)
    : db
    .prepare(
      `SELECT s.bangumi_id FROM subjects s LEFT JOIN source_records r ON r.subject_id=s.id
     WHERE s.nsfw=0 AND coalesce(r.detail_complete,0)=0
     ORDER BY coalesce(s.rating_count,0) DESC,s.bangumi_id`,
    )
    .all()
    .filter((row) => !waiting.has(row.bangumi_id))
    .slice(0, limit);
  const current = periodic
    ? db.prepare(
      `SELECT s.id,s.nsfw,c.revision,c.succeeded_at,f.retry_at
       FROM subjects s LEFT JOIN catalog_refresh c ON c.subject_id=s.id
       LEFT JOIN detail_failures f USING (bangumi_id) WHERE s.bangumi_id=?`,
    )
    : db.prepare(
    `SELECT s.nsfw,r.detail_complete FROM subjects s
     LEFT JOIN source_records r ON r.subject_id=s.id WHERE s.bangumi_id=?`,
  );
  const fail = periodic
    ? db.prepare(
      `INSERT INTO detail_failures(bangumi_id,retry_at,reason) VALUES(?,?,?)
       ON CONFLICT(bangumi_id) DO UPDATE SET retry_at=excluded.retry_at,reason=excluded.reason,
         attempts=detail_failures.attempts+1`,
    )
    : state.prepare('INSERT OR REPLACE INTO detail_failures VALUES(?,?,?)');
  const clear = state.prepare('DELETE FROM detail_failures WHERE bangumi_id=?');
  const pause = state.prepare(`
    INSERT INTO detail_cooldown VALUES(1,?,?)
    ON CONFLICT(id) DO UPDATE SET until_at=excluded.until_at,reason=excluded.reason
    WHERE excluded.until_at>detail_cooldown.until_at
  `);
  const batch = new AbortController();
  const saveLevel = state.prepare('INSERT OR REPLACE INTO detail_recovery(id,level) VALUES(1,?)');
  const saveStreak = periodic && db.prepare('UPDATE detail_recovery SET successes=? WHERE id=1');
  let recoveryLevel = initial.recoveryLevel;
  let incidentLevel = 0;
  let consecutiveErrors = 0;
  let consecutiveSuccesses = periodic
    ? db.prepare('SELECT successes FROM detail_recovery WHERE id=1').get()?.successes ?? 0
    : 0;
  let next = 0;
  if (candidates.length && recoveryLevel) onRateChange(recoveryLevel);

  async function syncOne(id) {
    let previous = current.get(id);
    if (!previous || previous.nsfw || previous.detail_complete || previous.retry_at > now() ||
        (periodic && previous.succeeded_at !== null && previous.succeeded_at > now() - refreshMs))
      return;
    if (periodic) {
      db.prepare('INSERT OR IGNORE INTO catalog_refresh(subject_id) VALUES(?)').run(previous.id);
      previous = current.get(id);
    }
    result.processed++;
    try {
      const bundle = await client.subjectBundle(id, batch.signal, { strict: periodic });
      if (periodic) {
        if (!distribution(bundle.subject)) throw new UpstreamError('Bangumi 评分分布不完整');
        const saved = transaction(db, () => {
          const latest = current.get(id);
          if (!latest || latest.nsfw || latest.id !== previous.id || latest.revision !== previous.revision)
            return false;
          storeBundle(db, bundle, { preserveEmptyRelations: true });
          db.prepare('UPDATE catalog_refresh SET succeeded_at=?,unavailable=0 WHERE subject_id=?')
            .run(now(), latest.id);
          clear.run(id);
          return true;
        });
        if (!saved) return;
      } else {
        const latest = current.get(id);
        if (!latest || latest.nsfw || latest.detail_complete) return;
        storeBundle(db, bundle, { preserveEmptyRelations: true });
        clear.run(id);
      }
    } catch (error) {
      if (batch.signal.aborted && error === batch.signal.reason) return;
      if (!(error instanceof UpstreamError || error instanceof InputError)) throw error;
      result.failed++;
      const status = error.upstreamStatus;
      const unavailable = error.subjectUnavailable || status === 404;
      const itemError = unavailable || error instanceof InputError;
      const authError = !itemError && (status === 401 || status === 403);
      consecutiveErrors = itemError ? 0 : consecutiveErrors + 1;
      consecutiveSuccesses = 0;
      if (saveStreak && recoveryLevel) saveStreak.run(0);
      const time = now();
      const upstreamPause = error.retryAt || 0;
      const nextLevel = incidentLevel || Math.min(recoveryLevel + 1, RETRY_DELAYS.length);
      const delay = RETRY_DELAYS[nextLevel - 1] + (periodic ? Math.floor(random() * 15000) : 0);
      const retryDelay = itemError ? (unavailable || !periodic ? 7 * DAY : HOUR) : authError ? DAY : delay;
      if (
        authError ||
        status === 429 ||
        status === 503 ||
        upstreamPause > time ||
        consecutiveErrors >= 3
      ) {
        batch.abort();
        transaction(state, () => {
          fail.run(id, Math.max(upstreamPause, time + retryDelay), error.message);
          pause.run(Math.max(upstreamPause, time + (authError ? DAY : delay)), error.message);
          if (!incidentLevel) saveLevel.run(nextLevel);
        });
        incidentLevel = nextLevel;
      } else {
        transaction(state, () => {
          fail.run(id, Math.max(upstreamPause, time + retryDelay), error.message);
          if (periodic)
            db.prepare('UPDATE catalog_refresh SET unavailable=? WHERE subject_id=?')
              .run(Number(Boolean(unavailable)), previous.id);
        });
      }
      onProgress({ id, error: error.message, upstreamStatus: status });
      return;
    }
    consecutiveErrors = 0;
    result.succeeded++;
    onProgress({ id, succeeded: result.succeeded });
    if (recoveryLevel && !batch.signal.aborted && ++consecutiveSuccesses >= SUCCESSES_TO_SPEED_UP) {
      saveLevel.run(--recoveryLevel);
      consecutiveSuccesses = 0;
      onRateChange(recoveryLevel);
    }
    if (saveStreak && recoveryLevel && !batch.signal.aborted) saveStreak.run(consecutiveSuccesses);
  }

  async function runWorker() {
    try {
      while (!batch.signal.aborted && next < candidates.length) {
        await syncOne(candidates[next++].bangumi_id);
      }
    } catch (error) {
      batch.abort();
      throw error;
    }
  }

  const outcomes = await Promise.allSettled(
    Array.from({ length: Math.min(workers, candidates.length) }, runWorker),
  );
  const failure = outcomes.find((outcome) => outcome.status === 'rejected');
  if (failure) throw failure.reason;
  return { ...result, ...detailSyncStatus(db, state, now(), refreshMs) };
}
