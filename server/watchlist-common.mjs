import { createHash } from 'node:crypto';
import { InputError } from './catalog.mjs';
import { ServiceError } from './personal.mjs';

export const limits = Object.freeze({
  maxLists: 20,
  maxSubjects: 100,
  maxListsPerUser: 100,
  maxMembersPerUser: 20000,
  maxArchiveBytes: 16 * 1024 * 1024,
  receiptHours: 24,
  undoSeconds: 10,
});
export const undoMs = limits.undoSeconds * 1000,
  receiptMs = limits.receiptHours * 3600000;
export const mascots = ['momo', 'lemon', 'matcha', 'taro', 'soda', 'orange', 'milk', 'cocoa'];
export const iso = (ms) => new Date(ms).toISOString();
export const nameKey = (name) => name.normalize('NFKC').trim().toLowerCase();
export function check(ok) {
  if (!ok) throw new InputError('请检查片单字段、编号和选择范围。');
}
export class WatchlistError extends ServiceError {
  constructor(status, code, error, details) {
    super(status, error, code);
    this.details = details;
  }
}
export function fail(status, code, error, details) {
  throw new WatchlistError(status, code, error, details);
}
export function quota(kind, limit) {
  fail(409, 'WL_LIMIT_REACHED', '超过片单限额，请缩小范围。', { kind, limit });
}
export function id(s) {
  check(typeof s === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(s));
  return s;
}
export function uuid(s) {
  check(typeof s === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(s));
  return s;
}
export function ids(a, min = 1, max = limits.maxSubjects) {
  check(Array.isArray(a) && a.length >= min && a.length <= max && new Set(a).size === a.length);
  a.forEach(id);
  return a;
}
export function number(v, max = 2147483647) {
  check(Number.isSafeInteger(v) && v > 0 && v <= max);
  return v;
}
export function text(v, max, allowEmpty = false) {
  check(
    typeof v === 'string' &&
      v.isWellFormed() &&
      !v.includes('\0') &&
      [...v].length <= max &&
      (allowEmpty || v.trim()),
  );
  return v;
}
export function fields(data) {
  const name = text(data.name, 24).trim();
  check(nameKey(name) && mascots.includes(data.mascot) && typeof data.pinned === 'boolean');
  return {
    name,
    description: text(data.description, 90, true),
    pinned: data.pinned,
    mascot: data.mascot,
  };
}
export function digest(value) {
  // Preserve array order. Normalize object key order independently of the process.
  const stable = JSON.stringify(value, (_, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]]),
        )
      : v,
  );
  return createHash('sha256').update(stable).digest('hex');
}
export function active(db, user, listId) {
  const row = db
    .prepare('SELECT * FROM watchlists WHERE user_id=? AND id=? AND deleted_at IS NULL')
    .get(user, id(listId));
  if (!row) fail(404, 'NOT_FOUND', '片单不可用。');
  return row;
}
export function available(db, user, name, except = '') {
  if (
    db
      .prepare(
        'SELECT 1 FROM watchlists WHERE user_id=? AND name_key=? AND id<>? AND deleted_at IS NULL',
      )
      .get(user, nameKey(name), except)
  )
    fail(409, 'WL_NAME_EXISTS', '已有同名片单，请换个名称。');
}
export function visible(db, subjects) {
  const allowed = db.prepare('SELECT 1 FROM subjects WHERE id=? AND nsfw=0');
  const bad = subjects.filter((s) => !allowed.get(s));
  if (bad.length)
    fail(409, 'WL_SUBJECT_UNAVAILABLE', '部分作品无法加入片单。', { subjectIds: bad });
}
export function checkQuota(db, user) {
  if (
    db.prepare('SELECT count(*) n FROM watchlists WHERE user_id=? AND deleted_at IS NULL').get(user)
      .n > limits.maxListsPerUser
  )
    quota('lists', limits.maxListsPerUser);
  const { n } = db
    .prepare(
      `SELECT count(*) n FROM watchlist_items i JOIN watchlists w ON w.user_id=i.user_id AND w.id=i.list_id
 WHERE w.user_id=? AND w.deleted_at IS NULL AND i.removed_at IS NULL`,
    )
    .get(user);
  if (n > limits.maxMembersPerUser) quota('members', limits.maxMembersPerUser);
}
