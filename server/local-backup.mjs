import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { openDatabase, migrateWatchlists, transaction, watchlistSchemaReady } from './database.mjs';
import { exportPersonal, restorePersonal } from './backup.mjs';
import { download, projectV3, stampFile, restoreV3 } from './backup-v3.mjs';
import { inspect, exportLists, restoreLists } from './watchlist-archive.mjs';
import { check } from './watchlist-common.mjs';
import { LOCAL_USER_ID as user } from './personal.mjs';

export function localSnapshot(db, owner, now = Date.now(), canExport = true) {
  // Opening a connection does not grant permission to upgrade it.
  db.exec('BEGIN');
  try {
    if (watchlistSchemaReady(db)) return download(db, owner, now, canExport, true);
    check(db.prepare('SELECT max(version) v FROM schema_migrations').get().v === 36);
    const file = exportPersonal(db, owner);
    file.exportedAt = new Date(now).toISOString();
    return file;
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK');
  }
}

function splitParts(file) {
  check(Object.keys(file).length === 6);
  const { personal, watchlists: archive, manifest } = file;
  check(
    file.format === 'paper-screen-split' &&
      file.version === 1 &&
      Array.isArray(file.omitted) &&
      !file.omitted.length,
  );
  check(
    personal?.format === 'paper-screen-personal' &&
      personal.version === 2 &&
      archive?.format === 'paper-screen-watchlists' &&
      archive.version === 1,
  );
  check(archive.owner === personal.owner && archive.exportedAt === personal.exportedAt);
  check(
    isDeepStrictEqual(manifest, {
      owner: personal.owner,
      exportedAt: personal.exportedAt,
      files: [stampFile('personal', personal), stampFile('watchlists', archive)],
    }),
  );
  return { personal, archive };
}

// The independent list archive uses compact keys, while list IDs change on
// restore. Compare display fields and ordered external references by list name.
function content(archive) {
  const ids = new Map(archive.data.subjects.map((s) => [s.id, s.bangumi_id]));
  return new Map(
    archive.data.watchlists.map(({ name, description, mascot, pinned, subjectIds }) => [
      name,
      { description, mascot, pinned, subjects: subjectIds.map((k) => ids.get(k)) },
    ]),
  );
}

function verifyInMemory(db, file, personal, archive, now) {
  if (!archive) {
    restorePersonal(db, personal, { dryRun: true });
    return;
  }
  // Never seed a user's catalog from a list. Only this disposable verifier
  // needs a synthetic catalog in order to exercise the real mapping path.
  migrateWatchlists(db);
  inspect(null, archive, now);
  // Seed anonymous keys before importing personal dependencies, including
  // shared references. Verify every membership, even if a real target would
  // require explicit permission to skip some of them.
  const exists = db.prepare('SELECT id FROM subjects WHERE bangumi_id=?');
  const seed = db.prepare(
    "INSERT INTO subjects(id,bangumi_id,name,search_text,updated_at) VALUES(?,?,'fixture','',?)",
  );
  transaction(db, () => {
    for (const s of archive.data.subjects) {
      if (!exists.get(s.bangumi_id)) seed.run('verify_' + s.id, s.bangumi_id, archive.exportedAt);
    }
  });
  const combined = file.format === 'paper-screen-personal' && personal.data.subjects.length > 0;
  if (combined) {
    const empty = exportPersonal(db, user);
    restorePersonal(db, {
      ...empty,
      data: { ...empty.data, subjects: personal.data.subjects, episodes: personal.data.episodes },
    });
  } else restorePersonal(db, personal);
  const scope = combined ? 'all' : 'watchlists';
  const body = { scope, backup: combined ? file : archive, dryRun: true };
  const apply = (b) =>
    combined
      ? restoreV3(db, user, 'verify', b, now)
      : restoreLists(db, user, 'verify', b, now, !b.dryRun);
  let plan;
  db.exec('BEGIN');
  try {
    plan = apply(body);
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK');
  }
  check(
    plan.canConfirm &&
      !plan.conflicts.length &&
      !plan.watchlists?.conflicts.length &&
      plan.localOnly === true,
  );
  const result = transaction(db, () =>
    apply({
      ...body,
      dryRun: false,
      token: plan.token,
      requestId: randomUUID(),
      ...(combined ? { choices: '', watchlistChoices: [] } : { choices: [] }),
    }),
  );
  check(result.pending === 0 && (combined ? result.watchlists : result).subjectsSkipped === 0);
  check(isDeepStrictEqual(content(archive), content(exportLists(db, user, now))));
  const data = exportPersonal(db, user).data;
  const expectedImages = personal.data.companionBatches ?? [];
  const images = new Map((data.companionBatches ?? []).map((b) => [b.note_id, b.images]));
  for (const batch of expectedImages) check(images.get(batch.note_id) === batch.images);
  for (const k of [
    'notes',
    'drafts',
    'collections',
    'progress',
    'watches',
    'revisions',
    'companionBatches',
  ]) {
    check((data[k]?.length ?? 0) === (personal.data[k]?.length ?? 0));
  }
  check(
    !db.prepare('pragma foreign_key_check').get() &&
      db.prepare('pragma integrity_check').get().integrity_check === 'ok',
  );
}

// Always validate the final serialized artifact. A split container is for
// storage only, and must be unpacked before either restore path can use it.
export function verifyLocalFile(file, owner, now = Date.now(), { allowStandalone = false } = {}) {
  if (allowStandalone && file?.format === 'paper-screen-watchlists') {
    const db = openDatabase(':memory:');
    try {
      verifyInMemory(db, file, exportPersonal(db, user), file, now);
      return { lastSuccess: file.exportedAt, includesWatchlists: true, split: false };
    } finally {
      db.close();
    }
  }
  const split = file?.format === 'paper-screen-split';
  const { personal, archive } = split
    ? splitParts(file)
    : file?.version === 3
      ? projectV3(file, { allowListsOnly: true })
      : { personal: file };
  check(
    typeof owner === 'string' &&
      personal?.owner === owner &&
      Date.parse(personal.exportedAt) <= now + 300000,
  );
  const db = openDatabase(':memory:');
  try {
    verifyInMemory(db, file, personal, archive, now);
  } finally {
    db.close();
  }
  return { lastSuccess: personal.exportedAt, includesWatchlists: !!archive, split };
}
