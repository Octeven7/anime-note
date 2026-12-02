import { InputError, storeBundle } from './catalog.mjs';
import { UpstreamError } from './bangumi.mjs';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const MINUTE = 60 * 1000;
const RETRY_DELAYS = [MINUTE, 2 * MINUTE, 4 * MINUTE, 8 * MINUTE, 15 * MINUTE];
const SUCCESSES_TO_SPEED_UP = 20;

export function detailSyncStatus(db, state, now = Date.now()) {
  const remaining = db
    .prepare(
      `SELECT count(*) AS count FROM subjects s
     LEFT JOIN source_records r ON r.subject_id=s.id
     WHERE s.nsfw=0 AND coalesce(r.detail_complete,0)=0`,
    )
    .get().count;
  const waiting = state
    .prepare('SELECT count(*) AS count FROM detail_failures WHERE retry_at>?')
    .get(now).count;
  const cooldown = state
    .prepare('SELECT until_at AS until, reason FROM detail_cooldown WHERE id=1')
    .get();
  const recoveryLevel =
    state.prepare('SELECT level FROM detail_recovery WHERE id=1').get()?.level ?? 0;
  return { remaining, waiting, cooldown: cooldown?.until > now ? cooldown : null, recoveryLevel };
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
  { limit = 100, workers = 1, now = Date.now, onProgress = () => {}, onRateChange = () => {} } = {},
) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 5000)
    throw new Error('每批数量须为 1 至 5000');
  if (!Number.isSafeInteger(workers) || workers < 1 || workers > 12)
    throw new Error('并发作品数须为 1 至 12');
  initializeDetailSyncState(state);
  const initial = detailSyncStatus(db, state, now());
  const result = { processed: 0, succeeded: 0, failed: 0, ...initial };
  if (initial.cooldown) return result;

  const waiting = new Set(
    state
      .prepare('SELECT bangumi_id FROM detail_failures WHERE retry_at>?')
      .all(now())
      .map((row) => row.bangumi_id),
  );
  const candidates = db
    .prepare(
      `SELECT s.bangumi_id FROM subjects s LEFT JOIN source_records r ON r.subject_id=s.id
     WHERE s.nsfw=0 AND coalesce(r.detail_complete,0)=0
     ORDER BY coalesce(s.rating_count,0) DESC,s.bangumi_id`,
    )
    .all()
    .filter((row) => !waiting.has(row.bangumi_id))
    .slice(0, limit);
  const current = db.prepare(
    `SELECT s.nsfw,r.detail_complete FROM subjects s
     LEFT JOIN source_records r ON r.subject_id=s.id WHERE s.bangumi_id=?`,
  );
  const fail = state.prepare('INSERT OR REPLACE INTO detail_failures VALUES(?,?,?)');
  const clear = state.prepare('DELETE FROM detail_failures WHERE bangumi_id=?');
  const pause = state.prepare(`
    INSERT INTO detail_cooldown VALUES(1,?,?)
    ON CONFLICT(id) DO UPDATE SET until_at=excluded.until_at,reason=excluded.reason
    WHERE excluded.until_at>detail_cooldown.until_at
  `);
  const batch = new AbortController();
  const saveLevel = state.prepare('INSERT OR REPLACE INTO detail_recovery VALUES(1,?)');
  let recoveryLevel = initial.recoveryLevel;
  let incidentLevel = 0;
  let consecutiveErrors = 0;
  let consecutiveSuccesses = 0;
  let next = 0;
  if (candidates.length && recoveryLevel) onRateChange(recoveryLevel);

  async function syncOne(id) {
    const previous = current.get(id);
    if (!previous || previous.nsfw || previous.detail_complete) return;
    result.processed++;
    try {
      const bundle = await client.subjectBundle(id, batch.signal);
      const latest = current.get(id);
      if (!latest || latest.nsfw || latest.detail_complete) return;
      storeBundle(db, bundle, { preserveEmptyRelations: true });
    } catch (error) {
      if (batch.signal.aborted && error === batch.signal.reason) return;
      if (!(error instanceof UpstreamError || error instanceof InputError)) throw error;
      result.failed++;
      const status = error.upstreamStatus;
      const unavailable = error instanceof InputError || error.subjectUnavailable || status === 404;
      const authError = !unavailable && (status === 401 || status === 403);
      consecutiveErrors = unavailable ? 0 : consecutiveErrors + 1;
      consecutiveSuccesses = 0;
      const time = now();
      const upstreamPause = error.retryAt || 0;
      const nextLevel = incidentLevel || Math.min(recoveryLevel + 1, RETRY_DELAYS.length);
      const delay = RETRY_DELAYS[nextLevel - 1];
      const retryDelay = unavailable ? 7 * DAY : authError ? DAY : delay;
      fail.run(id, Math.max(upstreamPause, time + retryDelay), error.message);
      onProgress({ id, error: error.message, upstreamStatus: status });
      if (
        authError ||
        status === 429 ||
        status === 503 ||
        upstreamPause > time ||
        consecutiveErrors >= 3
      ) {
        batch.abort();
        state.exec('BEGIN');
        try {
          pause.run(Math.max(upstreamPause, time + (authError ? DAY : delay)), error.message);
          if (!incidentLevel) saveLevel.run(nextLevel);
          state.exec('COMMIT');
        } catch (stateError) {
          state.exec('ROLLBACK');
          throw stateError;
        }
        incidentLevel = nextLevel;
      }
      return;
    }
    consecutiveErrors = 0;
    clear.run(id);
    result.succeeded++;
    onProgress({ id, succeeded: result.succeeded });
    if (recoveryLevel && !batch.signal.aborted && ++consecutiveSuccesses >= SUCCESSES_TO_SPEED_UP) {
      saveLevel.run(--recoveryLevel);
      consecutiveSuccesses = 0;
      onRateChange(recoveryLevel);
    }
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
  return { ...result, ...detailSyncStatus(db, state, now()) };
}
