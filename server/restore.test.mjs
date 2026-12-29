import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from './database.mjs';
import { exportPersonal } from './backup.mjs';
import { restoreUpload } from './restore.mjs';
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
  const upload = (args = {}) => restoreUpload(db, user, true, { backup, dryRun: true, ...args });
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
function bound(t) {
  const f = fixture(t);
  f.db
    .prepare(
      "INSERT INTO bangumi_connections(user_id,bangumi_id,username,credentials,expires_at,sync_watched,sync_rating,sync_collection) VALUES(?,42,'test','opaque',0,1,1,1)",
    )
    .run(user);
  const history = () => f.db.prepare('SELECT * FROM restore_sync').all();
  return { ...f, history };
}

test('恢复收藏、进度、评分和笔记只写站内，开启三项同步也不产生任务', (t) => {
  const { db, upload, history, sid, n } = bound(t);
  const settings = () => db.prepare('SELECT * FROM bangumi_connections').all();
  const before = settings();
  const plan = upload({});
  const result = upload({ dryRun: false, token: plan.token, choices: '1111' });
  assert.equal(result.pending, 0);
  assert.equal(plan.localOnly, true);
  assert.equal(result.localOnly, true);
  assert.deepEqual(plan.sync, []);
  assert.equal(plan.syncCount, 0);
  assert.deepEqual(history(), []);
  assert.deepEqual(settings(), before);
  assert.equal(getNote(db, user, n.id).draft.body, '旧版');
  const data = exportPersonal(db, user).data;
  assert.equal(data.collections[0].status, 'wish');
  assert.equal(data.progress[0].watched, 1);
  assert.equal(ratingHistory(db, user, sid).current.score, 7);
  const duplicate = upload({});
  assert.deepEqual(duplicate.conflicts, []);
  assert.equal(upload({ dryRun: false, token: duplicate.token, choices: '' }).pending, 0);
  assert.deepEqual(history(), []);
  for (const table of [
    'bangumi_collection_jobs',
    'bangumi_watched_retries',
    'bangumi_rating_retries',
  ])
    assert.equal(db.prepare('SELECT count(*) n FROM ' + table).get().n, 0);
});

for (const previous of [null, '读回未确认', 'ok']) {
  test('旧恢复批次原样保留且不阻止恢复，状态 ' + (previous ?? '待处理'), (t) => {
    const { db, upload, sid, history } = bound(t);
    db.prepare("INSERT INTO restore_sync VALUES(?,?,'previous',42,'{}',?)").run(
      user,
      sid,
      previous,
    );
    const before = history();
    const { token } = upload({});
    assert.deepEqual(history(), before);
    const result = upload({ dryRun: false, token, choices: '1111' });
    assert.equal(result.pending, 0);
    assert.deepEqual(history(), before);
  });
}

test('不能借排队中的日常收藏任务发送恢复值，冲突回滚后可保留现有收藏', (t) => {
  const { db, upload, sid } = bound(t);
  const before = exportPersonal(db, user).data;
  const { token } = upload({});
  db.prepare(
    "INSERT INTO bangumi_collection_jobs(user_id,subject_id,request_id,retry_at) VALUES(?,?,'daily',1)",
  ).run(user, sid);
  assert.throws(() => upload({ dryRun: false, token, choices: '1111' }), { status: 409 });
  assert.deepEqual(exportPersonal(db, user).data, before);
  const next = upload({});
  assert.equal(upload({ dryRun: false, token: next.token, choices: '1011' }).pending, 0);
  assert.equal(exportPersonal(db, user).data.collections[0].status, 'done');
  assert.equal(
    db.prepare('SELECT request_id FROM bangumi_collection_jobs').get().request_id,
    'daily',
  );
});

test('旧调用者携带连接信息仍执行独立预检和确认，不复用 v3 事务或外发', (t) => {
  const { db, backup } = fixture(t);
  const run = (body) => restoreUpload(db, user, true, { backup, ...body }, { bangumiId: 42 });
  const plan = run({ dryRun: true });
  assert.equal(plan.localOnly, true);
  assert.equal(plan.conflicts.length, 4);
  assert.deepEqual(plan.sync, []);
  const result = run({ dryRun: false, choices: '0000', token: plan.token });
  assert.equal(result.pending, 0);
  assert.equal(db.isTransaction, false);
});
