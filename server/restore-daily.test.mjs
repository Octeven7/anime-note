import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from './database.mjs';
import { storeBundle } from './catalog.mjs';
import { restoreUpload } from './restore.mjs';
import { exportPersonal, restorePersonal } from './backup.mjs';
import { bangumiConnectionService } from './bangumi-connection.mjs';
import {
  LOCAL_USER_ID as user,
  addRating,
  createNote,
  getNote,
  publishNote,
  setCollection,
  setEpisode,
} from './personal.mjs';

const blocked = { status: 409, code: 'WL_DAILY_PENDING' };
async function scenario(t, extras = false, reject = () => false) {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const sid = storeBundle(db, {
    subject: { id: 1, type: 2, name: '测试' },
    episodes: [
      { id: 70, sort: 1, type: 0 },
      ...(extras
        ? [
            { id: 71, sort: 1, type: 1 },
            { id: 72, sort: 2, type: 1 },
          ]
        : []),
    ],
    characters: [],
    persons: [],
  });
  const ep = 'bgm-episode-70';
  const results = [];
  const seen = new Set();
  const creates = [],
    patches = [];
  let remote = null,
    reads = 0,
    hold = 0;
  const entered = Promise.withResolvers(),
    resume = Promise.withResolvers();
  const service = bangumiConnectionService(db, {
    origin: 'https://notes.example.com',
    onDelivery: (kind, ok) => results.push([kind, ok]),
    clientId: 'test',
    clientSecret: 'test',
    encryptionKey: 'ad'.repeat(32),
    fetchImpl: async (url, opts) => {
      if (url.endsWith('/access_token'))
        return Response.json({ access_token: 'demo', expires_in: 3600 });
      if (url.endsWith('/v0/me')) return Response.json({ id: 42, username: 'demo' });
      if (opts.method === 'POST') {
        remote = JSON.parse(opts.body);
        creates.push(remote.type);
        return new Response(null, { status: 200 });
      }
      if (opts.method === 'PATCH') {
        if (!remote) return new Response(null, { status: url.endsWith('/episodes') ? 400 : 404 });
        const changes = JSON.parse(opts.body);
        if (reject(changes)) return new Response(null, { status: 400 });
        for (const id of changes.episode_id ?? []) seen.add(id);
        patches.push(changes);
        if (!url.endsWith('/episodes')) Object.assign(remote, changes);
        return new Response(null, { status: 204 });
      }
      if (url.includes('/episodes?'))
        return Response.json({
          total: seen.size,
          data: [...seen].map((id) => ({ episode: { id }, type: 2 })),
        });
      if (++reads === hold) {
        entered.resolve();
        await resume.promise;
      }
      return remote ? Response.json(remote) : new Response(null, { status: 404 });
    },
  });
  const state = new URL(service.start(user, 'session').url).searchParams.get('state');
  await service.callback(user, 'session', new URLSearchParams({ state, code: 'test' }), () => {});
  service.setPreferences(user, { syncCollection: true, syncWatched: true, syncRating: true });
  setCollection(db, user, sid, { status: 'wish' });
  const backup = exportPersonal(db, user);
  setCollection(db, user, sid, { status: 'done' });
  const preview = () => restoreUpload(db, user, true, { backup, dryRun: true });
  const apply = (plan, choices = '1') =>
    restoreUpload(db, user, true, { backup, dryRun: false, token: plan.token, choices });
  function queue(kind) {
    if (kind === 'collection') {
      service.queueCollection(user, sid);
      return () => service.deliverCollections();
    }
    if (kind === 'review') {
      const note = createNote(db, user, { scope: 'overall', subjectId: sid, body: '站内总评' });
      publishNote(db, user, note.id, { expectedVersion: note.version });
      service.queueReview(user, note.id, {
        publishedRevisionId: getNote(db, user, note.id).published.id,
      });
      return () => service.deliverWrites();
    }
    if (kind === 'watched' || kind === 'paused') {
      setEpisode(db, user, sid, ep, { watched: true });
      db.prepare(
        "INSERT INTO bangumi_watched_retries(user_id,episode_id,request_id,retry_at) VALUES(?,?,'a',?)",
      ).run(user, ep, kind === 'paused' ? null : 0);
      return () => service.retryDueWatched();
    }
    const current = addRating(db, user, sid, { score: 9 }).current;
    if (kind === 'retry') {
      db.prepare(
        'INSERT INTO bangumi_rating_retries(user_id,subject_id,rating_id,retry_at) VALUES(?,?,?,0)',
      ).run(user, sid, current.id);
      return () => service.retryDueRating();
    }
    if (kind === 'direct') return () => service.syncRating(user, sid, current.id);
    if (kind === 'manual') return () => service.syncRating(user, sid, current.id, { manual: true });
    service.queueRating(user, sid, current.id, kind === 'queued-manual');
    return () => service.deliverWrites();
  }
  return {
    db,
    sid,
    ep,
    backup,
    preview,
    apply,
    queue,
    results,
    remote: () => remote,
    creates,
    patches,
    service,
    pause: (n) => {
      hold = n;
    },
    entered: entered.promise,
    release: () => resume.resolve(),
  };
}
for (const kind of ['collection', 'rating', 'queued-manual', 'review', 'retry', 'watched']) {
  test(
    '恢复拒绝借用已排队或在途的日常任务，保留后仍能投递原值 ' + kind,
    { timeout: 5000 },
    async (t) => {
      const { db, queue, preview, apply, creates, patches, pause, entered, release } =
        await scenario(t);
      const send = queue(kind);
      const plan = preview();
      const before = exportPersonal(db, user).data;
      assert.throws(() => apply(plan), blocked);
      assert.deepEqual(exportPersonal(db, user).data, before);
      assert.equal(plan.conflicts.length, 1);
      assert.equal(plan.conflicts[0].dailyPending, true);
      assert.equal(plan.conflicts[0].dailyPaused, undefined);
      pause(kind === 'review' ? 2 : 1);
      const inFlight = send();
      try {
        await entered;
        assert.throws(() => apply(plan), blocked);
        assert.equal(apply(plan, '0').pending, 0);
        assert.deepEqual(creates, []);
      } finally {
        release();
        await inFlight;
      }
      assert.deepEqual(creates, [2]);
      if (kind === 'review') assert.equal(patches[0].comment, '站内总评');
      if (kind === 'watched') assert.deepEqual(patches[0].episode_id, [70]);
      assert.equal(preview().conflicts[0].dailyPending, undefined);
      assert.equal(apply(preview()).pending, 0);
      assert.equal(exportPersonal(db, user).data.collections[0].status, 'wish');
      assert.deepEqual(creates, [2]);
    },
  );
}
test('待唤醒的已看任务与未收藏状态也受保护，CLI 不能绕过', async (t) => {
  const { db, sid, backup, queue, preview, apply } = await scenario(t);
  queue('paused');
  setCollection(db, user, sid, { status: null });
  const plan = preview();
  assert.equal(plan.conflicts[0].current, '未收藏');
  assert.equal(plan.conflicts[0].dailyPaused, true);
  assert.equal(plan.conflicts[0].dailyPending, true);
  assert.throws(() => apply(plan), blocked);
  assert.throws(() => restorePersonal(db, backup, { userId: user }), blocked);
  apply(plan, '0');
  assert.equal(exportPersonal(db, user).data.collections.length, 0);
  assert.equal(db.prepare('SELECT count(*) n FROM bangumi_watched_retries').get().n, 1);
});
test('预检后任务到达时拒绝覆盖，另一个账号、作品及相同状态不受影响', async (t) => {
  const { db, sid, service, backup, preview, apply } = await scenario(t);
  const other = storeBundle(db, {
    subject: { id: 2, type: 2, name: '另一部' },
    episodes: [],
    persons: [],
    characters: [],
  });
  db.exec(
    "INSERT INTO users(id,display_name,created_at) VALUES('other','other','now'); INSERT INTO bangumi_connections(user_id,bangumi_id,username,credentials,expires_at) VALUES('other',43,'b','fake',0)",
  );
  const insert = db.prepare(
    'INSERT INTO bangumi_collection_jobs(user_id,subject_id,request_id,retry_at) VALUES(?,?,?,0)',
  );
  setCollection(db, 'other', sid, { status: 'wish' });
  setCollection(db, user, other, { status: 'wish' });
  setEpisode(db, 'other', sid, 'bgm-episode-70', { watched: true });
  db.prepare(
    "INSERT INTO bangumi_watched_retries(user_id,episode_id,request_id,retry_at) VALUES('other','bgm-episode-70','paused',NULL)",
  ).run();
  insert.run('other', sid, 'b');
  insert.run(user, other, 'c');
  const plan = preview();
  assert.equal(plan.conflicts[0].dailyPending, undefined);
  assert.equal(plan.conflicts[0].dailyPaused, undefined);
  service.queueCollection(user, sid);
  assert.throws(() => apply(plan), blocked);
  assert.equal(apply(plan, '0').pending, 0);
  backup.data.collections[0].status = 'done';
  assert.equal(apply(preview(), '').pending, 0);
  assert.equal(db.prepare('SELECT count(*) n FROM bangumi_collection_jobs').get().n, 3);
});
test('取消已看后可重新预检，旧选择不能把未收藏空位变成新增', async (t) => {
  const { db, sid, ep, queue, preview, apply } = await scenario(t);
  queue('watched');
  setCollection(db, user, sid, { status: null });
  const plan = preview();
  setEpisode(db, user, sid, ep, { watched: false });
  assert.throws(() => apply(plan, '0'), { status: 409 });
  assert.equal(exportPersonal(db, user).data.collections.length, 0);
  assert.equal(apply(preview(), '').pending, 0);
});
test('无持久任务的手动评分在等待远端期间也不能读取恢复后的书架', async (t) => {
  const { queue, preview, apply, pause, entered, release, creates } = await scenario(t);
  const send = queue('manual');
  pause(1);
  const waiting = send();
  try {
    await entered;
    apply(preview());
  } finally {
    release();
    await waiting;
  }
  assert.deepEqual(creates, []);
});
test('保留收藏并恢复旧评分后，排队的旧评分不复活也不发送恢复分数', async (t) => {
  const { db, sid, preview, apply, creates, patches, service } = await scenario(t);
  const original = addRating(db, user, sid, { score: 7 }).current;
  const backup = exportPersonal(db, user);
  const newer = addRating(db, user, sid, { score: 9 }).current;
  service.queueRating(user, sid, newer.id);
  const run = (args) => restoreUpload(db, user, true, { backup, ...args });
  const plan = run({ dryRun: true });
  assert.equal(plan.conflicts[0].kind, '当前评分');
  run({ dryRun: false, choices: '1', token: plan.token });
  await service.deliverWrites();
  assert.deepEqual(creates, []);
  assert.deepEqual(patches, []);
  assert.equal(exportPersonal(db, user).data.ratings.at(-1).score, original.score);
  assert.equal(apply(preview()).pending, 0);
});

test('只恢复新增收藏也在确认时核对待发任务，冲突位置变化必须重新预检', async (t) => {
  const { db, sid, service, preview, apply } = await scenario(t);
  setCollection(db, user, sid, { status: null });
  const rating = addRating(db, user, sid, { score: 9 }).current;
  const first = preview();
  assert.deepEqual(first.conflicts, []);
  service.queueRating(user, sid, rating.id);
  assert.throws(() => apply(first, ''), blocked);
  const pending = preview();
  assert.equal(pending.conflicts[0].dailyPending, true);
  await service.deliverWrites();
  assert.throws(() => apply(pending, '0'), { status: 409 });
  assert.equal(exportPersonal(db, user).data.collections.length, 0);
  assert.equal(apply(preview(), '').pending, 0);
});

test('已看请求等待补建时取消已看，随后恢复收藏不会让旧请求复活', { timeout: 5000 }, async (t) => {
  const { queue, db, sid, ep, pause, entered, release, preview, apply, creates, patches } =
    await scenario(t);
  const send = queue('watched');
  pause(1);
  const active = send();
  try {
    await entered;
    setEpisode(db, user, sid, ep, { watched: false });
    assert.equal(apply(preview()).pending, 0);
  } finally {
    release();
    await active;
  }
  assert.deepEqual(creates, []);
  assert.deepEqual(patches, []);
  assert.equal(exportPersonal(db, user).data.collections[0].status, 'wish');
});
test('同作品多种日常任务逐一完成后才允许改收藏，历史恢复任务始终不变', async (t) => {
  const { db, sid, queue, preview, apply, creates } = await scenario(t);
  db.prepare("INSERT INTO restore_sync VALUES(?,?,'history',42,'{}',NULL)").run(user, sid);
  const history = () => db.prepare('SELECT * FROM restore_sync').all();
  const before = history();
  const write = queue('rating'),
    watch = queue('watched');
  await write();
  assert.deepEqual(creates, [2]);
  assert.throws(() => apply(preview()), blocked);
  await watch();
  assert.equal(apply(preview()).pending, 0);
  assert.deepEqual(creates, [2]);
  assert.deepEqual(history(), before);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
});

for (const kind of ['rating', 'queued-manual', 'retry', 'direct', 'review']) {
  test('不恢复，日常改收藏时保留有效任务 ' + kind, { timeout: 5000 }, async (t) => {
    const s = await scenario(t);
    const send = s.queue(kind);
    s.pause(kind === 'review' ? 2 : 1);
    const run = send();
    try {
      await s.entered;
      setCollection(s.db, user, s.sid, { status: 'hold' });
      s.service.queueCollection(user, s.sid);
    } finally {
      s.release();
      await run;
    }
    await s.service.deliverCollections();
    assert.deepEqual(s.creates, [4]);
    assert.deepEqual(s.remote(), {
      type: 4,
      private: true,
      ...(kind === 'review' ? { comment: '站内总评' } : { rate: 9 }),
    });
    assert.equal(s.preview().conflicts[0].dailyPending, undefined);
  });
}
for (const kind of ['rating', 'retry', 'direct']) {
  test('关闭再开启不复活旧任务，含恢复和已有远端收藏 ' + kind, { timeout: 5000 }, async (t) => {
    for (const state of ['restore', 'existing', 'unchanged']) {
      const s = await scenario(t);
      if (state === 'existing') await s.queue('collection')();
      const send = s.queue(kind);
      s.pause(state === 'existing' ? 3 : 1);
      const run = send();
      try {
        await s.entered;
        s.service.setPreferences(user, { syncRating: false });
        if (state === 'restore') s.apply(s.preview());
        s.service.setPreferences(user, { syncRating: true });
      } finally {
        s.release();
        await run;
      }
      assert.deepEqual(s.creates, state === 'existing' ? [2] : []);
      assert.deepEqual(s.patches, []);
    }
  });
}
test('同一评分被新请求替代后旧请求不能借用新任务或删除它', { timeout: 5000 }, async (t) => {
  const s = await scenario(t);
  const send = s.queue('rating');
  s.pause(1);
  const run = send();
  let next;
  try {
    await s.entered;
    const id = s.db.prepare('SELECT source_id FROM bangumi_writes').get().source_id;
    next = s.service.queueRating(user, s.sid, id);
  } finally {
    s.release();
    await run;
  }
  assert.deepEqual(s.creates, [2]);
  assert.equal(s.service.writeResult(user, next.requestId).state, 'success');
  assert.deepEqual(s.results, [
    ['rating', false],
    ['rating', true],
  ]);
  assert.equal(s.remote().rate, 9);
  assert.equal(s.db.prepare('SELECT count(*) n FROM bangumi_writes').get().n, 0);
});
test('暂停标记只跟随本账号本作品，混合任务时仍保护收藏', async (t) => {
  const s = await scenario(t);
  s.queue('paused');
  s.service.queueCollection(user, s.sid);
  assert.equal(s.preview().conflicts[0].dailyPaused, true);
  s.db.prepare('UPDATE bangumi_watched_retries SET retry_at=0 WHERE user_id=?').run(user);
  const row = s.preview().conflicts[0];
  assert.equal(row.dailyPending, true);
  assert.equal(row.dailyPaused, undefined);
});

test('仅有番外暂停时可主动补同步，不带上其他番外或新的恢复值', async (t) => {
  const s = await scenario(t, true);
  setEpisode(s.db, user, s.sid, 'bgm-episode-72', { watched: true });
  s.db
    .prepare(
      "INSERT INTO bangumi_watched_retries(user_id,episode_id,request_id,retry_at) VALUES(?,'bgm-episode-71','sp',NULL)",
    )
    .run(user);
  assert.equal(s.preview().conflicts[0].dailyPaused, true);
  assert.equal((await s.service.syncEpisodes(user, s.sid))?.ok, true);
  assert.deepEqual(s.patches, [{ episode_id: [71], type: 2 }]);
  assert.equal(s.preview().conflicts[0].dailyPending, undefined);
  assert.equal(s.apply(s.preview()).pending, 0);
  assert.equal(await s.service.syncEpisodes(user, s.sid), null);
  assert.deepEqual(s.creates, [2]);
  assert.equal(s.patches.length, 1);
});
test('只有手动补同步能带上暂停番外，正常记录和定时重试不扩大范围', async (t) => {
  const s = await scenario(t, true);
  setEpisode(s.db, user, s.sid, 'bgm-episode-72', { watched: true });
  setEpisode(s.db, user, s.sid, s.ep, { watched: true });
  s.db
    .prepare(
      "INSERT INTO bangumi_watched_retries(user_id,episode_id,request_id,retry_at) VALUES(?,'bgm-episode-71','paused',NULL),(?,'bgm-episode-72','later',?)",
    )
    .run(user, user, Date.now() + 360000);
  await s.service.syncEpisodes(user, s.sid, { episodeId: s.ep, includeEarlier: true });
  await s.service.retryDueWatched();
  assert.deepEqual(s.patches, [{ episode_id: [70], type: 2 }]);
  await s.service.syncEpisodes(user, s.sid);
  assert.deepEqual(
    s.patches.slice(1).map((p) => p.episode_id),
    [[70], [71]],
  );
  assert.equal(s.preview().conflicts[0].dailyPaused, undefined);
  assert.equal(s.preview().conflicts[0].dailyPending, true);
  assert.equal(
    s.db.prepare('SELECT request_id FROM bangumi_watched_retries').get().request_id,
    'later',
  );
});
test('重试领取后时钟前进，已替换的评分应退出队列且不外发', async (t) => {
  const s = await scenario(t);
  const send = s.queue('retry');
  addRating(s.db, user, s.sid, { score: 7 });
  let now = Date.now();
  t.mock.method(Date, 'now', () => ++now);
  await send();
  assert.equal(s.db.prepare('SELECT count(*) n FROM bangumi_rating_retries').get().n, 0);
  assert.equal(s.preview().conflicts[0].dailyPending, undefined);
  assert.equal(s.apply(s.preview()).pending, 0);
  assert.deepEqual(s.creates, []);
  assert.deepEqual(s.patches, []);
});
test('评分重试在途时同评分被重新领取，旧请求不得写入或清理新任务', { timeout: 5000 }, async (t) => {
  const s = await scenario(t);
  const send = s.queue('retry');
  s.pause(1);
  const running = send();
  const next = Date.now() + 360000;
  try {
    await s.entered;
    s.db.prepare('UPDATE bangumi_rating_retries SET retry_at=? WHERE user_id=?').run(next, user);
  } finally {
    s.release();
    await running;
  }
  assert.deepEqual(s.creates, []);
  assert.equal(s.db.prepare('SELECT retry_at FROM bangumi_rating_retries').get().retry_at, next);
  assert.throws(() => s.apply(s.preview()), blocked);
});

test('其他账号的暂停番外和缺少观看事件的导入进度都不能补发', async (t) => {
  const s = await scenario(t, true);
  const other = 'other';
  s.db.exec(
    "INSERT INTO users(id,display_name,created_at) VALUES('other','other','now'); INSERT INTO bangumi_connections(user_id,bangumi_id,username,credentials,expires_at) VALUES('other',43,'b','fake',0)",
  );
  for (const id of [user, other]) {
    setEpisode(s.db, id, s.sid, 'bgm-episode-71', { watched: true });
    s.db
      .prepare(
        "INSERT INTO bangumi_watched_retries(user_id,episode_id,request_id,retry_at) VALUES(?,'bgm-episode-71',?,NULL)",
      )
      .run(id, id);
  }
  s.db.prepare('DELETE FROM watch_events WHERE user_id=?').run(user);
  assert.equal(s.service.hasPausedExtras(user, s.sid), false);
  assert.equal(s.service.hasPausedExtras(other, s.sid), true);
  assert.equal(await s.service.syncEpisodes(user, s.sid), null);
  assert.deepEqual(s.patches, []);
  assert.deepEqual(s.creates, []);
  assert.equal(s.db.prepare('SELECT count(*) n FROM bangumi_watched_retries').get().n, 2);
});

function pendingExtra(s) {
  setEpisode(s.db, user, s.sid, 'bgm-episode-71', { watched: true });
  s.db
    .prepare(
      "INSERT INTO bangumi_watched_retries(user_id,episode_id,request_id,retry_at) VALUES(?,'bgm-episode-71','paused',NULL)",
    )
    .run(user);
}
test('拒收番外时正篇仍读回成功，只留下番外，分别告知结果', async (t) => {
  const s = await scenario(t, true, (p) => p.episode_id?.includes(71));
  pendingExtra(s);
  setEpisode(s.db, user, s.sid, s.ep, { watched: true });
  const result = await s.service.syncEpisodes(user, s.sid);
  assert.equal(result.ok, false);
  assert.deepEqual(
    s.patches.map((p) => p.episode_id),
    [[70]],
  );
  assert.match(result.message, /正篇已同步 1 集/);
  assert.match(result.message, /特别篇.*未/);
  assert.equal(s.service.pendingWatched(user, s.ep), false);
  assert.ok(s.service.hasPausedExtras(user, s.sid));
  assert.throws(() => s.apply(s.preview()), blocked);
});
test('手动补同步途中又记录正篇，不会作废已领取的番外', { timeout: 5000 }, async (t) => {
  const s = await scenario(t, true);
  pendingExtra(s);
  setEpisode(s.db, user, s.sid, s.ep, { watched: true });
  s.pause(1);
  const first = s.service.syncEpisodes(user, s.sid);
  await s.entered;
  const newer = s.service.syncEpisodes(user, s.sid, { episodeId: s.ep });
  s.release();
  const [a, b] = await Promise.all([first, newer]);
  assert.equal(b.ok, true);
  assert.match(a.message, /替代|变化/);
  assert.deepEqual(s.patches.flatMap((p) => p.episode_id).sort(), [70, 71]);
  assert.equal(s.preview().conflicts[0].dailyPending, undefined);
});
test('暂停的番外不能被恢复覆盖对应观看时间，任务到达后也会复查', async (t) => {
  const s = await scenario(t, true);
  setEpisode(s.db, user, s.sid, 'bgm-episode-71', { watched: true });
  const backup = exportPersonal(s.db, user);
  backup.data.watches[0].watched_at = '2020-01-01T00:00:00.000Z';
  const preview = () => restoreUpload(s.db, user, true, { backup, dryRun: true });
  const apply = (plan, choices) =>
    restoreUpload(s.db, user, true, { backup, dryRun: false, token: plan.token, choices });
  const early = preview();
  pendingExtra(s);
  assert.throws(() => apply(early, '1'), blocked);
  const plan = preview();
  assert.equal(plan.conflicts[0].kind, '观看时间');
  assert.ok(plan.conflicts[0].dailyPaused && plan.conflicts[0].dailyPending);
  apply(plan, '0');
  assert.equal(s.service.hasPausedExtras(user, s.sid), true);
  assert.equal((await s.service.syncEpisodes(user, s.sid)).ok, true);
  apply(preview(), '1');
  assert.equal(
    exportPersonal(s.db, user).data.watches[0].watched_at,
    backup.data.watches[0].watched_at,
  );
});

test('导入前十话时不外发，用户之后勾选第十一话才连同前十话一并发送', async (t) => {
  const source = await scenario(t),
    dest = await scenario(t);
  const ids = Array.from({ length: 11 }, (_, i) => 101 + i);
  const addShow = (db) =>
    storeBundle(db, {
      subject: { id: 20, type: 2, name: '例子' },
      episodes: ids.map((id, i) => ({ id, type: 0, sort: i + 1 })),
      characters: [],
      persons: [],
    });
  const sid = addShow(source.db);
  const destId = addShow(dest.db);
  setEpisode(source.db, user, sid, 'bgm-episode-110', { watched: true });
  const backup = exportPersonal(source.db, user);
  const plan = restoreUpload(dest.db, user, true, { backup, dryRun: true });
  const result = restoreUpload(dest.db, user, true, {
    backup,
    dryRun: false,
    choices: '',
    token: plan.token,
  });
  assert.equal(result.pending, 0);
  await dest.service.retryDueWatched();
  await dest.service.deliverCollections();
  assert.deepEqual(dest.creates, []);
  assert.deepEqual(dest.patches, []);
  const episodeId = 'bgm-episode-111';
  setEpisode(dest.db, user, destId, episodeId, { watched: true });
  const sync = await dest.service.syncEpisodes(user, destId, { episodeId, includeEarlier: true });
  assert.equal(sync.ok, true);
  assert.deepEqual(dest.patches, [{ type: 2, episode_id: ids }]);
  assert.deepEqual(dest.db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.equal(dest.db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
});
test('正篇等待时撤销再开启已看同步，两批旧请求都停止', { timeout: 5000 }, async (t) => {
  const s = await scenario(t, true);
  pendingExtra(s);
  setEpisode(s.db, user, s.sid, s.ep, { watched: true });
  s.pause(1);
  const run = s.service.syncEpisodes(user, s.sid);
  await s.entered;
  try {
    assert.equal(
      s.db.prepare('SELECT count(DISTINCT request_id) n FROM bangumi_watched_retries').get().n,
      2,
    );
    s.service.setPreferences(user, { syncWatched: false });
    s.service.setPreferences(user, { syncWatched: true });
  } finally {
    s.release();
    await run;
  }
  assert.deepEqual(s.creates, []);
  assert.deepEqual(s.patches, []);
  assert.equal(s.db.prepare('SELECT count(*) n FROM bangumi_watched_retries').get().n, 0);
});
