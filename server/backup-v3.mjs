import { createHmac, createHash, randomBytes } from 'node:crypto';
import { backupSubject } from './backup-titles.mjs';
import { exportPersonal } from './backup.mjs';
import { mergeV3Records } from './restore.mjs';
import { object } from './personal.mjs';
import { check, digest, fail, id, iso, number, text } from './watchlist-common.mjs';
import { exportLists, inspect, restoreLists } from './watchlist-archive.mjs';

const secret = randomBytes(32);
const mib = 1024 * 1024;
const records = ['notes', 'collections', 'progress', 'watches', 'ratings'];
const required = ['subjects', 'episodes', 'drafts', 'revisions', ...records];
const optional = ['companionBatches', 'companionKeys', 'bangumiPrivateSubjects'];
function bytes(value) {
  return Buffer.byteLength(JSON.stringify(value));
}
function tooLarge() {
  fail(413, 'WL_TOO_LARGE', '请使用新版网页分别备份个人记录和片单。');
}
function fits(file) {
  const batches = file.data.companionBatches;
  const manifest = batches?.length
    ? {
        ...file,
        data: { ...file.data, companionBatches: batches.map((row) => ({ note_id: row?.note_id })) },
      }
    : file;
  return (
    bytes(file) <= 128 * mib &&
    bytes(manifest) <= 16 * mib &&
    required.reduce(
      (sum, k) => sum + file.data[k].length,
      file.data.bangumiPrivateSubjects?.length ?? 0,
    ) <= 100000
  );
}

export function stampFile(kind, file) {
  const raw = JSON.stringify(file);
  return {
    kind,
    bytes: Buffer.byteLength(raw),
    sha256: createHash('sha256').update(raw).digest('hex'),
  };
}

// Caller holds one read snapshot. Never silently drop lists for an older client.
export function download(db, user, stamp, canExport, split) {
  const personal = exportPersonal(db, user);
  if (!db.prepare('SELECT 1 FROM watchlists WHERE user_id=? AND deleted_at IS NULL').get(user))
    return personal;
  if (!canExport) {
    if (!split) fail(403, 'FEATURE_DISABLED', '片单暂不可导出，请使用新版网页单独备份个人记录。');
    return { format: 'paper-screen-partial', version: 1, omitted: ['watchlists'], personal };
  }
  const archive = exportLists(db, user, stamp);
  personal.exportedAt = archive.exportedAt;
  const subjects = [...personal.data.subjects],
    ids = new Set(subjects.map((s) => s.id));
  const lookup = db.prepare(
    'SELECT id,bangumi_id,name,name_cn,air_date,nsfw FROM subjects WHERE bangumi_id=?',
  );
  const byKey = new Map();
  for (const ref of archive.data.subjects) {
    const subject = lookup.get(ref.bangumi_id);
    if (!ids.has(subject.id)) {
      if (subject.nsfw) Object.assign(subject, { name: '受限作品', name_cn: '', air_date: null });
      subjects.push(backupSubject(subject));
    }
    byKey.set(ref.id, subject.id);
  }
  const watchlists = archive.data.watchlists.map((w) => ({
    ...w,
    subjectIds: w.subjectIds.map((k) => byKey.get(k)),
  }));
  const file = { ...personal, version: 3, data: { ...personal.data, subjects, watchlists } };
  if (fits(file)) return file;
  if (!split) tooLarge();
  return {
    format: 'paper-screen-split',
    version: 1,
    omitted: [],
    manifest: {
      owner: user,
      exportedAt: personal.exportedAt,
      files: [stampFile('personal', personal), stampFile('watchlists', archive)],
    },
    personal,
    watchlists: archive,
  };
}

// Rebuild dependencies from the original record types. A list-only title must
// never create a local catalog entry, a collection or an episode.
export function projectV3(file, { allowListsOnly = false } = {}) {
  object(file, ['format', 'version', 'owner', 'exportedAt', 'data']);
  check(file.format === 'paper-screen-personal' && file.version === 3);
  const d = object(file.data, [...required, ...optional, 'watchlists']);
  for (const key of [...required, 'watchlists', ...optional.filter((k) => Object.hasOwn(d, k))])
    check(Array.isArray(d[key]));
  if (!fits(file)) tooLarge();
  const privateIds = d.bangumiPrivateSubjects ?? [];
  const needed = new Set(privateIds);
  for (const key of records) for (const row of d[key]) needed.add(id(row?.subject_id));
  if (
    !allowListsOnly &&
    !needed.size &&
    ![...required.filter((k) => k !== 'subjects'), ...optional].some((k) => d[k]?.length)
  )
    fail(400, 'WL_SCOPE_REQUIRED', '只有片单内容，请选择仅恢复片单。');
  const eps = new Set(
    [...d.notes, ...d.progress, ...d.watches].map((r) => r?.episode_id).filter(Boolean),
  );
  check(d.episodes.every((e) => eps.has(e?.id)));
  const refs = new Set(),
    compact = new Map(),
    external = new Set();
  check(d.watchlists.length <= 100);
  for (const w of d.watchlists) {
    check(Array.isArray(w?.subjectIds));
    for (const key of w.subjectIds) refs.add(id(key));
  }
  const personalSubjects = [],
    subjects = [],
    seen = new Set();
  for (const s of d.subjects) {
    object(s, ['id', 'bangumi_id', 'name', 'name_cn', 'nsfw', 'air_date']);
    check(
      !seen.has(id(s.id)) &&
        !external.has(number(s.bangumi_id)) &&
        (needed.has(s.id) || refs.has(s.id)),
    );
    seen.add(s.id);
    external.add(s.bangumi_id);
    text(s.name, 1000);
    text(s.name_cn, 1000, true);
    check(
      [0, 1].includes(s.nsfw) &&
        (s.air_date === null ||
          (typeof s.air_date === 'string' && /^\d{4}-\d\d-\d\d$/.test(s.air_date))),
    );
    if (needed.has(s.id)) personalSubjects.push(s);
    if (refs.has(s.id)) {
      const key = 's' + (subjects.length + 1);
      compact.set(s.id, key);
      subjects.push({
        id: key,
        bangumi_id: s.bangumi_id,
        label: s.nsfw ? '' : [...(s.name_cn || s.name)].slice(0, 80).join(''),
      });
    }
  }
  check(compact.size === refs.size && personalSubjects.length === needed.size);
  const { watchlists, ...data } = d;
  return {
    personal: { ...file, version: 2, data: { ...data, subjects: personalSubjects } },
    archive: {
      format: 'paper-screen-watchlists',
      version: 1,
      owner: file.owner,
      exportedAt: file.exportedAt,
      data: {
        subjects,
        watchlists: watchlists.map((w) => ({
          ...w,
          subjectIds: w.subjectIds.map((k) => compact.get(k)),
        })),
      },
    },
  };
}

export function validateV3(body) {
  const all = body.scope === 'all';
  if (!all && body.scope !== 'personal') fail(400, 'WL_SCOPE_REQUIRED', '请选择恢复范围。');
  check(typeof body.dryRun === 'boolean');
  object(body, [
    'scope',
    'dryRun',
    'backup',
    'upload',
    ...(all ? ['skipMissing'] : []),
    ...(body.dryRun ? [] : ['requestId', 'choices', 'token', ...(all ? ['watchlistChoices'] : [])]),
  ]);
  if (body.upload !== undefined) id(body.upload);
  if (!body.dryRun) {
    text(body.token, 4096);
    check(
      typeof body.choices === 'string' &&
        body.choices.length <= 100000 &&
        !/[^01]/.test(body.choices),
    );
    if (all) check(Array.isArray(body.watchlistChoices) && body.watchlistChoices.length <= 100);
  }
}

// The combined token is never a standalone v2 or watchlist token. Compute
// both plans under the same transaction, before any personal data is merged.
export function restoreV3(db, user, session, body, now) {
  const { personal, archive } = projectV3(body.backup);
  const { scope, dryRun, requestId } = body;
  const all = scope === 'all';
  const expiry = dryRun ? now + 900000 : Number(body.token.split('.')[0]);
  const stale = () => fail(409, 'WL_PLAN_STALE', '记录或预检已变化，请重新预检。');
  if (!Number.isSafeInteger(expiry) || expiry <= now || expiry > now + 900000) stale();
  if (!all) inspect(null, archive, now);
  const lookup = db.prepare('SELECT id FROM subjects WHERE bangumi_id=?');
  const ep = db.prepare('SELECT id FROM episodes WHERE bangumi_id=?');
  for (const row of personal.data.episodes) number(row?.bangumi_id);
  const mappings = [
    ...personal.data.subjects.map((s) => lookup.get(s.bangumi_id)?.id),
    ...personal.data.episodes.map((e) => ep.get(e.bangumi_id)?.id),
  ];
  if (mappings.some((v) => !v))
    fail(409, 'WL_SUBJECT_UNAVAILABLE', '个人记录所需的作品或章节缺失，请先补齐资料。');
  let lists;
  const result = mergeV3Records(db, user, { ...body, backup: personal }, (proof) => {
    const binding = createHmac('sha256', secret)
      .update(digest([scope, user, session, expiry, proof, mappings, body.backup]))
      .digest('hex');
    if (all) {
      lists = restoreLists(
        db,
        user,
        session,
        {
          scope: 'watchlists',
          backup: archive,
          dryRun,
          skipMissing: body.skipMissing,
          ...(dryRun ? {} : { token: body.token, requestId, choices: body.watchlistChoices }),
        },
        now,
        !dryRun,
        binding,
      );
      return dryRun ? lists.token : body.token;
    }
    const token = expiry + '.' + binding;
    if (!dryRun && token !== body.token) stale();
    return token;
  });
  if (dryRun)
    return {
      ...result,
      scope,
      canConfirm: !!result.token,
      expiresAt: result.token ? iso(expiry) : null,
      ...(all ? { watchlists: lists } : {}),
    };
  const out = {
    scope,
    requestId,
    replayed: false,
    localOnly: true,
    pending: 0,
    notes: result.notes,
    kept: result.kept,
    replaced: result.replaced,
  };
  if (all) {
    const { created, copied, kept, unchanged, membersAdded, subjectsSkipped, membersSkipped } =
      lists;
    out.watchlists = {
      created,
      copied,
      kept,
      unchanged,
      membersAdded,
      subjectsSkipped,
      membersSkipped,
    };
  }
  return out;
}
