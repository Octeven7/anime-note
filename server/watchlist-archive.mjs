import { createHmac, randomBytes } from 'node:crypto';
import { backupSubject } from './backup-titles.mjs';
import { object } from './personal.mjs';
import {
  check,
  checkQuota,
  digest,
  fail,
  fields,
  id,
  iso,
  limits,
  nameKey,
  number,
  text,
} from './watchlist-common.mjs';
import { insertList } from './watchlist-writes.mjs';

const secret = randomBytes(32);
const expired = () => fail(409, 'WL_PLAN_STALE', '片单或预检已变化，请重新预检。');
function time(value) {
  check(
    typeof value === 'string' &&
      value.length <= 30 &&
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value),
  );
  const ms = Date.parse(value);
  check(
    Number.isFinite(ms) &&
      ms >= 0 &&
      new Date(value.slice(0, 10)).toISOString().slice(0, 10) === value.slice(0, 10),
  );
  return ms;
}
function size(file) {
  if (Buffer.byteLength(JSON.stringify(file)) > limits.maxArchiveBytes)
    fail(413, 'WL_TOO_LARGE', '片单文件超过大小上限。');
}
function lists(db, user) {
  const rows = db
    .prepare('SELECT * FROM watchlists WHERE user_id=? AND deleted_at IS NULL ORDER BY id')
    .all(user);
  const items =
    db.prepare(`SELECT s.id,s.bangumi_id,s.nsfw,s.name,s.name_cn FROM watchlist_items i JOIN subjects s ON s.id=i.subject_id
 WHERE i.user_id=? AND i.list_id=? AND i.removed_at IS NULL ORDER BY i.position,i.subject_id`);
  return rows.map((row) => ({ ...row, pinned: !!row.pinned, items: items.all(user, row.id) }));
}
export function exportLists(db, user, now) {
  const refs = new Map(),
    subjects = [];
  const watchlists = lists(db, user).map((row) => ({
    id: row.id,
    ...fields(row),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    subjectIds: row.items.map((s) => {
      if (!refs.has(s.id)) {
        const key = 's' + (subjects.length + 1);
        refs.set(s.id, key);
        const title = backupSubject(s);
        subjects.push({
          id: key,
          bangumi_id: s.bangumi_id,
          label: s.nsfw ? '' : [...(title.name_cn || title.name)].slice(0, 80).join(''),
        });
      }
      return refs.get(s.id);
    }),
  }));
  const file = {
    format: 'paper-screen-watchlists',
    version: 1,
    owner: user,
    exportedAt: iso(now),
    data: { subjects, watchlists },
  };
  size(file);
  return file;
}
export function inspect(db, backup, now) {
  object(backup, ['format', 'version', 'exportedAt', 'owner', 'data']);
  if (backup.format !== 'paper-screen-watchlists' || backup.version !== 1)
    fail(400, 'WL_UNSUPPORTED', '请选择独立片单备份。');
  id(backup.owner);
  size(backup);
  const date = time(backup.exportedAt);
  check(date <= now + 300000);
  const { subjects, watchlists } = object(backup.data, ['subjects', 'watchlists']);
  check(
    Array.isArray(subjects) &&
      subjects.length <= limits.maxMembersPerUser &&
      Array.isArray(watchlists) &&
      watchlists.length <= limits.maxListsPerUser,
  );
  const keys = new Set(),
    names = new Set(),
    refs = new Map(),
    external = new Set();
  const lookup = db?.prepare('SELECT id,nsfw FROM subjects WHERE bangumi_id=?');
  for (const s of subjects) {
    object(s, ['id', 'bangumi_id', 'label']);
    check(
      /^s[1-9][0-9]{0,4}$/.test(id(s.id)) &&
        Number(s.id.slice(1)) <= subjects.length &&
        !refs.has(s.id),
    );
    number(s.bangumi_id);
    check(!external.has(s.bangumi_id));
    external.add(s.bangumi_id);
    text(s.label, 80, true);
    const local = lookup?.get(s.bangumi_id);
    // A restricted title is never resolved into a membership or shown in the preview.
    refs.set(s.id, {
      bangumiId: s.bangumi_id,
      name: local?.nsfw ? '' : s.label,
      local: local?.nsfw ? undefined : local?.id,
      restricted: !!local?.nsfw,
      sourceIds: [],
    });
  }
  let members = 0;
  const incoming = watchlists.map((w) => {
    object(w, [
      'id',
      'name',
      'description',
      'pinned',
      'mascot',
      'createdAt',
      'updatedAt',
      'subjectIds',
    ]);
    const metadata = fields(w);
    check(!keys.has(id(w.id)) && !names.has(nameKey(metadata.name)));
    keys.add(w.id);
    names.add(nameKey(metadata.name));
    const created = time(w.createdAt),
      updated = time(w.updatedAt);
    check(updated >= created && updated <= date && Array.isArray(w.subjectIds));
    members += w.subjectIds.length;
    check(
      members <= limits.maxMembersPerUser && new Set(w.subjectIds).size === w.subjectIds.length,
    );
    const local = [];
    for (const key of w.subjectIds) {
      const ref = refs.get(key);
      check(ref);
      ref.sourceIds.push(w.id);
      if (ref.local) local.push(ref.local);
    }
    return { id: w.id, ...metadata, created, updated, local };
  });
  const missing = [],
    mapping = [];
  for (const r of refs.values()) {
    check(r.sourceIds.length);
    if (!r.local) missing.push({ bangumiId: r.bangumiId, name: r.name, sourceIds: r.sourceIds });
    mapping.push([r.bangumiId, r.restricted ? false : r.local ?? null]);
  }
  missing.sort((a, b) => a.bangumiId - b.bangumiId);
  return { incoming, members, missing, mapping };
}
function suggestion(name, used) {
  for (let i = 1; ; i++) {
    const suffix = ' (' + i + ')',
      copy = [...name].slice(0, 24 - suffix.length).join('') + suffix;
    if (!used.has(nameKey(copy))) {
      used.add(nameKey(copy));
      return copy;
    }
  }
}
function fingerprintList(list, ids) {
  return digest([nameKey(list.name), list.description, list.mascot, list.pinned, ids]);
}
// Called inside a read snapshot for preview, or the same write transaction as the receipt.
export function restoreLists(db, user, session, body, now, confirm, personalProof) {
  object(body, [
    'scope',
    'backup',
    'dryRun',
    'skipMissing',
    ...(confirm ? ['requestId', 'choices', 'token'] : []),
  ]);
  check(body.scope === 'watchlists' && body.dryRun === !confirm);
  const { incoming, members, missing, mapping } = inspect(db, body.backup, now);
  const skip = body.skipMissing;
  if (
    skip !== undefined &&
    (!missing.length ||
      !Array.isArray(skip) ||
      skip.length !== missing.length ||
      skip.some((k, i) => k !== missing[i].bangumiId))
  )
    expired();
  const canConfirm = !missing.length || !!skip;
  if (confirm && !canConfirm) expired();
  const existing = lists(db, user);
  const used = new Set([
    ...existing.map((r) => r.name_key),
    ...incoming.map((r) => nameKey(r.name)),
  ]);
  const conflicts = [],
    actions = [];
  let unchanged = 0,
    create = 0;
  for (const row of incoming) {
    const byId = existing.find((r) => r.id === row.id);
    const byName = existing.find((r) => r.name_key === nameKey(row.name));
    if (byId && byName && byId !== byName)
      fail(409, 'WL_NAME_EXISTS', '片单编号和名称对应不同的本地片单，请先整理。');
    const current = byId || byName;
    if (!current) {
      create++;
      actions.push({ row, copy: false });
      continue;
    }
    if (
      fingerprintList(
        current,
        current.items.map((s) => s.id),
      ) === fingerprintList(row, row.local)
    ) {
      unchanged++;
      continue;
    }
    conflicts.push({
      sourceId: row.id,
      reason: byId && byName ? 'both' : byId ? 'id' : 'name',
      current: {
        name: current.name,
        total: current.items.length,
        updatedAt: iso(current.updated_at),
      },
      incoming: { name: row.name, total: row.local.length, updatedAt: iso(row.updated) },
      suggestedName: suggestion(row.name, used),
    });
    actions.push({ row, copy: true });
  }
  const expiry = confirm ? Number(text(body.token, 4096).split('.')[0]) : now + 900000;
  if (!Number.isSafeInteger(expiry) || expiry <= now || expiry > now + 900000) expired();
  const proof = digest([
    personalProof ? ['all', personalProof] : 'watchlists',
    user,
    session,
    expiry,
    body.backup,
    skip ?? [],
    mapping,
    existing.map((r) => [r.id, r.version, r.items.map((s) => [s.id, s.nsfw])]),
  ]);
  const token = expiry + '.' + createHmac('sha256', secret).update(proof).digest('hex');
  if (!confirm)
    return {
      scope: 'watchlists',
      localOnly: true,
      sync: [],
      syncCount: 0,
      sourceOwner: body.backup.owner,
      targetUserId: user,
      ownerDiffers: user !== body.backup.owner,
      create,
      unchanged,
      conflicts,
      members,
      missingSubjects: missing.length,
      missing,
      canConfirm,
      ...(skip ? { skipMissing: skip } : {}),
      token: canConfirm ? token : null,
      expiresAt: canConfirm ? iso(expiry) : null,
    };
  if (body.token !== token) expired();
  check(Array.isArray(body.choices) && body.choices.length === conflicts.length);
  const choices = new Map();
  for (const c of body.choices) {
    object(c, c?.action === 'keep' ? ['sourceId', 'action'] : ['sourceId', 'action', 'name']);
    check(
      ['keep', 'copy'].includes(c.action) &&
        !choices.has(id(c.sourceId)) &&
        conflicts.some((f) => f.sourceId === c.sourceId),
    );
    if (c.action === 'copy') text(c.name, 24);
    choices.set(c.sourceId, c);
  }
  let copied = 0,
    kept = 0,
    membersAdded = 0;
  for (const { row, copy } of actions) {
    const choice = choices.get(row.id);
    if (copy && choice.action === 'keep') {
      kept++;
      continue;
    }
    if (copy) {
      row.name = choice.name;
      copied++;
    }
    insertList(db, user, row, row.local, Math.min(row.created, now), Math.min(row.updated, now));
    membersAdded += row.local.length;
  }
  checkQuota(db, user);
  return {
    requestId: body.requestId,
    replayed: false,
    scope: 'watchlists',
    localOnly: true,
    pending: 0,
    created: create,
    copied,
    kept,
    unchanged,
    membersAdded,
    subjectsSkipped: missing.length,
    membersSkipped: missing.reduce((n, x) => n + x.sourceIds.length, 0),
  };
}
