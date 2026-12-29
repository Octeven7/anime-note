import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUIDv7 } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { listenLoopback } from '../tests/loopback.mjs';
import { v3Fixture } from '../tests/watchlists-v3-fixture.mjs';
import { createApp } from './app.mjs';
import { storeBundle } from './catalog.mjs';
import { migrateWatchlists, openDatabase } from './database.mjs';
import { restoreParts } from './restore-parts.mjs';
import { insertList } from './watchlist-writes.mjs';
import { watchlistService } from './watchlists.mjs';

const me = { userId: 'local-user', sessionId: 'fixture' };
const emergency = { mode: 'off', exportOnly: true };
async function temp(t, close) {
  const dir = await mkdtemp(join(tmpdir(), 'wl-personal-'));
  t.after(() => {
    close?.();
    return rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  return dir;
}

test('管理和目录命令兼容 v36、完整 v37，拒绝残缺结构，旧库不升级', async (t) => {
  const dir = await temp(t);
  const file = join(dir, 'test.sqlite');
  const path = join(dir, 'catalog.jsonlines');
  await writeFile(path, JSON.stringify({ id: 301, type: 2, name: '合成条目' }));
  function cli(name, args, expected = 0) {
    const r = spawnSync(
      process.execPath,
      [fileURLToPath(new URL('./' + name + '.mjs', import.meta.url)), ...args],
      {
        cwd: dir,
        windowsHide: true,
        timeout: 20000,
        encoding: 'utf8',
        env: {
          SystemRoot: process.env.SystemRoot,
          TEMP: dir,
          TMP: dir,
          DATABASE_PATH: file,
          APP_MODE: 'local',
        },
      },
    );
    assert.equal(r.status, expected, r.error?.message ?? r.stderr);
    return r;
  }
  const db = openDatabase(file);
  try {
    cli('verify', []);
    assert.equal(db.prepare('select max(version) v from schema_migrations').get().v, 36);
    migrateWatchlists(db);
    insertList(
      db,
      me.userId,
      { name: '保留', mascot: 'soda', description: '', pinned: false },
      [],
      1,
    );
    const list = () => db.prepare('select * from watchlists').all();
    const before = list();
    // Empty catalog, so neither job needs a network connection.
    cli('catalog-detail-sync-cli', ['--limit=1', '--workers=1', '--interval-ms=1100']);
    cli('catalog-sync-cli', ['metadata', '--limit=1']);
    cli('auth-cli', ['invite', 'issue', '--days', '7']);
    cli('auth-cli', ['sessions', 'revoke', me.userId]);
    cli('import', ['archive', path]);
    cli('verify', []);
    assert.equal(
      db.prepare('SELECT name FROM subjects WHERE bangumi_id=301').get().name,
      '合成条目',
    );
    assert.deepEqual(list(), before);
    db.exec('DROP INDEX wl_name');
    assert.match(cli('verify', [], 1).stderr, /Incomplete watchlist schema/);
    assert.deepEqual(list(), before);
  } finally {
    db.close();
  }
});

async function fixture(t) {
  let db;
  const dir = await temp(t, () => db?.close());
  const file = join(dir, 'target.sqlite');
  const source = v3Fixture();
  const backup = source.backup;
  source.close();
  const seed = openDatabase(file);
  try {
    migrateWatchlists(seed);
    const sid = storeBundle(seed, {
      subject: { id: 301, type: 2, name: '原有作品' },
      episodes: [],
      characters: [],
      persons: [],
    });
    insertList(
      seed,
      me.userId,
      { name: '目标原单', description: '不应变化', mascot: 'matcha', pinned: true },
      [sid],
      1,
    );
    seed.exec("INSERT INTO users(id,display_name,created_at) VALUES('other','other','now')");
  } finally {
    seed.close();
  }
  db = openDatabase(file, { allowWatchlists: true });
  const lists = () =>
    ['watchlists', 'watchlist_items'].map((table) => db.prepare('SELECT * FROM ' + table).all());
  const count = (table) => db.prepare('SELECT count(*) n FROM ' + table).get().n;
  const preview = { scope: 'personal', backup, dryRun: true };
  const confirm = (p) => ({
    ...preview,
    dryRun: false,
    requestId: randomUUIDv7(),
    token: p.token,
    choices: '0'.repeat(p.conflicts.length),
  });
  return { db, file, lists, count, preview, confirm };
}

test('应急文件库通过网页接口仅恢复个人，回执失败全回滚，重试不重写且不外发', async (t) => {
  const { db, lists, count, preview, confirm } = await fixture(t);
  const before = lists();
  const app = await listenLoopback(createApp({ db, client: {}, watchlistOptions: emergency }));
  const call = async (path, body, status = 200) => {
    const r = await fetch('http://127.0.0.1:' + app.address().port + '/api/me/' + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await r.json();
    assert.equal(r.status, status, JSON.stringify(data).slice(0, 100));
    return data;
  };
  const restore = (body, status) => call('backup/restore', body, status);
  try {
    const p = await restore(preview);
    assert.equal(p.canConfirm, true);
    assert.equal(p.localOnly, true);
    assert.equal(p.syncCount, 0);
    assert.equal(count('notes') + count('watchlist_requests'), 0);
    const body = confirm(p);
    await restore({ ...preview, scope: 'all' }, 409);
    await restore({ ...body, scope: 'all', watchlistChoices: [] }, 409);
    await call('watchlists', { name: '不能新建', mascot: 'soda', requestId: randomUUIDv7() }, 409);
    db.exec(
      "CREATE TEMP TRIGGER stop BEFORE INSERT ON watchlist_requests BEGIN SELECT RAISE(ABORT,'fixture'); END",
    );
    await restore(body, 500);
    db.exec('DROP TRIGGER stop');
    assert.equal(count('notes') + count('collections') + count('watchlist_requests'), 0);
    assert.deepEqual(lists(), before);
    const result = await restore(body);
    assert.equal(result.notes, 1);
    assert.equal(result.scope, 'personal');
    assert.equal(result.pending, 0);
    assert.equal(result.watchlists, undefined);
    assert.deepEqual(await restore(body), { ...result, replayed: true });
    assert.deepEqual(await call('watchlists/receipts', { requestId: body.requestId }), {
      ...result,
      replayed: true,
    });
    assert.equal(count('watchlist_requests'), 1);
    assert.equal(count('notes'), 1);
    assert.equal(count('subjects'), 1);
    assert.equal(count('collections'), 1);
    for (const table of [
      'restore_sync',
      'bangumi_writes',
      'bangumi_watched_retries',
      'bangumi_collection_jobs',
      'bangumi_rating_retries',
    ])
      assert.equal(count(table), 0);
    assert.deepEqual(lists(), before);
    assert.deepEqual(db.prepare('pragma foreign_key_check').all(), []);
  } finally {
    app.closeAllConnections();
    await new Promise((r) => app.close(r));
  }
});

test('应急个人恢复绑定账号会话，封锁与额度限制生效，拒绝其他范围和失效预检', async (t) => {
  const { db, lists, count, preview, confirm } = await fixture(t);
  const before = lists();
  const parts = restoreParts();
  t.after(() => parts.close());
  const run = (service, body, who = me) =>
    service.handle(
      who,
      {
        op: body.scope,
        method: 'POST',
        path: '/api/me/backup/restore',
        write: !body.dryRun,
        parts,
      },
      body,
    );
  const service = watchlistService(db, emergency);
  const plan = run(service, preview);
  const write = confirm(plan);
  const policy = { perMinute: 1, globalPerMinute: 10, maxBytes: 100000000 };
  for (const who of [
    { ...me, sessionId: 'different' },
    { userId: 'other', sessionId: 'fixture' },
  ])
    assert.throws(() => run(service, write, who), { code: 'WL_PLAN_STALE' });
  assert.throws(() => run(watchlistService(db, { ...emergency, sealed: true }), write), {
    code: 'FEATURE_DISABLED',
  });
  assert.throws(() => run(watchlistService(db, { ...emergency, policy: {} }), write), {
    code: 'WL_READ_ONLY',
  });
  assert.throws(
    () => run(watchlistService(db, { ...emergency, policy: { ...policy, maxBytes: 1 } }), write),
    { code: 'WL_STORAGE_UNAVAILABLE' },
  );
  assert.equal(count('notes') + count('watchlist_requests'), 0);
  assert.equal(run(service, write).notes, 1);
  const restricted = watchlistService(db, { mode: 'readOnly', policy });
  const second = confirm(run(restricted, preview));
  assert.throws(() => run(restricted, second), { code: 'RATE_LIMITED' });
  assert.equal(run(restricted, write).replayed, true);
  assert.equal(count('watchlist_requests'), 1);
  assert.deepEqual(lists(), before);
  db.exec('DROP INDEX wl_name');
  assert.throws(() => run(service, second), { code: 'WL_UNSUPPORTED' });
});
