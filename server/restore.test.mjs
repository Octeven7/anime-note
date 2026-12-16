import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from './database.mjs';
import { exportPersonal } from './backup.mjs';
import { restoreUpload, restoreQueue } from './restore.mjs';
import { storeBundle } from './catalog.mjs';
import {
  LOCAL_USER_ID as user,
  setCollection,
  setEpisode,
  createNote,
  getNote,
  saveDraft,
  addRating,
  ratingHistory,
} from './personal.mjs';

function fixture(t) {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const sid = storeBundle(db, {
    subject: { id: 10, type: 2, name: '测试' },
    episodes: [{ id: 2, sort: 1, type: 0 }],
    characters: [],
    persons: [],
  });
  const ep = 'bgm-episode-2';
  const n = createNote(db, user, { subjectId: sid, scope: 'overall', body: '旧版' });
  setCollection(db, user, sid, { status: 'wish' });
  setEpisode(db, user, sid, ep, { watched: true });
  addRating(db, user, sid, { score: 7 });
  const backup = exportPersonal(db, user);
  saveDraft(db, user, n.id, { expectedVersion: n.version, body: '新版' });
  setCollection(db, user, sid, { status: 'done' });
  setEpisode(db, user, sid, ep, { watched: false });
  addRating(db, user, sid, { score: 9 });
  const upload = (args = {}, link = null) =>
    restoreUpload(db, user, true, { backup, dryRun: true, ...args }, link);
  return { db, n, sid, ep, backup, upload };
}
test('批量覆盖与保留、混合选择、过期预检、未确认回滚', (t) => {
  const { db, n, sid, upload } = fixture(t);
  const before = exportPersonal(db, user).data;
  const { token, conflicts } = upload();
  assert.deepEqual(
    conflicts.map((x) => x.kind),
    ['笔记', '收藏', '进度', '当前评分'],
  );
  const apply = (choices) => upload({ dryRun: false, token, choices });
  assert.throws(() => apply('11'), { status: 409 });
  assert.throws(() => apply('11110'), { status: 409 });
  assert.deepEqual(exportPersonal(db, user).data, before);
  apply('0000');
  assert.deepEqual(exportPersonal(db, user).data, before);
  apply('1010');
  assert.equal(getNote(db, user, n.id).draft.body, '旧版');
  assert.equal(ratingHistory(db, user, sid).current.score, 9);
  assert.equal(exportPersonal(db, user).data.progress[0].watched, 1);
  assert.throws(() => apply('1111'), { status: 409 });
  const next = upload();
  upload({ dryRun: false, token: next.token, choices: '11' });
  assert.equal(ratingHistory(db, user, sid).current.score, 7);
  assert.deepEqual(upload().conflicts, []);
});
test('按账号开关创建可恢复任务，只有读回通过才计成功', async (t) => {
  const { db, sid, ep, upload } = fixture(t);
  db.prepare(
    "INSERT INTO bangumi_connections(user_id,bangumi_id,username,credentials,expires_at,sync_watched,sync_rating,sync_collection) VALUES(?,42,'test','opaque',0,1,1,1)",
  ).run(user);
  const link = { bangumiId: 42, syncWatched: true, syncRating: true, syncCollection: true };
  const { token } = upload({}, link);
  const options = { dryRun: false, token, choices: '1111' };
  assert.throws(() => upload(options, null), { status: 409 });
  assert.equal(upload(options, link).pending, 1);
  const jobs = [];
  const queue = restoreQueue(db, {
    async syncRestored(...args) {
      jobs.push(args);
      if (jobs.length === 1) throw new Error('bad readback');
    },
  });
  t.after(() => queue.close());
  queue.start();
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(jobs, [
    [
      user,
      sid,
      42,
      { collection: 'wish', episodes: [ep], rating: ratingHistory(db, user, sid).current.id },
    ],
  ]);
  assert.equal(queue.status(user).confirmed, 0);
  assert.equal(queue.status(user).errors.length, 1);
  assert.equal(queue.status('other').total, 0);
  assert.throws(() => queue.retry('other', queue.status(user).batch), { status: 409 });
  queue.retry(user, queue.status(user).batch);
  assert.equal(queue.status(user).pending, 1);
  await new Promise((r) => setTimeout(r, 800));
  assert.equal(queue.status(user).confirmed, 1);
});
