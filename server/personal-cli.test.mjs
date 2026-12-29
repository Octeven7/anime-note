import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { autoBackup } from './auto-backup.mjs';
import { insertList } from './watchlist-writes.mjs';
import { migrateWatchlists, openDatabase } from './database.mjs';
import { storeBundle } from './catalog.mjs';
import { createNote, listNotes } from './personal.mjs';
import { LOCAL_USER_ID } from './personal.mjs';
test('CLI备份文件可恢复到新库且拒绝覆盖已有备份文件', () => {
  const dir = mkdtempSync(join(tmpdir(), 'personal-backup-'));
  try {
    const source = join(dir, 'source.sqlite'),
      target = join(dir, 'target.sqlite'),
      output = join(dir, 'backup.json');
    const db = openDatabase(source);
    const sid = storeBundle(db, {
      subject: { id: 1, type: 2, name: '测试' },
      episodes: [],
      characters: [],
      persons: [],
    });
    createNote(db, LOCAL_USER_ID, { subjectId: sid, scope: 'overall', body: '跨数据库恢复' });
    db.close();
    const run = (database, args) =>
      spawnSync(
        process.execPath,
        [fileURLToPath(new URL('./personal-cli.mjs', import.meta.url)), ...args],
        { env: { ...process.env, DATABASE_PATH: database }, encoding: 'utf8' },
      );
    assert.equal(run(source, ['export', output]).status, 0);
    assert.ok(existsSync(output));
    assert.equal(run(source, ['export', output]).status, 1);
    assert.equal(run(target, ['restore', output, '--dry-run']).status, 0);
    let restored = openDatabase(target);
    assert.equal(listNotes(restored, LOCAL_USER_ID, new URLSearchParams()).total, 0);
    restored.close();
    assert.equal(run(target, ['restore', output]).status, 0);
    restored = openDatabase(target);
    assert.equal(
      listNotes(restored, LOCAL_USER_ID, new URLSearchParams()).items[0].draft.body,
      '跨数据库恢复',
    );
    restored.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI 新库导出不丢片单，未指定范围拒绝，预检不落库，文件库不能绕过写锁', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'personal-v3-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = join(dir, 'source.sqlite'),
    target = join(dir, 'target.sqlite'),
    file = join(dir, 'v3.json');
  function catalog(path) {
    const db = openDatabase(path);
    migrateWatchlists(db);
    const add = (id) =>
      storeBundle(db, {
        subject: { id, type: 2, name: '合成' + id },
        episodes: [],
        characters: [],
        persons: [],
      });
    return { db, sid: add(301), other: add(303) };
  }
  const { db, sid, other } = catalog(source);
  createNote(db, LOCAL_USER_ID, { subjectId: sid, scope: 'overall', body: '合成' });
  insertList(
    db,
    LOCAL_USER_ID,
    { name: '仅片单', description: '', pinned: true, mascot: 'soda' },
    [other],
    1,
  );
  db.close();
  catalog(target).db.close();
  const run = (database, ...args) =>
    spawnSync(
      process.execPath,
      [fileURLToPath(new URL('./personal-cli.mjs', import.meta.url)), ...args],
      { env: { ...process.env, APP_MODE: 'local', DATABASE_PATH: database }, encoding: 'utf8' },
    );
  assert.equal(run(source, 'export', file).status, 0);
  const backup = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(backup.version, 3);
  assert.equal(backup.data.subjects.length, 2);
  assert.equal(run(source, 'export', file).status, 1);
  const absent = join(dir, 'absent.sqlite');
  assert.equal(run(absent, 'verify', file).status, 0);
  assert.equal(run(absent, 'restore', file, '--dry-run').status, 1);
  assert.equal(existsSync(absent), false);
  for (const scope of ['all', 'watchlists', 'personal']) {
    const result = run(target, 'restore', file, '--dry-run', '--scope', scope);
    assert.equal(result.status, 0, result.stderr);
    const summary = JSON.parse(result.stdout);
    assert.equal(summary.scope, scope);
    assert.equal(summary.localOnly, true);
    assert.equal(summary.dryRun, true);
    assert.equal(summary.canWrite, false);
    assert.equal(summary.notes, scope === 'watchlists' ? 0 : 1);
    assert.equal(summary.lists, scope === 'personal' ? 0 : 1);
    assert.equal(run(target, 'restore', file, '--scope', scope).status, 1);
  }
  const check = openDatabase(target, { allowWatchlists: true });
  for (const table of ['notes', 'watchlists', 'watchlist_requests'])
    assert.equal(check.prepare('select count(*) n from ' + table).get().n, 0);
  check.close();
  backup.data.watchlists[0].subjectIds = ['missing'];
  writeFileSync(file, JSON.stringify(backup));
  assert.equal(run(absent, 'verify', file).status, 1);
});

test('超出单包预算时自动保存完整分包，离线解包核对原始字节与归属，拒绝覆盖及损坏包', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'personal-split-cli-'));
  const db = openDatabase(':memory:');
  const backup = autoBackup(db, { directory });
  t.after(() => {
    backup.close();
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  migrateWatchlists(db);
  const name = '甲'.repeat(990);
  const ids = [];
  const insert = db.prepare(
    "INSERT INTO subjects(id,bangumi_id,name,name_cn,search_text,updated_at) VALUES(?,?,?,?,'','now')",
  );
  for (let n = 1; n <= 2900; n++) {
    ids.push('work' + n);
    insert.run('work' + n, 50000 + n, name, name);
  }
  createNote(db, LOCAL_USER_ID, { subjectId: ids[0], scope: 'overall', body: '保留笔记' });
  insertList(
    db,
    LOCAL_USER_ID,
    { name: '容量', mascot: 'soda', description: '', pinned: false },
    ids,
    1,
  );
  await backup.check();
  const { file, error, split, includesWatchlists } = backup.status();
  assert.equal(error, null);
  assert.ok(split && includesWatchlists);
  const pack = JSON.parse(readFileSync(file, 'utf8'));
  const extract = (dir) =>
    spawnSync(
      process.execPath,
      [fileURLToPath(new URL('./personal-cli.mjs', import.meta.url)), 'unpack', file, dir],
      {
        encoding: 'utf8',
        env: { ...process.env, DATABASE_PATH: join(directory, 'unused.sqlite') },
      },
    );
  const out = join(directory, 'extracted');
  const r = extract(out);
  assert.equal(r.status, 0, r.stderr);
  for (const { kind, bytes, sha256 } of pack.manifest.files) {
    const raw = readFileSync(join(out, kind + '.json'));
    assert.equal(raw.length, bytes);
    assert.equal(createHash('sha256').update(raw).digest('hex'), sha256);
  }
  const verify = spawnSync(
    process.execPath,
    [
      fileURLToPath(new URL('./personal-cli.mjs', import.meta.url)),
      'verify',
      join(out, 'watchlists.json'),
    ],
    { encoding: 'utf8' },
  );
  assert.equal(verify.status, 0, verify.stderr);
  assert.equal(extract(out).status, 1);
  pack.watchlists.data.watchlists[0].name = 'changed';
  writeFileSync(file, JSON.stringify(pack));
  const bad = join(directory, 'bad');
  assert.equal(extract(bad).status, 1);
  assert.equal(existsSync(bad), false);
  assert.equal(existsSync(join(directory, 'unused.sqlite')), false);
});
