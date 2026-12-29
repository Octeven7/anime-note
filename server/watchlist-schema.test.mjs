import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openDatabase, transaction, migrateWatchlists, watchlistSchemaReady } from './database.mjs';
import { createApp } from './app.mjs';
import { listenLoopback } from '../tests/loopback.mjs';
import { insertList } from './watchlist-writes.mjs';
import { storeBundle } from './catalog.mjs';
import { watchlistService } from './watchlists.mjs';
import { backupDatabase, restoreSnapshot } from './db-backup.mjs';

test('SQLite 已自动回滚时保留磁盘写满的原始错误，旧记录完整', (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const old = db.prepare('SELECT * FROM users').all();
  db.exec('CREATE TABLE probe(body BLOB)');
  db.exec('PRAGMA max_page_count=' + db.prepare('PRAGMA page_count').get().page_count);
  assert.throws(
    () =>
      transaction(db, () => {
        db.exec("UPDATE users SET display_name='changed'");
        db.prepare('INSERT INTO probe VALUES(?)').run(Buffer.alloc(1048576));
      }),
    (e) => e.errcode === 13,
  );
  assert.equal(db.isTransaction, false);
  assert.deepEqual(db.prepare('SELECT * FROM users').all(), old);
});

const snapshot = (db) =>
  db
    .prepare('SELECT type,name,sql FROM sqlite_schema ORDER BY name')
    .all()
    .map((row) => ({
      ...row,
      rows:
        row.type === 'table' && row.name !== 'schema_migrations'
          ? db.prepare('SELECT * FROM "' + row.name + '"').all()
          : null,
    }));
test('显式 v37 迁移只新增片单结构，所有旧对象与行保持原样，不能重复升级', (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  assert.equal(watchlistSchemaReady(db), false);
  const before = snapshot(db);
  assert.equal(migrateWatchlists(db), 37);
  const after = snapshot(db);
  assert.deepEqual(
    after.filter((r) => before.some((old) => old.name === r.name)),
    before,
  );
  assert.equal(after.filter((r) => r.type === 'table' && r.name.startsWith('watchlist')).length, 3);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.throws(() => migrateWatchlists(db), /v36/);
  assert.deepEqual(snapshot(db), after);
});
test('登记版本前失败时完整回滚，无残表，关闭外键或缺版时拒绝执行', (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  db.exec(
    "CREATE TRIGGER block37 BEFORE INSERT ON schema_migrations WHEN NEW.version=37 BEGIN SELECT RAISE(ABORT,'stop here'); END",
  );
  const before = snapshot(db);
  assert.throws(() => migrateWatchlists(db), /stop here/);
  assert.deepEqual(snapshot(db), before);
  assert.equal(db.prepare('SELECT max(version) v FROM schema_migrations').get().v, 36);
  db.exec('DROP TRIGGER block37;PRAGMA foreign_keys=OFF');
  assert.throws(() => migrateWatchlists(db), /foreign keys/);
  db.exec('PRAGMA foreign_keys=ON; DELETE FROM schema_migrations WHERE version=25');
  assert.throws(() => migrateWatchlists(db), /v36/);
});
test('约束拒绝异常编号、名称、类型和时间，跨用户挂接及删除被引用的作品均失败', (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  migrateWatchlists(db);
  const insert = db.prepare(
    "INSERT INTO watchlists VALUES('local-user',?,?,?,'','soda',0,1,?,2,?)",
  );
  for (const [id, name, created, deleted] of [
    ['a\0x', 'test', 0, null],
    ['a', ' ', 0, null],
    ['a', 'x\0y', 0, null],
    ['a', 'test', 'bad', null],
    ['a', 'test', -1, null],
    ['a', 'test', 3, null],
    ['a', 'test', 0, 1],
  ]) {
    assert.throws(() => insert.run(id, name, name, created, deleted), /CHECK|INTEGER/);
  }
  insert.run('a', 'test', 'test', 0, null);
  db.exec(
    "INSERT INTO subjects(id,bangumi_id,name,search_text,updated_at) VALUES('x',1,'a','a','now'); INSERT INTO users(id,display_name,created_at) VALUES('b','other','now')",
  );
  const add = db.prepare("INSERT INTO watchlist_items VALUES(?,'a','x',1,0,NULL)");
  assert.throws(() => add.run('b'), /FOREIGN KEY/);
  add.run('local-user');
  assert.throws(() => db.exec("DELETE FROM subjects WHERE id='x'"), /FOREIGN KEY/);
});
test('两连接竞争时不抢占迁移锁，释放后只允许升级一次', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'wl-lock-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'lock.sqlite');
  const a = openDatabase(file);
  try {
    const b = openDatabase(file);
    try {
      a.exec('BEGIN IMMEDIATE');
      b.exec('PRAGMA busy_timeout=1');
      assert.throws(() => migrateWatchlists(b), { errcode: 5 });
      assert.equal(a.isTransaction, true);
      assert.equal(b.isTransaction, false);
      assert.equal(watchlistSchemaReady(b), false);
      a.exec('ROLLBACK');
      migrateWatchlists(b);
      assert.throws(() => migrateWatchlists(a), /v36/);
      assert.equal(watchlistSchemaReady(a), true);
      assert.deepEqual(a.prepare('PRAGMA foreign_key_check').all(), []);
    } finally {
      b.close();
    }
  } finally {
    a.close();
  }
});
test('新建临时 v36 库不自动升级，v37 快照可异地还原但不会开启磁盘写入口', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'watchlist-drill-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = join(dir, 'source.sqlite'),
    snapshot = join(dir, 'copy.sqlite'),
    target = join(dir, 'restored.sqlite');
  const db = openDatabase(source);
  try {
    assert.equal(watchlistSchemaReady(db), false);
    migrateWatchlists(db);
    db.exec("INSERT INTO watchlists VALUES('local-user','a','test','test','','soda',0,1,1,1,null)");
    const service = watchlistService(db, {
      mode: 'enabled',
      policy: { perMinute: 20, globalPerMinute: 200, maxBytes: 1e9 },
    });
    assert.equal(service.handle({ userId: 'local-user' }, { op: 'capabilities' }).mode, 'off');
  } finally {
    db.close();
  }
  assert.throws(() => openDatabase(source), /Unsupported database version/);
  assert.equal((await backupDatabase({ source, output: snapshot })).schemaVersion, 37);
  assert.equal(
    (await restoreSnapshot({ snapshot, target, protectedPath: source })).schemaVersion,
    37,
  );
  const copy = openDatabase(target, { allowWatchlists: true });
  try {
    assert.equal(copy.prepare("SELECT name FROM watchlists WHERE id='a'").get().name, 'test');
    assert.equal(copy.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  } finally {
    copy.close();
  }
});

test('缺少片单名称唯一索引的 v37 库不能启动、降级导出或通过整库工具校验', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'watchlist-incomplete-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = join(dir, 'source.sqlite');
  const db = openDatabase(source);
  try {
    const old = watchlistService(db);
    migrateWatchlists(db);
    assert.throws(() => old.handle({ userId: 'local-user' }, { op: 'download' }), {
      code: 'WL_UNSUPPORTED',
    });
    db.exec('DROP INDEX wl_name');
    assert.equal(watchlistSchemaReady(db), false);
  } finally {
    db.close();
  }
  assert.throws(
    () => openDatabase(source, { allowWatchlists: true }),
    /Incomplete watchlist schema/,
  );
  await assert.rejects(backupDatabase({ source, output: join(dir, 'copy.sqlite') }), /唯一约束/);
});

test('同结构应急模式继续记录和备份，片单只允许导出，异地新库保留切换后的笔记及片单', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'watchlists-compat-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = join(dir, 'source.sqlite'),
    snapshot = join(dir, 'snapshot.sqlite'),
    target = join(dir, 'recovered.sqlite');
  const seed = openDatabase(source);
  let sid;
  try {
    migrateWatchlists(seed);
    sid = storeBundle(seed, {
      subject: { id: 303, type: 2, name: '合成' },
      episodes: [],
      persons: [],
      characters: [],
    });
    insertList(
      seed,
      'local-user',
      { name: '未完', description: '', pinned: false, mascot: 'soda' },
      [sid],
      1,
    );
    seed.exec(
      "INSERT INTO bangumi_connections(user_id,bangumi_id,username,credentials,expires_at) VALUES('local-user',1,'test','offline',0)",
    );
    seed
      .prepare("INSERT INTO restore_sync VALUES('local-user',?,'old',1,?,NULL)")
      .run(sid, JSON.stringify({ type: 1 }));
  } finally {
    seed.close();
  }
  const db = openDatabase(source, { allowWatchlists: true });
  const app = await listenLoopback(
    createApp({
      db,
      client: {},
      watchlistOptions: { mode: 'off', exportOnly: true },
      backupDirectory: dir,
    }),
  );
  async function call(url, data, status = 200) {
    const r = await fetch(
      'http://127.0.0.1:' + app.address().port + '/api/me/' + url,
      data
        ? {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(data),
          }
        : {},
    );
    assert.equal(r.status, status);
    return r.json();
  }
  try {
    const caps = await call('watchlists/capabilities');
    assert.equal(caps.mode, 'off');
    assert.equal(caps.canExport, true);
    assert.equal(caps.canRestore, false);
    await call('watchlists/query', {}, 403);
    assert.equal(
      (await call('watchlists', { name: 'x', mascot: 'soda', requestId: crypto.randomUUID() }, 409))
        .code,
      'WL_READ_ONLY',
    );
    await call('backup/sync', { batch: 'old' }, 410);
    const before = await call('backup/watchlists');
    assert.equal(before.data.watchlists.length, 1);
    await call('notes', { subjectId: sid, scope: 'overall', body: '切换后新增笔记' }, 201);
    const file = await call('backup?split=1');
    assert.equal(file.version, 3);
    assert.equal(file.data.notes.length, 1);
    assert.deepEqual(file.data.watchlists[0].subjectIds, [sid]);
    assert.equal(
      (await call('backup/restore', { scope: 'all', backup: file, dryRun: true }, 409)).code,
      'WL_READ_ONLY',
    );
    let status;
    for (let i = 0; i < 100; i++) {
      status = await call('backup/status');
      if (status.lastSuccess || status.error) break;
      await new Promise((r) => setTimeout(r, 30));
    }
    assert.equal(status.error, null);
    assert.equal(status.includesWatchlists, true);
  } finally {
    app.closeAllConnections();
    await new Promise((r) => app.close(r));
    db.close();
  }
  await backupDatabase({ source, output: snapshot });
  await restoreSnapshot({ snapshot, target, protectedPath: source });
  const copy = openDatabase(target, { allowWatchlists: true });
  try {
    assert.equal(copy.prepare('SELECT body FROM note_drafts').get().body, '切换后新增笔记');
    assert.equal(copy.prepare('SELECT subject_id FROM watchlist_items').get().subject_id, sid);
    assert.equal(copy.prepare('SELECT batch FROM restore_sync').get().batch, 'old');
    assert.equal(copy.prepare('SELECT count(*) n FROM watchlist_requests').get().n, 0);
    assert.deepEqual(copy.prepare('pragma foreign_key_check').all(), []);
    assert.equal(copy.prepare('pragma integrity_check').get().integrity_check, 'ok');
  } finally {
    copy.close();
  }
});
