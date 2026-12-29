import { randomUUID } from 'node:crypto';
import { object } from './personal.mjs';
import {
  active,
  available,
  check,
  checkQuota,
  fail,
  fields,
  id,
  ids,
  iso,
  limits,
  nameKey,
  number,
  quota,
  undoMs,
  uuid,
  visible,
} from './watchlist-common.mjs';

function stale(listId) {
  fail(409, 'WL_STALE', '片单已更新，请重新核对。', { listIds: [listId] });
}
function versioned(db, user, listId, version) {
  const row = active(db, user, listId);
  if (row.version !== number(version)) stale(listId);
  return row;
}
function affected(listId, version, added = 0, removed = 0, skipped = 0, deleted = false) {
  return { listId, version, added, removed, skipped, deleted };
}
export function insertList(db, user, data, subjects, created, updated = created) {
  const { name, description, pinned, mascot } = fields(data);
  available(db, user, name);
  const key = randomUUID();
  db.prepare(
    `INSERT INTO watchlists(user_id,id,name,name_key,description,mascot,pinned,version,created_at,updated_at)
 VALUES(?,?,?,?,?,?,?,1,?,?)`,
  ).run(user, key, name, nameKey(name), description, mascot, +pinned, created, updated);
  const add = db.prepare(
    `INSERT INTO watchlist_items(user_id,list_id,subject_id,position,added_at) VALUES(?,?,?,?,?)`,
  );
  subjects.forEach((s, i) => add.run(user, key, s, i, updated));
  return key;
}
function create(db, user, body, now) {
  object(body, ['name', 'mascot', 'description', 'pinned', 'subjectIds', 'requestId']);
  const items = ids(body.subjectIds === undefined ? [] : body.subjectIds, 0);
  visible(db, items);
  const listId = insertList(db, user, { description: '', pinned: false, ...body }, items, now);
  return { affected: [affected(listId, 1, items.length)] };
}
function edit(db, user, listId, body, now) {
  object(body, ['expectedVersion', 'patch', 'requestId']);
  const patch = object(body.patch, ['name', 'mascot', 'description', 'pinned']);
  check(Object.keys(patch).length);
  const row = versioned(db, user, listId, body.expectedVersion);
  const { name, description, pinned, mascot } = fields({ ...row, pinned: !!row.pinned, ...patch });
  if (
    name === row.name &&
    description === row.description &&
    +pinned === row.pinned &&
    mascot === row.mascot
  )
    return { affected: [affected(listId, row.version)] };
  available(db, user, name, listId);
  db.prepare(
    `UPDATE watchlists SET name=?,name_key=?,description=?,pinned=?,mascot=?,version=version+1,updated_at=max(updated_at,?) WHERE user_id=? AND id=?`,
  ).run(name, nameKey(name), description, +pinned, mascot, now, user, listId);
  return { affected: [affected(listId, row.version + 1)] };
}
function markDeleted(db, user, listId, body, now) {
  object(body, ['expectedVersion', 'requestId']);
  const row = versioned(db, user, listId, body.expectedVersion);
  db.prepare(
    'UPDATE watchlists SET deleted_at=max(updated_at,?),updated_at=max(updated_at,?),version=version+1 WHERE user_id=? AND id=?',
  ).run(now, now, user, listId);
  return {
    affected: [affected(listId, row.version + 1, 0, 0, 0, true)],
    undo: [{ listId, version: row.version + 1 }],
  };
}
function changes(db, user, body, now) {
  object(body, ['changes', 'requestId']);
  check(Array.isArray(body.changes) && body.changes.length > 0);
  if (body.changes.length > limits.maxLists) quota('batch', limits.maxLists);
  const lists = new Set(),
    subjects = new Set();
  for (const d of body.changes) {
    object(d, ['listId', 'expectedVersion', 'add', 'remove']);
    check(!lists.has(id(d.listId)) && (d.add !== undefined || d.remove !== undefined));
    lists.add(d.listId);
    const all = [
      ...(d.add === undefined ? [] : ids(d.add)),
      ...(d.remove === undefined ? [] : ids(d.remove)),
    ];
    check(new Set(all).size === all.length);
    for (const s of all) subjects.add(s);
  }
  if (subjects.size > limits.maxSubjects) quota('batch', limits.maxSubjects);
  const add = db.prepare(`INSERT INTO watchlist_items(user_id,list_id,subject_id,position,added_at)
 VALUES(?,?,?,?,?) ON CONFLICT(user_id,list_id,subject_id) DO UPDATE SET position=excluded.position,
 added_at=excluded.added_at,removed_at=NULL WHERE removed_at IS NOT NULL`);
  // A removed row retains its position until the undo deadline. Re-adding it
  // changes the parent version, so older undo operations cannot modify it.
  const remove = db.prepare(`UPDATE watchlist_items SET removed_at=max(added_at,?)
 WHERE user_id=? AND list_id=? AND subject_id=? AND removed_at IS NULL`);
  const front = db.prepare(
    'SELECT coalesce(min(position),0) pos FROM watchlist_items WHERE user_id=? AND list_id=? AND removed_at IS NULL',
  );
  const result = [],
    undo = [];
  for (const { listId, expectedVersion, add: plus = [], remove: minus = [] } of body.changes) {
    const row = versioned(db, user, listId, expectedVersion);
    visible(db, plus);
    let position = front.get(user, listId).pos - plus.length;
    const added = plus.filter((s) => add.run(user, listId, s, position++, now).changes);
    const removed = minus.filter((s) => remove.run(now, user, listId, s).changes);
    let version = row.version;
    if (added.length || removed.length) {
      db.prepare(
        'UPDATE watchlists SET version=version+1,updated_at=max(updated_at,?) WHERE user_id=? AND id=?',
      ).run(now, user, listId);
      version++;
      undo.push({ listId, version, added, removed });
    }
    result.push(
      affected(
        listId,
        version,
        added.length,
        removed.length,
        plus.length + minus.length - added.length - removed.length,
      ),
    );
  }
  return { affected: result, undo };
}
function reverse(db, user, body, now) {
  object(body, ['requestId', 'originalRequestId']);
  const original = uuid(body.originalRequestId);
  const record = db
    .prepare(
      'SELECT op,undo_json FROM watchlist_requests WHERE user_id=? AND request_id=? AND undo_until>?',
    )
    .get(user, original, now);
  if (!record) fail(410, 'WL_UNDO_EXPIRED', '已无法撤销，请刷新片单。');
  const result = [];
  const erase = db.prepare(
    'DELETE FROM watchlist_items WHERE user_id=? AND list_id=? AND subject_id=? AND removed_at IS NULL',
  );
  const recover = db.prepare(
    'UPDATE watchlist_items SET removed_at=NULL WHERE user_id=? AND list_id=? AND subject_id=? AND removed_at IS NOT NULL',
  );
  for (const { listId, version, added = [], removed = [] } of JSON.parse(record.undo_json)) {
    const row = db.prepare('SELECT * FROM watchlists WHERE user_id=? AND id=?').get(user, listId);
    if (!row || row.version !== version || (row.deleted_at !== null) !== (record.op === 'delete'))
      stale(listId);
    if (record.op === 'delete') {
      available(db, user, row.name, listId);
      const blocked = db
        .prepare(
          `SELECT i.subject_id FROM watchlist_items i
      LEFT JOIN subjects s ON s.id=i.subject_id
      WHERE i.user_id=? AND i.list_id=? AND i.removed_at IS NULL AND s.nsfw IS NOT 0 LIMIT 1`,
        )
        .get(user, listId);
      if (blocked)
        fail(409, 'WL_SUBJECT_UNAVAILABLE', '片单中有无法恢复的作品。', {
          subjectIds: [blocked.subject_id],
        });
    }
    visible(db, removed);
    for (const s of added) if (!erase.run(user, listId, s).changes) stale(listId);
    for (const s of removed) if (!recover.run(user, listId, s).changes) stale(listId);
    db.prepare(
      'UPDATE watchlists SET deleted_at=NULL,version=version+1,updated_at=max(updated_at,?) WHERE user_id=? AND id=?',
    ).run(now, user, listId);
    result.push(affected(listId, version + 1, removed.length, added.length));
  }
  db.prepare(
    'UPDATE watchlist_requests SET undo_json=NULL,undo_until=NULL WHERE user_id=? AND request_id=?',
  ).run(user, original);
  return { affected: result };
}
export function mutate(db, user, op, listId, body, now) {
  let change;
  switch (op) {
    case 'create':
      change = create(db, user, body, now);
      break;
    case 'edit':
      change = edit(db, user, listId, body, now);
      break;
    case 'delete':
      change = markDeleted(db, user, listId, body, now);
      break;
    case 'changes':
      change = changes(db, user, body, now);
      break;
    case 'undo':
      change = reverse(db, user, body, now);
      break;
    default:
      throw new Error('Unknown watchlist operation');
  }
  checkQuota(db, user);
  const until = change.undo?.length ? now + undoMs : null;
  return {
    result: {
      requestId: body.requestId,
      replayed: false,
      affected: change.affected,
      undoUntil: until === null ? null : iso(until),
      undoSecondsLeft: until === null ? 0 : limits.undoSeconds,
    },
    undo: until === null ? null : JSON.stringify(change.undo),
    until,
  };
}
