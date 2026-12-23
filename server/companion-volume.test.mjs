import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { openDatabase } from './database.mjs';
import { createApp } from './app.mjs';
import { storeBundle } from './catalog.mjs';
import { companionImages, importCompanion } from './companion.mjs';
import { exportPersonal, restorePersonal } from './backup.mjs';
import { LOCAL_USER_ID } from './personal.mjs';
import { restoreParts } from './restore-parts.mjs';

test('RISK-17 同账号不同会话不可接续，闲置 15 分钟释放暂存', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const parts = restoreParts();
  const me = { userId: 'alice', sessionId: 'one' };
  const start = () =>
    parts.receive(me, { start: 0, batches: [{ note_id: 'first', images: '[]' }] }).upload;
  const upload = start();
  const next = { upload, start: 1, batches: [{ note_id: 'second', images: '[]' }] };
  assert.throws(() => parts.receive({ ...me, sessionId: 'two' }, next), { status: 409 });
  for (let i = 1; i < 16; i++) start();
  assert.throws(start, { status: 503 });
  t.mock.timers.tick(14 * 60_000);
  assert.equal(parts.receive(me, next).next, 2);
  t.mock.timers.tick(60_000);
  assert.ok(start());
  t.mock.timers.tick(14 * 60_000);
  assert.throws(() => parts.receive(me, { upload, cancel: true }), { status: 409 });
  parts.close();
});

test('CAP-02 超限整批拒绝，25 张大图经 HTTP 导入，第二批后大备份离线恢复不串图', async (t) => {
  const db = openDatabase(':memory:');
  const restored = openDatabase(':memory:');
  const api = createApp({ db, client: {} });
  api.listen(0, '127.0.0.1');
  await once(api, 'listening');
  t.after(async () => {
    api.closeAllConnections();
    await new Promise((done) => api.close(done));
    db.close();
    restored.close();
  });
  const subjectId = storeBundle(db, {
    subject: { id: 1, type: 2, name: '合成片源' },
    episodes: [{ id: 2, sort: 1, type: 0 }],
    characters: [],
    persons: [],
  });
  const send = async (path, payload) => {
    const res = await fetch('http://127.0.0.1:' + api.address().port + '/api/me/' + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      redirect: 'error',
    });
    return { status: res.status, body: await res.json() };
  };
  // Format and size fixtures. Decoding and image identity are checked with real frames in the browser suite.
  const rows = Array.from({ length: 25 }, (_, i) => ({
    seconds: i === 24 ? 359999 : i,
    text: String(i).padEnd(1000, '字'),
    image: ('data:image/jpeg;base64,/9j/' + i).padEnd(512000, 'a'),
  }));
  const batch = { id: crypto.randomUUID(), subjectId, episodeId: 'bgm-episode-2', rows };
  for (const invalid of [
    [],
    Array(26).fill({ seconds: 0, text: '' }),
    [{ ...rows[0], seconds: 360000 }],
    [{ ...rows[0], image: rows[0].image + 'a' }],
    [{ ...rows[0], text: rows[0].text + '字' }],
  ]) {
    assert.equal((await send('companion', { ...batch, rows: invalid })).status, 400);
  }
  const count = (database) => database.prepare('SELECT count(*) n FROM notes').get().n;
  assert.equal(count(db), 0);
  const first = await send('companion', batch);
  assert.equal(first.status, 201);
  assert.equal(first.body.draft.scenes.length, 25);
  assert.equal(first.body.draft.scenes.at(-1).time, '99:59:59');
  const other = { ...batch, id: crypto.randomUUID(), rows: rows.slice(0, 12) };
  const second = await send('companion', other);
  assert.equal(second.status, 201);
  assert.notEqual(first.body.id, second.body.id);
  const backup = exportPersonal(db, LOCAL_USER_ID);
  assert.ok(Buffer.byteLength(JSON.stringify(backup)) > 17 * 1024 * 1024);
  // A single oversized request must still be rejected, even with staged imports.
  const preview = await send('backup/restore', { backup, dryRun: true });
  assert.equal(preview.status, 413);
  assert.equal(count(db), 2);
  restorePersonal(restored, backup, { userId: LOCAL_USER_ID });
  for (const [input, id] of [
    [batch, first.body.id],
    [other, second.body.id],
  ]) {
    const replay = importCompanion(restored, LOCAL_USER_ID, input);
    assert.equal(replay.id, id);
    const images = companionImages(restored, LOCAL_USER_ID, id);
    assert.equal(images.length, input.rows.length);
    for (const [i, row] of input.rows.entries()) {
      assert.equal(images[i].sceneId, replay.draft.scenes[i].sceneId);
      assert.ok(images[i].image === row.image);
      assert.equal(replay.draft.scenes[i].text, row.text);
    }
  }
  assert.equal(count(restored), 2);
});

test('RISK-17 分批预检拒绝缺图、错序和篡改，取消或提交后不可复用', async (t) => {
  const db = openDatabase(':memory:');
  const api = createApp({ db, client: {} });
  api.listen(0, '127.0.0.1');
  await once(api, 'listening');
  t.after(async () => {
    api.closeAllConnections();
    await new Promise((done) => api.close(done));
    db.close();
  });
  async function send(path, body, status = 200) {
    const res = await fetch('http://127.0.0.1:' + api.address().port + '/api/me/backup/' + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const result = await res.json();
    assert.equal(res.status, status, result.error);
    return result;
  }
  const src = openDatabase(':memory:');
  t.after(() => src.close());
  const subjectId = storeBundle(src, {
    subject: { id: 1, type: 2, name: '合成片源' },
    episodes: [{ id: 2, sort: 1, type: 0 }],
    characters: [],
    persons: [],
  });
  for (const seconds of [1, 2])
    importCompanion(src, LOCAL_USER_ID, {
      id: crypto.randomUUID(),
      subjectId,
      episodeId: 'bgm-episode-2',
      rows: [{ seconds, text: '第' + seconds + '帧', image: 'data:image/jpeg;base64,/9j/2Q==' }],
    });
  const backup = exportPersonal(src, LOCAL_USER_ID);
  const batches = backup.data.companionBatches;
  backup.data.companionBatches = batches.map(({ note_id }) => ({ note_id }));
  const begin = () => send('parts', { start: 0, batches: [batches[0]] });
  const { upload } = await begin();
  const dry = { backup, upload, dryRun: true };
  await send('restore', dry, 409);
  await send('parts', { upload, start: 0, batches: [batches[1]] }, 409);
  await send('parts', { upload, start: 2, batches: [batches[1]] }, 409);
  await send('parts', { upload, start: 1, batches: [batches[1]] });
  backup.data.companionBatches.reverse();
  await send('restore', dry, 409);
  backup.data.companionBatches.reverse();
  const plan = await send('restore', dry);
  assert.equal(plan.notes, 2);
  await send('parts', { upload, start: 2, batches: [{ note_id: 'extra', images: '[]' }] }, 409);
  assert.deepEqual(exportPersonal(db, LOCAL_USER_ID).data.notes, []);
  const apply = { ...dry, dryRun: false, token: plan.token, choices: '' };
  backup.data.drafts[0].body = '预检后被改动';
  await send('restore', apply, 409);
  backup.data.drafts[0].body = '';
  assert.deepEqual(exportPersonal(db, LOCAL_USER_ID).data.notes, []);
  await send('parts', { upload, cancel: true });
  await send('restore', dry, 409);
  const next = await begin();
  await send('parts', {
    upload: next.upload,
    start: 1,
    batches: [{ ...batches[1], images: '[{}]' }],
  });
  await send('restore', { ...dry, upload: next.upload }, 400);
  assert.deepEqual(exportPersonal(db, LOCAL_USER_ID).data.notes, []);
  await send('parts', { upload: next.upload, cancel: true });
  const last = await send('parts', { start: 0, batches });
  const preview = await send('restore', { ...dry, upload: last.upload });
  await send('restore', { ...apply, upload: last.upload }, 409);
  await send('restore', { ...apply, token: preview.token, upload: last.upload });
  await send('restore', { ...dry, upload: last.upload }, 409);
  assert.deepEqual(exportPersonal(db, LOCAL_USER_ID).data.companionBatches, batches);
});
