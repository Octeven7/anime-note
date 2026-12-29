import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, mkdtemp, readFile, readdir, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportLists, inspect } from './watchlist-archive.mjs';
import { projectV3 } from './backup-v3.mjs';
import { autoBackup } from './auto-backup.mjs';
import { restorePersonal } from './backup.mjs';
import { upsertSubject } from './catalog.mjs';
import { migrateWatchlists, openDatabase } from './database.mjs';
import { createNote, getNote, saveDraft } from './personal.mjs';
import { insertList } from './watchlist-writes.mjs';
import { LOCAL_USER_ID } from './personal.mjs';

test('单份备份可恢复，未到期不覆盖，预检失败仍保留上一份', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'paper-screen-backup-'));
  const db = openDatabase(':memory:');
  const target = openDatabase(':memory:');
  let clock = Date.now();
  const backup = autoBackup(db, { directory, now: () => clock });
  try {
    const subjectId = upsertSubject(db, { id: 123, type: 2, name: '备份测试' });
    const note = createNote(db, LOCAL_USER_ID, { subjectId, scope: 'overall', body: '第一版草稿' });
    await backup.check();
    const file = backup.status().file;
    const first = await readFile(file, 'utf8');
    restorePersonal(target, JSON.parse(first));
    assert.equal(getNote(target, LOCAL_USER_ID, note.id).draft.body, '第一版草稿');
    saveDraft(db, LOCAL_USER_ID, note.id, { expectedVersion: note.version, body: '新版草稿' });
    await backup.check();
    assert.equal(await readFile(file, 'utf8'), first);
    clock += 25 * 60 * 60 * 1000;
    await backup.check();
    const second = await readFile(file, 'utf8');
    assert.equal(JSON.parse(second).data.drafts[0].body, '新版草稿');
    assert.deepEqual(await readdir(directory), ['paper-screen-personal.json']);
    db.prepare("UPDATE note_drafts SET updated_at='invalid' WHERE note_id=?").run(note.id);
    clock += 25 * 60 * 60 * 1000;
    await backup.check();
    assert.ok(backup.status().error);
    assert.equal(await readFile(file, 'utf8'), second);
  } finally {
    backup.close();
    db.close();
    target.close();
    await rm(directory, { recursive: true, force: true });
  }
});

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'local-backup-v3-'));
  const db = openDatabase(':memory:');
  migrateWatchlists(db);
  const one = upsertSubject(db, { id: 301, type: 2, name: '有笔记' });
  const only = upsertSubject(db, { id: 303, type: 2, name: '仅片单' });
  const create = (name) => ({ name, mascot: 'soda', pinned: true, description: '合成样例' });
  insertList(db, LOCAL_USER_ID, create('空单'), [], 1);
  insertList(db, LOCAL_USER_ID, create('想看'), [only, one], 2);
  let now = Date.now();
  const backup = autoBackup(db, { directory, now: () => now });
  t.after(async () => {
    backup.close();
    db.close();
    await rm(directory, { recursive: true, force: true });
  });
  return {
    db,
    backup,
    directory,
    one,
    only,
    tick: () => {
      now += 25 * 3600000;
    },
  };
}

test('自动备份仅有片单的账号，保留顺序和空单，自检不向源库添加个人记录', async (t) => {
  const { db, backup, directory } = await fixture(t);
  await Promise.all([backup.check(), backup.check()]);
  const state = backup.status();
  assert.equal(state.error, null);
  const file = JSON.parse(await readFile(state.file, 'utf8'));
  assert.equal(file.version, 3);
  assert.equal(state.includesWatchlists, true);
  assert.equal(file.data.watchlists.length, 2);
  assert.deepEqual(file.data.watchlists.find((w) => w.name === '空单').subjectIds, []);
  assert.deepEqual(
    file.data.watchlists
      .find((w) => w.name === '想看')
      .subjectIds.map((id) => file.data.subjects.find((s) => s.id === id).bangumi_id),
    [303, 301],
  );
  for (const table of ['notes', 'collections', 'watchlist_requests'])
    assert.equal(db.prepare('SELECT COUNT(*) n FROM ' + table).get().n, 0);
  const restart = autoBackup(db, { directory });
  await restart.check();
  assert.equal(restart.status().includesWatchlists, true);
  assert.equal(restart.status().lastSuccess, state.lastSuccess);
  restart.close();
});

test('混合备份自检失败保留已验证文件和上次成功状态，修复记录后可以恢复备份', async (t) => {
  const { db, one, backup, tick } = await fixture(t);
  createNote(db, LOCAL_USER_ID, { subjectId: one, scope: 'overall', body: '本机手记' });
  await backup.check();
  const good = backup.status();
  const first = await readFile(good.file, 'utf8');
  assert.equal(JSON.parse(first).data.watchlists?.length, 2);
  tick();
  db.exec('UPDATE watchlists SET updated_at=253402300799999');
  await backup.check();
  assert.equal(backup.status().errorCode, 'BACKUP_VALIDATION_FAILED');
  assert.equal(backup.status().lastSuccess, good.lastSuccess);
  assert.equal(backup.status().includesWatchlists, true);
  assert.equal(await readFile(good.file, 'utf8'), first);
  db.exec('UPDATE watchlists SET updated_at=created_at');
  await backup.check();
  assert.equal(backup.status().errorCode, null);
  assert.notEqual(backup.status().lastSuccess, good.lastSuccess);
});

test('旧库、导出被禁用、目录竞争和损坏文件均不覆盖上一份个人备份', async (t) => {
  const { db, backup, directory, tick } = await fixture(t);
  await backup.check();
  const { file } = backup.status();
  const saved = await readFile(file);
  const older = openDatabase(':memory:');
  const v36 = autoBackup(older, { directory });
  await v36.check();
  assert.equal(v36.status().errorCode, 'BACKUP_SCHEMA_MISMATCH');
  older.close();
  v36.close();
  const partial = autoBackup(db, {
    directory,
    now: () => Date.now() + 90000000,
    snapshot: () => ({ format: 'paper-screen-partial' }),
  });
  await partial.check();
  assert.equal(partial.status().errorCode, 'BACKUP_INCOMPLETE');
  partial.close();
  tick();
  await writeFile(file + '.lock', 'held');
  await backup.check();
  assert.equal(backup.status().errorCode, 'BACKUP_IO_FAILED');
  assert.deepEqual(await readFile(file), saved);
  assert.equal(await readFile(file + '.lock', 'utf8'), 'held');
  await rm(file + '.lock');
  await writeFile(file, 'broken');
  await backup.check();
  assert.equal(backup.status().errorCode, 'BACKUP_PREVIOUS_INVALID');
  assert.equal(await readFile(file, 'utf8'), 'broken');
  assert.deepEqual(await readdir(directory), ['paper-screen-personal.json']);
});

test('片单独有和笔记共用的受限作品不阻塞自动备份，自检保留所有引用', async (t) => {
  const { db, one, backup, tick } = await fixture(t);
  db.exec('UPDATE subjects SET nsfw=1 WHERE bangumi_id IN (301,303)');
  await backup.check();
  const first = backup.status();
  assert.equal(first.errorCode, null);
  assert.equal(first.includesWatchlists, true);
  tick();
  createNote(db, LOCAL_USER_ID, { subjectId: one, scope: 'overall', body: '新手记' });
  await backup.check();
  const state = backup.status();
  assert.equal(state.errorCode, null);
  assert.notEqual(state.lastSuccess, first.lastSuccess);
  const { data } = JSON.parse(await readFile(state.file, 'utf8'));
  assert.equal(data.notes.length, 1);
  assert.equal(data.subjects.find((s) => s.bangumi_id === 303).name, '受限作品');
  assert.deepEqual(
    data.watchlists
      .find((w) => w.name === '想看')
      .subjectIds.map((id) => data.subjects.find((s) => s.id === id).bangumi_id),
    [303, 301],
  );
  assert.equal(db.prepare('SELECT COUNT(*) n FROM subjects WHERE nsfw=1').get().n, 2);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM watchlist_items').get().n, 2);
});

test('异常番名只修整导出副本，自动备份仍可更新，作品顺序和手记原文不变', async (t) => {
  const { db, one, backup, tick } = await fixture(t);
  const body = '保留用户原文和空格。';
  createNote(db, LOCAL_USER_ID, { subjectId: one, scope: 'overall', body });
  await backup.check();
  let prior = backup.status().lastSuccess;
  const original = () =>
    db.prepare('SELECT id,hex(name) n,hex(name_cn) cn FROM subjects ORDER BY id').all();
  for (const [name, cn] of [
    ['   ', ''],
    ['a\0b', ''],
    ['测试', '中'.repeat(999) + '🍡'],
    ['🍡'.repeat(510), '中文'],
  ]) {
    tick();
    db.prepare('UPDATE subjects SET name=?, name_cn=? WHERE bangumi_id IN (301,303)').run(name, cn);
    const before = original();
    await backup.check();
    const state = backup.status();
    assert.equal(state.errorCode, null);
    assert.notEqual(state.lastSuccess, prior);
    prior = state.lastSuccess;
    const file = JSON.parse(await readFile(state.file, 'utf8'));
    const { archive, personal } = projectV3(file);
    for (const s of file.data.subjects) {
      assert.ok(s.name.trim() && s.name.length <= 1000 && s.name_cn.length <= 1000);
      assert.ok(s.name.isWellFormed() && s.name_cn.isWellFormed());
      assert.ok(!s.name.includes('\0'));
    }
    assert.equal(personal.data.drafts[0].body, body);
    const standalone = exportLists(db, LOCAL_USER_ID, Date.now());
    inspect(db, standalone, Date.now());
    // Each format assigns its own compact keys. Resolve them in membership order.
    const items = ({ data }) =>
      data.watchlists
        .find((w) => w.name === '想看')
        .subjectIds.map((key) => {
          const s = data.subjects.find((x) => x.id === key);
          return [s.bangumi_id, s.label];
        });
    assert.deepEqual(items(archive), items(standalone));
    assert.deepEqual(
      items(archive).map(([id]) => id),
      [303, 301],
    );
    assert.deepEqual(original(), before);
    file.data.subjects[0].name = '  ';
    assert.throws(() => projectV3(file));
  }
});

async function fileFixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'local-file-backup-'));
  const source = join(directory, 'source.sqlite');
  const db = openDatabase(source);
  const subjectId = upsertSubject(db, { id: 123, type: 2, name: '文件库' });
  const note = createNote(db, LOCAL_USER_ID, { subjectId, scope: 'overall', body: '已提交' });
  let stamp = Date.now();
  const start = (options = {}) => {
    const job = autoBackup(db, { directory, now: () => stamp, ...options });
    t.after(() => job.close());
    return job;
  };
  t.after(async () => {
    if (db.isOpen) db.close();
    await rm(directory, { recursive: true, force: true });
  });
  return {
    db,
    source,
    directory,
    start,
    subjectId,
    note,
    tick: () => {
      stamp += 25 * 3600000;
    },
  };
}

test('后台备份只读取已提交的快照，下一轮读取后续保存，不升级源库', async (t) => {
  const { db, start, note, tick } = await fileFixture(t);
  const job = start();
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('UPDATE note_drafts SET body=? WHERE note_id=?').run('后续保存', note.id);
    const pending = job.check();
    assert.equal(job.check(), pending);
    await pending;
    assert.equal(job.status().error, null);
    assert.equal(
      JSON.parse(await readFile(job.status().file, 'utf8')).data.drafts[0].body,
      '已提交',
    );
    assert.ok(db.isTransaction);
    db.exec('COMMIT');
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK');
  }
  tick();
  await job.check();
  const file = JSON.parse(await readFile(job.status().file, 'utf8'));
  assert.equal(file.data.drafts[0].body, '后续保存');
  assert.equal(file.version, 2);
  assert.equal(db.prepare('SELECT MAX(version) v FROM schema_migrations').get().v, 36);
});

test('文件库导出权限、抢锁、关闭与校验失败均保留旧备份，重启可继续', async (t) => {
  const { db, start, subjectId, directory, tick } = await fileFixture(t);
  migrateWatchlists(db);
  insertList(
    db,
    LOCAL_USER_ID,
    { name: '喜欢', description: '', mascot: 'soda', pinned: false },
    [subjectId],
    1,
  );
  const job = start();
  await job.check();
  const { file, lastSuccess } = job.status();
  assert.ok(lastSuccess);
  const prior = await readFile(file);
  assert.equal(JSON.parse(prior).data.watchlists.length, 1);
  tick();
  const blocked = start({ canExport: false });
  await blocked.check();
  assert.equal(blocked.status().errorCode, 'BACKUP_INCOMPLETE');
  assert.equal(blocked.status().lastSuccess, lastSuccess);
  const cancelled = start();
  const pending = cancelled.check();
  cancelled.close();
  await pending;
  assert.deepEqual(await readFile(file), prior);
  await writeFile(file + '.lock', 'held');
  await job.check();
  assert.equal(job.status().errorCode, 'BACKUP_IO_FAILED');
  assert.equal(await readFile(file + '.lock', 'utf8'), 'held');
  await rm(file + '.lock');
  db.exec('UPDATE watchlists SET updated_at=253402300799999');
  await job.check();
  assert.equal(job.status().errorCode, 'BACKUP_VALIDATION_FAILED');
  assert.equal(job.status().lastSuccess, lastSuccess);
  assert.deepEqual(await readFile(file), prior);
  assert.ok(!(await readdir(directory)).some((n) => n.endsWith('.tmp') || n.endsWith('.lock')));
  db.exec('UPDATE watchlists SET updated_at=created_at');
  const restarted = start();
  await restarted.check();
  assert.equal(restarted.status().errorCode, null);
  assert.notEqual(restarted.status().lastSuccess, lastSuccess);
  assert.equal(restarted.status().includesWatchlists, true);
});

test('备份源被移走或换成另一文件时不创建新库，不用其他数据覆盖原备份', async (t) => {
  const { db, start, source, tick, directory } = await fileFixture(t);
  const job = start();
  await job.check();
  const { file, lastSuccess } = job.status();
  const prior = await readFile(file);
  db.close();
  tick();
  await rename(source, source + '.moved');
  await job.check();
  assert.equal(job.status().errorCode, 'BACKUP_IO_FAILED');
  assert.ok(!(await readdir(directory)).includes('source.sqlite'));
  openDatabase(source).close();
  await job.check();
  assert.equal(job.status().errorCode, 'BACKUP_IO_FAILED');
  assert.equal(job.status().lastSuccess, lastSuccess);
  assert.deepEqual(await readFile(file), prior);
});
