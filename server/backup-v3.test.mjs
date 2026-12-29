import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUIDv7, createHash } from 'node:crypto';
import { v3Fixture, serveV3 } from '../tests/watchlists-v3-fixture.mjs';
import { upsertSubject } from './catalog.mjs';
import { exportPersonal, restorePersonal } from './backup.mjs';
import { watchlistService } from './watchlists.mjs';
import { restoreParts } from './restore-parts.mjs';

async function setup(t, kind) {
  const f = v3Fixture(kind);
  const server = await serveV3(f);
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    f.close();
  });
  const api = async (path, body, status = 200) => {
    const response = await fetch(
      'http://127.0.0.1:' + server.address().port + '/api/me/' + path,
      body
        ? {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          }
        : {},
    );
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data).slice(0, 300));
    return data;
  };
  const restore = (body, status) => api('backup/restore', body, status);
  const preview = { scope: 'all', dryRun: true, backup: f.backup };
  const confirm = (plan, extra = {}) => ({
    ...preview,
    requestId: randomUUIDv7(),
    token: plan.token,
    choices: '0'.repeat(plan.conflicts.length),
    dryRun: false,
    watchlistChoices: [],
    ...extra,
  });
  const count = (table) => f.db.prepare('SELECT COUNT(*) n FROM ' + table).get().n;
  return { ...f, api, restore, preview, confirm, count };
}

test('v3 跨库恢复保留空单、片单独有作品和顺序，丢响应按原号核对，不能异文重放', async (t) => {
  const { db, preview, restore, confirm, count, api, backup } = await setup(t);
  assert.equal(backup.version, 3);
  assert.equal(backup.data.subjects.length, 2);
  assert.equal((await api('backup?split=1')).version, 2);
  assert.throws(() => restorePersonal(db, backup));
  const p = await restore(preview);
  assert.equal(p.token, p.watchlists.token);
  assert.equal(p.expiresAt, p.watchlists.expiresAt);
  assert.equal(p.localOnly, true);
  assert.deepEqual(p.sync, []);
  assert.equal(count('notes') + count('watchlists') + count('watchlist_requests'), 0);
  const body = confirm(p),
    r = await restore(body);
  assert.equal(r.notes, 1);
  assert.equal(r.watchlists.created, 2);
  assert.equal(r.pending, 0);
  assert.deepEqual(await restore(body), { ...r, replayed: true });
  assert.deepEqual(await api('watchlists/receipts', { requestId: body.requestId }), {
    ...r,
    replayed: true,
  });
  assert.equal((await restore({ ...body, choices: '0' }, 409)).code, 'WL_REQUEST_REUSED');
  assert.equal(count('collections'), 1);
  assert.equal(count('notes'), 1);
  assert.equal(count('watchlist_requests'), 1);
  const file = await api('backup?split=1');
  assert.equal(file.version, 3);
  const order = (f) =>
    f.data.watchlists
      .find((w) => w.name === '待看')
      .subjectIds.map((id) => f.data.subjects.find((s) => s.id === id).bangumi_id);
  assert.deepEqual(order(file), [303, 301]);
  assert.deepEqual(order(file), order(backup));
  assert.notEqual(file.data.subjects[0].id, backup.data.subjects[0].id);
  assert.deepEqual(file.data.watchlists.find((w) => w.name === '空片单').subjectIds, []);
  assert.deepEqual(db.prepare('pragma foreign_key_check').all(), []);
  assert.equal(db.prepare('pragma integrity_check').get().integrity_check, 'ok');
});

test('缺失片单作品需要精确授权并重做预检，禁止跳过个人依赖', async (t) => {
  const { db, preview, restore, confirm, count } = await setup(t, 'missing');
  const p = await restore(preview);
  assert.equal(p.token, null);
  assert.equal(p.watchlists.expiresAt, null);
  assert.equal(p.canConfirm, false);
  assert.equal(p.watchlists.missing[0].bangumiId, 303);
  await restore({ ...preview, skipMissing: [301] }, 409);
  const allowed = await restore({ ...preview, skipMissing: [303] });
  await restore(confirm(allowed), 409);
  const r = await restore(confirm(allowed, { skipMissing: [303] }));
  assert.equal(r.watchlists.subjectsSkipped, 1);
  assert.equal(r.watchlists.membersSkipped, 1);
  assert.equal(count('subjects'), 1);
  assert.equal(count('watchlists'), 2);
  const other = structuredClone(preview);
  other.backup.data.subjects.find((s) => s.bangumi_id === 301).bangumi_id = 901;
  assert.equal((await restore(other, 409)).code, 'WL_SUBJECT_UNAVAILABLE');
  assert.equal(db.isTransaction, false);
});
test('片单关闭时个人范围可独立恢复，不能偷带片单或静默改变范围', async (t) => {
  const { preview, restore, count, api } = await setup(t, 'off');
  await restore(preview, 409);
  await restore({ ...preview, scope: undefined }, 400);
  const personal = { ...preview, scope: 'personal' };
  await restore({ ...personal, skipMissing: [303] }, 400);
  const p = await restore(personal);
  assert.equal(p.watchlists, undefined);
  const body = {
    ...personal,
    requestId: randomUUIDv7(),
    dryRun: false,
    choices: '',
    token: p.token,
  };
  const r = await restore(body);
  assert.equal(r.scope, 'personal');
  assert.equal(r.watchlists, undefined);
  assert.equal(count('watchlists'), 0);
  assert.equal(count('notes'), 1);
  assert.equal((await api('watchlists/receipts', { requestId: body.requestId })).replayed, true);
});
test('同名只能保留或另存，不得覆盖。整份令牌不能跨入口使用', async (t) => {
  const { preview, restore, confirm, count, api, archive } = await setup(t, 'conflict');
  const p = await restore(preview);
  const [c] = p.watchlists.conflicts;
  await restore(confirm(p), 400);
  const choices = [{ sourceId: c.sourceId, action: 'copy', name: c.suggestedName }];
  await api(
    'backup/watchlists/confirm',
    {
      scope: 'watchlists',
      requestId: randomUUIDv7(),
      backup: archive,
      dryRun: false,
      choices,
      token: p.token,
    },
    409,
  );
  const r = await restore(confirm(p, { watchlistChoices: choices }));
  assert.equal(r.watchlists.copied, 1);
  assert.equal(count('watchlists'), 3);
});
test('个人写入或回执失败整笔回滚，原令牌过期、改文件、跨会话均拒绝', async (t) => {
  const { db, preview, restore, confirm, count, tick, service } = await setup(t);
  const p = await restore(preview),
    body = confirm(p);
  for (const table of ['notes', 'watchlist_requests']) {
    db.exec(
      'CREATE TEMP TRIGGER stop BEFORE INSERT ON ' +
        table +
        " BEGIN SELECT RAISE(ABORT,'injected'); END",
    );
    await restore(body, table === 'notes' ? 400 : 500);
    db.exec('DROP TRIGGER stop');
    assert.equal(count('notes') + count('watchlists') + count('watchlist_requests'), 0);
  }
  const changed = structuredClone(body);
  changed.backup.data.watchlists[0].name = '改名';
  await restore(changed, 409);
  const route = {
    op: 'all',
    write: true,
    method: 'POST',
    path: '/api/me/backup/restore',
    parts: restoreParts(),
  };
  assert.throws(() => service.handle({ userId: 'local-user', sessionId: 'other' }, route, body), {
    code: 'WL_PLAN_STALE',
  });
  tick(900001);
  assert.equal((await restore(confirm(p), 409)).code, 'WL_PLAN_STALE');
  assert.equal(count('notes') + count('watchlists') + count('watchlist_requests'), 0);
});
test('超出最终配额不写个人或回执，不能用缺失和重复引用绕过校验', async (t) => {
  const { preview, restore, confirm, count } = await setup(t, 'capacity');
  const p = await restore(preview);
  assert.equal((await restore(confirm(p), 409)).code, 'WL_LIMIT_REACHED');
  assert.equal(count('watchlists'), 99);
  assert.equal(count('notes'), 0);
  assert.equal(count('watchlist_requests'), 99);
  const refs = preview.backup.data.watchlists.find((w) => w.subjectIds.length).subjectIds;
  refs.push(refs[0]);
  await restore(preview, 400);
  refs.pop();
  refs.push('unknown');
  await restore(preview, 400);
});
test('日常待发和暂停冲突均需保留现有，强行覆盖不能留下片单', async (t) => {
  for (const kind of ['pending', 'paused']) {
    const { preview, restore, confirm, count } = await setup(t, kind);
    const p = await restore(preview);
    assert.equal(p.conflicts[0].dailyPending, true);
    assert.equal(!!p.conflicts[0].dailyPaused, kind === 'paused');
    assert.equal((await restore(confirm(p, { choices: '1' }), 409)).code, 'WL_DAILY_PENDING');
    assert.equal(count('watchlists'), 0);
    assert.equal((await restore(confirm(p))).kept, 1);
    assert.equal(count('bangumi_watched_retries'), 1);
  }
});
test('仅片单文件从专属入口恢复，不写个人。关闭导出显式省略，不向旧端返回残缺文件', async (t) => {
  const { db, api, archive, count, preview, restore } = await setup(t);
  const only = exportPersonal(db, 'local-user');
  const backup = {
    ...only,
    version: 3,
    data: {
      ...only.data,
      subjects: preview.backup.data.subjects,
      watchlists: preview.backup.data.watchlists,
    },
  };
  await restore({ ...preview, backup }, 400);
  const base = { scope: 'watchlists', backup: archive };
  const p = await api('backup/watchlists/preview', { ...base, dryRun: true });
  await api('backup/watchlists/confirm', {
    ...base,
    dryRun: false,
    choices: [],
    requestId: randomUUIDv7(),
    token: p.token,
  });
  assert.equal(count('notes') + count('collections'), 0);
  const off = watchlistService(db);
  const me = { userId: 'local-user' };
  assert.throws(() => off.handle(me, { op: 'download' }), { code: 'FEATURE_DISABLED' });
  const partial = off.handle(me, { op: 'download', split: true });
  assert.deepEqual(partial.omitted, ['watchlists']);
  assert.equal(partial.personal.version, 2);
});
test('截图分片按范围和账号隔离，成功回执可在分片释放后取回', async (t) => {
  const { api, preview, restore, confirm } = await setup(t);
  const part = { scope: 'personal', start: 0, batches: [{ note_id: 'n', images: '[]' }] };
  const { upload } = await api('backup/parts', part);
  assert.equal((await restore({ ...preview, upload }, 409)).code, 'WL_UPLOAD_EXPIRED');
  await api('backup/parts', { scope: 'personal', upload, cancel: true });
  await restore({ ...preview, scope: 'personal', upload }, 409);
  const note_id = preview.backup.data.notes[0].id;
  const active = await api('backup/parts', {
    scope: 'all',
    start: 0,
    batches: [{ note_id, images: '[]' }],
  });
  preview.backup.data.companionBatches = [{ note_id }];
  const p = await restore({ ...preview, upload: active.upload });
  const body = confirm(p, { upload: active.upload });
  const saved = await restore(body);
  assert.deepEqual(await restore(body), { ...saved, replayed: true });
  await restore({ ...body, requestId: randomUUIDv7() }, 409);
});

test('实际超过 16 MiB 时同一快照拆成 v2 和独立片单，核对下载字节，旧端明确拒绝', async (t) => {
  const { db, api, preview, restore, confirm } = await setup(t);
  await restore(confirm(await restore(preview)));
  const row = db.prepare('SELECT user_id,id FROM watchlists WHERE name=?').get('空片单');
  const add = db.prepare(
    'INSERT INTO watchlist_items(user_id,list_id,subject_id,position,added_at) VALUES(?,?,?,?,1)',
  );
  const name = '甲'.repeat(990);
  db.exec('BEGIN');
  for (let n = 1; n <= 2900; n++) {
    const sid = upsertSubject(db, { id: 50000 + n, type: 2, name, name_cn: name });
    add.run(row.user_id, row.id, sid, n);
  }
  db.exec('COMMIT');
  assert.equal((await api('backup', undefined, 413)).code, 'WL_TOO_LARGE');
  const pack = await api('backup?split=1');
  assert.equal(pack.format, 'paper-screen-split');
  assert.deepEqual(pack.omitted, []);
  assert.equal(pack.personal.data.subjects.length, 1);
  assert.equal(pack.watchlists.data.subjects.length, 2902);
  assert.equal(pack.personal.exportedAt, pack.watchlists.exportedAt);
  for (const [index, kind] of ['personal', 'watchlists'].entries()) {
    const s = JSON.stringify(pack[kind]);
    assert.deepEqual(pack.manifest.files[index], {
      kind,
      bytes: Buffer.byteLength(s),
      sha256: createHash('sha256').update(s).digest('hex'),
    });
  }
});

test('受限条目隐藏题名，必须明确跳过并重新预检，权限变化使确认失效', async (t) => {
  const { db, preview, restore, confirm, count } = await setup(t);
  db.exec('UPDATE subjects SET nsfw=1 WHERE bangumi_id=303');
  const plan = await restore(preview);
  assert.equal(plan.canConfirm, false);
  assert.equal(plan.token, null);
  assert.deepEqual(
    plan.watchlists.missing.map((s) => [s.bangumiId, s.name]),
    [[303, '']],
  );
  await restore({ ...preview, skipMissing: [301] }, 409);
  const skip = { skipMissing: [303] };
  const allowed = await restore({ ...preview, ...skip });
  db.exec('UPDATE subjects SET nsfw=0 WHERE bangumi_id=303');
  await restore(confirm(allowed, skip), 409);
  assert.equal(count('notes') + count('watchlists') + count('watchlist_requests'), 0);
  db.exec('UPDATE subjects SET nsfw=1 WHERE bangumi_id=303');
  const r = await restore(confirm(await restore({ ...preview, ...skip }), skip));
  assert.equal(r.watchlists.membersSkipped, 1);
  assert.equal(count('watchlist_items'), 1);
  assert.equal(count('notes'), 1);
  assert.equal(
    db
      .prepare(
        'SELECT COUNT(*) n FROM watchlist_items i JOIN subjects s ON s.id=i.subject_id WHERE s.nsfw=1',
      )
      .get().n,
    0,
  );
});
test('单独恢复片单时跳过受限作品只移除传入关联，不改变个人数据', async (t) => {
  const { db, api, archive, count } = await setup(t);
  db.exec('UPDATE subjects SET nsfw=1 WHERE bangumi_id=301');
  const base = { scope: 'watchlists', backup: archive, dryRun: true };
  const plan = await api('backup/watchlists/preview', base);
  assert.equal(plan.canConfirm, false);
  assert.deepEqual(
    plan.missing.map((s) => [s.bangumiId, s.name]),
    [[301, '']],
  );
  const body = { ...base, skipMissing: [301] };
  const allowed = await api('backup/watchlists/preview', body);
  const r = await api('backup/watchlists/confirm', {
    ...body,
    dryRun: false,
    token: allowed.token,
    requestId: randomUUIDv7(),
    choices: [],
  });
  assert.equal(r.membersSkipped, 1);
  assert.equal(count('watchlist_items'), 1);
  assert.equal(count('notes') + count('collections'), 0);
  assert.equal(
    db
      .prepare('SELECT bangumi_id FROM watchlist_items i JOIN subjects s ON s.id=i.subject_id')
      .get().bangumi_id,
    303,
  );
});
