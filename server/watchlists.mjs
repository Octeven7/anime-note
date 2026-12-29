import { statfsSync } from 'node:fs';
import { dirname } from 'node:path';
import { download, restoreV3, validateV3 } from './backup-v3.mjs';
import { exportPersonal } from './backup.mjs';
import { transaction, watchlistSchemaReady } from './database.mjs';
import { InputError } from './catalog.mjs';
import { object, ServiceError } from './personal.mjs';
import {
  digest,
  fail,
  limits,
  receiptMs,
  undoMs,
  uuid,
  WatchlistError,
} from './watchlist-common.mjs';
import { candidateCache, queryWatchlists } from './watchlist-queries.mjs';
import { mutate } from './watchlist-writes.mjs';
import { exportLists, restoreLists } from './watchlist-archive.mjs';

const paths = new Map([
  ['GET /api/me/watchlists/capabilities', 'capabilities'],
  ['POST /api/me/watchlists/query', 'query'],
  ['POST /api/me/watchlists/memberships', 'memberships'],
  ['POST /api/me/watchlists', 'create'],
  ['POST /api/me/watchlists/changes', 'changes'],
  ['POST /api/me/watchlists/undo', 'undo'],
  ['POST /api/me/watchlists/receipts', 'receipt'],
  ['GET /api/me/backup/watchlists', 'export'],
  ['POST /api/me/backup/watchlists/preview', 'preview'],
  ['POST /api/me/backup/watchlists/confirm', 'watchlists'],
]);
const mutating = new Set(['create', 'edit', 'delete', 'changes', 'undo', 'watchlists']);
export function watchlistRoute(method, path) {
  let op = paths.get(method + ' ' + path);
  const match =
    /^\/api\/me\/watchlists\/([a-zA-Z0-9_-]{1,200})(?:\/(items|pick|candidates))?$/.exec(path);
  if (!op && match) {
    if (match[2]) op = method === 'POST' ? match[2] : null;
    else if (method === 'GET') op = 'detail';
    else if (method === 'PATCH') op = 'edit';
    else if (method === 'DELETE') op = 'delete';
  }
  if (!op) return null;
  return {
    op,
    method,
    path,
    listId: paths.has(method + ' ' + path) ? null : match[1],
    write: mutating.has(op),
  };
}
function unknown() {
  fail(404, 'WL_RECEIPT_UNKNOWN', '尚未核实结果，请先刷新现有记录。');
}
function replay(row, now) {
  if (!row || row.expires_at <= now) unknown();
  const value = JSON.parse(row.result_json);
  value.replayed = true;
  if ('affected' in value) {
    value.undoSecondsLeft = Math.max(0, Math.ceil(((row.undo_until ?? 0) - now) / 1000));
  }
  return value;
}
function cleanAccount(db, user, now) {
  db.prepare(
    'UPDATE watchlist_requests SET undo_until=NULL,undo_json=NULL WHERE user_id=? AND undo_until<=?',
  ).run(user, now);
  db.prepare('DELETE FROM watchlist_requests WHERE user_id=? AND expires_at<=?').run(user, now);
}
// Free only expired tombstones. Keep large list cascades out of the write lock.
export function sweepWatchlists(db, now) {
  return transaction(db, () => {
    db.prepare(
      `UPDATE watchlist_requests SET undo_until=NULL,undo_json=NULL WHERE rowid IN
   (SELECT rowid FROM watchlist_requests WHERE undo_until<=? ORDER BY undo_until LIMIT 100)`,
    ).run(now);
    db.prepare(
      `DELETE FROM watchlist_requests WHERE rowid IN
   (SELECT rowid FROM watchlist_requests WHERE expires_at<=? ORDER BY expires_at LIMIT 100)`,
    ).run(now);
    const cutoff = now - undoMs;
    db.prepare(
      `DELETE FROM watchlist_items WHERE rowid IN
    (SELECT rowid FROM watchlist_items WHERE removed_at<=? ORDER BY removed_at LIMIT 200)`,
    ).run(cutoff);
    // Bound work per sweep even when one expired list contains many items.
    const lists = db
      .prepare(
        'SELECT user_id,id FROM watchlists WHERE deleted_at<=? ORDER BY deleted_at LIMIT 100',
      )
      .all(cutoff);
    const trim = db.prepare(`DELETE FROM watchlist_items WHERE rowid IN
      (SELECT rowid FROM watchlist_items WHERE user_id=? AND list_id=? LIMIT ?)`);
    const drop =
      db.prepare(`DELETE FROM watchlists WHERE user_id=? AND id=? AND deleted_at<=? AND NOT EXISTS
      (SELECT 1 FROM watchlist_items WHERE user_id=? AND list_id=?)`);
    let remaining = 500;
    for (const { user_id: user, id } of lists) {
      remaining -= trim.run(user, id, remaining).changes;
      drop.run(user, id, cutoff, user, id);
      if (!remaining) break;
    }
  });
}
function storage() {
  fail(503, 'WL_STORAGE_UNAVAILABLE', '保存暂不可用，请核对结果。');
}
// Only for the personal part of a v3 restore while lists are unavailable.
// Never pass this fallback to list mutations or combined restores.
const MiB = 1024 * 1024;
const emergencyPersonal = Object.freeze({ perMinute: 3, globalPerMinute: 12 });
function usedBytes(db) {
  return db
    .prepare(
      'SELECT (page_count-freelist_count)*page_size n FROM pragma_page_count,pragma_freelist_count,pragma_page_size',
    )
    .get().n;
}
function checkWriteSpace(db) {
  const path = db.location();
  if (path === null) return;
  // Include room for both WAL and checkpoint, on the actual database volume.
  let free;
  try {
    const fs = statfsSync(dirname(path));
    free = fs.bavail * fs.bsize;
  } catch {
    storage();
  }
  if (!(free >= 1024 * MiB)) storage();
}
function budget(db, user, op, now, policy) {
  const cutoff = now + receiptMs - 60000;
  const count = db
    .prepare('SELECT count(*) n FROM watchlist_requests WHERE user_id=? AND expires_at>?')
    .get(user, cutoff).n;
  const total = db
    .prepare('SELECT count(*) n FROM watchlist_requests WHERE expires_at>?')
    .get(cutoff).n;
  // Reserve an additional undo for each accepted change.
  const factor = op === 'undo' ? 2 : 1;
  if (count >= policy.perMinute * factor || total >= policy.globalPerMinute * factor)
    throw new ServiceError(429, '操作过于频繁，请稍后再试。', 'RATE_LIMITED', { retryAfter: 60 });
  checkWriteSpace(db);
  const bytes = usedBytes(db);
  // Limit incremental growth for the personal-only path independently of
  // the size of the existing catalog. Never relax a supplied absolute cap.
  if (op === 'personal') {
    const ceiling = bytes + 384 * MiB;
    if (policy === emergencyPersonal) return ceiling;
    if (bytes >= policy.maxBytes) storage();
    return Math.min(ceiling, policy.maxBytes);
  }
  if (bytes >= policy.maxBytes) storage();
  return policy.maxBytes;
}
function write(db, user, session, route, body, now, enabled, policy, runRestore) {
  const { op, listId } = route;
  const requestId = uuid(body?.requestId);
  const row = db
    .prepare('SELECT * FROM watchlist_requests WHERE user_id=? AND request_id=?')
    .get(user, requestId);
  if (row && row.expires_at <= now) unknown();
  const fingerprint = digest([1, route.method, route.path, user, op, listId, body]);
  if (row) {
    if (row.op !== op || row.fingerprint !== fingerprint)
      fail(409, 'WL_REQUEST_REUSED', '操作编号已被使用，请核对原结果。');
    return replay(row, now);
  }
  if (!enabled) fail(409, 'WL_READ_ONLY', '片单暂时不可修改。');
  // First admission only. A retained receipt can still be read for its full
  // lifetime. After cleanup the same UUIDv7 can no longer start a new write.
  const issuedAt = Number.parseInt(requestId.replace('-', '').slice(0, 12), 16);
  if (
    requestId !== requestId.toLowerCase() ||
    requestId[14] !== '7' ||
    !'89ab'.includes(requestId[19]) ||
    Math.abs(now - issuedAt) >= 900000
  )
    unknown();
  if (op === 'personal') {
    db.prepare(
      "DELETE FROM watchlist_requests WHERE user_id=? AND op='personal' AND expires_at<=?",
    ).run(user, now);
  } else cleanAccount(db, user, now);
  const ceiling = budget(db, user, op, now, policy);
  const {
    result,
    undo = null,
    until = null,
  } = runRestore
    ? { result: runRestore() }
    : op === 'watchlists'
      ? { result: restoreLists(db, user, session, body, now, true) }
      : mutate(db, user, op, listId, body, now);
  const json = JSON.stringify(result);
  if (Buffer.byteLength(json) > 32768 || (undo && Buffer.byteLength(undo) > 1048576)) storage();
  db.prepare(
    `INSERT INTO watchlist_requests(user_id,request_id,op,fingerprint,result_json,undo_json,undo_until,created_at,expires_at)
   VALUES(?,?,?,?,?,?,?,?,?)`,
  ).run(user, requestId, op, fingerprint, json, undo, until, now, now + receiptMs);
  if (usedBytes(db) > ceiling) storage();
  return result;
}

// A file database needs explicit admission for this exact open database.
// Personal recovery uses the same atomic receipt path without enabling lists.
export function watchlistService(
  db,
  { mode = 'off', policy, file, now = Date.now, sealed = false, exportOnly = false } = {},
) {
  const ready = watchlistSchemaReady(db);
  const cachedCandidates = candidateCache(db);
  const isolated = ready && typeof db.location === 'function' && db.location() === null;
  const configured =
    policy &&
    ['perMinute', 'globalPerMinute', 'maxBytes'].every(
      (k) => Number.isSafeInteger(policy[k]) && policy[k] > 0,
    );
  const admitted =
    isolated || (ready && typeof file === 'string' && file.length > 0 && db.location() === file);
  const enabled = !sealed && mode === 'enabled' && admitted && configured === true;
  const readOnly = !sealed && ready && mode === 'readOnly';
  const emergency = ready && !sealed && (readOnly || (mode === 'off' && exportOnly === true));
  const personalPolicy = emergency && policy === undefined ? emergencyPersonal : policy;
  const canRestorePersonal =
    (admitted || emergency) && (configured === true || personalPolicy === emergencyPersonal);
  const caps = {
    contract: 1,
    revision: '1.1.2',
    mode: enabled ? 'enabled' : readOnly ? 'readOnly' : 'off',
    canExport: enabled || readOnly || (!sealed && ready && exportOnly),
    canRestore: enabled,
    ...limits,
  };
  function handle(me, route, body, validate = () => {}) {
    const { op, listId } = route;
    if (op === 'capabilities') return { ...caps };
    if (op === 'download' && !ready) {
      if (db.prepare('SELECT max(version) v FROM schema_migrations').get().v !== 36)
        fail(409, 'WL_UNSUPPORTED', '数据库版本发生变化，请重启并检查备份。');
      return exportPersonal(db, me.userId);
    }
    if (!ready || (sealed && op !== 'download')) fail(403, 'FEATURE_DISABLED', '片单暂不可用。');
    const user = me.userId,
      session = me.sessionId ?? 'local';
    const action = () => {
      validate();
      const stamp = now();
      if (op === 'download') return download(db, user, stamp, caps.canExport, route.split);
      if (op === 'personal' || op === 'all') {
        validateV3(body);
        if (op !== body.scope || route.write !== !body.dryRun)
          fail(400, 'WL_SCOPE_REQUIRED', '请选择恢复范围。');
        const allowed = op === 'all' ? enabled : canRestorePersonal;
        if (op === 'personal' && !isolated && !watchlistSchemaReady(db))
          fail(409, 'WL_UNSUPPORTED', '数据库结构发生变化，请重新检查。');
        const run = () =>
          route.parts.restore(me, body, (assembled) =>
            restoreV3(db, user, session, assembled, stamp),
          );
        if (route.write)
          return write(
            db,
            user,
            session,
            route,
            body,
            stamp,
            allowed,
            op === 'personal' ? personalPolicy : policy,
            run,
          );
        if (!allowed) fail(409, 'WL_READ_ONLY', '暂时无法恢复所选范围。');
        return run();
      }
      if (op === 'receipt') {
        object(body, ['requestId']);
        return replay(
          db
            .prepare('SELECT * FROM watchlist_requests WHERE user_id=? AND request_id=?')
            .get(user, uuid(body.requestId)),
          stamp,
        );
      }
      if (route.write) return write(db, user, session, route, body, stamp, enabled, policy);
      if (op === 'export' && caps.canExport) return exportLists(db, user, stamp);
      if (!enabled && !readOnly) fail(403, 'FEATURE_DISABLED', '片单暂不可用。');
      if (op === 'preview') {
        if (!enabled) fail(409, 'WL_READ_ONLY', '片单暂时不可恢复。');
        return restoreLists(db, user, session, body, stamp, false);
      }
      return queryWatchlists(db, user, op, listId, body, cachedCandidates);
    };
    try {
      if (route.write) return transaction(db, action);
      db.exec('BEGIN');
      try {
        return action();
      } finally {
        if (db.isTransaction) db.exec('ROLLBACK');
      }
    } catch (e) {
      if (e instanceof ServiceError || e instanceof InputError) throw e;
      if ([5, 6, 7, 8, 10, 13].includes(e.errcode & 255)) storage();
      throw new WatchlistError(500, 'INTERNAL_ERROR', '片单操作失败，请核对结果。');
    }
  }
  return {
    handle,
    cleanup: enabled || emergency ? () => sweepWatchlists(db, now()) : null,
  };
}
