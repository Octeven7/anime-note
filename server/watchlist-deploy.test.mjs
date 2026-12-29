import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUIDv7 } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { openDatabase, migrateWatchlists } from './database.mjs';
import { watchlistService, watchlistRoute } from './watchlists.mjs';
import { watchlistOptions } from './watchlist-config.mjs';
const options = { WATCHLIST_MODE: 'enabled', WATCHLIST_DB_MAX_MIB: '128' };
const me = { userId: 'local-user' };
const create = (s, id = randomUUIDv7()) =>
  s.handle(me, watchlistRoute('POST', '/api/me/watchlists'), {
    requestId: id,
    name: '迁移验证',
    mascot: 'soda',
    subjectIds: [],
  });
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'lists-deploy-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 4 }));
  const files = ['source', 'snapshot', 'target'].map((f) => join(dir, f + '.sqlite'));
  const db = openDatabase(files[0]);
  db.exec("UPDATE users SET display_name='原有资料' WHERE id='local-user'");
  db.close();
  return files;
}
function migrate(files) {
  return spawnSync(
    process.execPath,
    [join(import.meta.dirname, 'migrate-watchlists.mjs'), '--offline', ...files],
    { encoding: 'utf8', windowsHide: true, timeout: 30000 },
  );
}
test('片单迁移仅生成新库，拒绝活跃库与重复覆盖，旧库和快照保留', (t) => {
  const files = fixture(t);
  const active = openDatabase(files[0]);
  try {
    assert.notEqual(migrate(files).status, 0);
  } finally {
    active.close();
  }
  const run = migrate(files);
  assert.equal(run.status, 0, run.stderr);
  assert.notEqual(migrate(files).status, 0);
  for (const [i, file] of files.entries()) {
    const db = openDatabase(file, { allowWatchlists: true });
    try {
      assert.equal(
        db.prepare('SELECT MAX(version) v FROM schema_migrations').get().v,
        i === 2 ? 37 : 36,
      );
      assert.equal(
        db.prepare("SELECT display_name n FROM users WHERE id='local-user'").get().n,
        '原有资料',
      );
    } finally {
      db.close();
    }
  }
});
test('正式开关要求完整结构及预算，停写可读，重开后只执行一次', (t) => {
  const [file] = fixture(t);
  const db = openDatabase(file);
  try {
    assert.throws(() => watchlistOptions(db, options));
    migrateWatchlists(db);
    for (const bad of [
      { WATCHLIST_MODE: 'typo' },
      { WATCHLIST_MODE: 'enabled' },
      { ...options, WATCHLIST_DB_MAX_MIB: '4e4' },
      { ...options, WATCHLIST_DB_MAX_MIB: '0' },
    ])
      assert.throws(() => watchlistOptions(db, bad));
    db.exec('CREATE TABLE large_fixture AS SELECT zeroblob(1048576) AS content');
    assert.throws(
      () => watchlistOptions(db, { ...options, WATCHLIST_DB_MAX_MIB: '1' }),
      /capacity/,
    );
    const service = (env) => watchlistService(db, watchlistOptions(db, env));
    const id = randomUUIDv7();
    const saved = create(service(options), id);
    for (const env of [{}, { WATCHLIST_MODE: 'readOnly' }]) {
      const s = service(env);
      assert.throws(() => create(s), { code: 'WL_READ_ONLY' });
      assert.equal(s.handle(me, { op: 'capabilities' }).mode, env.WATCHLIST_MODE ?? 'off');
    }
    assert.equal(create(service(options), id).replayed, true);
    assert.equal(db.prepare('SELECT id FROM watchlists').get().id, saved.affected[0].listId);
  } finally {
    db.close();
  }
});
test('关停期间分批清除逾期片单，保留仍可撤销的记录', (t) => {
  const [file] = fixture(t);
  const db = openDatabase(file);
  try {
    migrateWatchlists(db);
    const insert = db.prepare(
      "INSERT INTO watchlists VALUES('local-user',?,?,?,'','soda',0,1,1,2,?)",
    );
    for (let i = 0; i < 60; i++) insert.run('l' + i, 'n' + i, 'n' + i, 5);
    insert.run('kept', 'k', 'k', Date.now());
    const s = watchlistService(db, watchlistOptions(db, {}));
    s.cleanup();
    assert.deepEqual(
      db
        .prepare('SELECT id FROM watchlists')
        .all()
        .map((r) => r.id),
      ['kept'],
    );
  } finally {
    db.close();
  }
});
