import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from './database.mjs';
import { BangumiClient, UpstreamError } from './bangumi.mjs';
import { getSubject, storeBundle, upsertSubject } from './catalog.mjs';
import { detailSyncStatus, syncCatalogDetails } from './catalog-detail-sync.mjs';
import { monitor } from './operations.mjs';

test('目录条目跳到另一编号时保留原作品，单独延期，恢复后清除失败记录', async (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const original = storeBundle(db, refreshBundle(101));
  let time = 86400000;
  const opts = { refreshMs: 3600000, now: () => time };
  const calls = [];
  const client = new BangumiClient({
    intervalMs: 0,
    retryCatalogReads: true,
    fetchImpl: async (url, options) => {
      calls.push([new URL(url).pathname, options.redirect]);
      return new Response(null, { status: 302, headers: { Location: '/v0/subjects/102' } });
    },
  });
  const result = await syncCatalogDetails(db, db, client, opts);
  assert.equal(result.unavailable, 1);
  assert.ok(!result.cooldown);
  assert.deepEqual(calls, [['/v0/subjects/101', 'manual']]);
  assert.equal(getSubject(db, original).name, '作品 101');
  assert.equal(db.prepare('SELECT count(*) n FROM subjects').get().n, 1);
  const [failure] = monitor(db).dashboard(0, 0).catalogErrors;
  assert.equal(failure.reason, '上游条目已重定向，保留原资料');
  assert.equal(failure.retry, time + 7 * 86400000);
  time = failure.retry - 1;
  assert.equal((await syncCatalogDetails(db, db, client, opts)).processed, 0);
  time++;
  assert.equal(
    (await syncCatalogDetails(db, db, { subjectBundle: async (id) => refreshBundle(id) }, opts))
      .succeeded,
    1,
  );
  assert.equal(db.prepare('SELECT count(*) n FROM detail_failures').get().n, 0);
});

function raw(id, votes) {
  return { id, type: 2, name: `作品 ${id}`, rating: { total: votes } };
}

function bundle(id) {
  return { subject: { ...raw(id, 1), tags: ['恋爱'] }, episodes: [], characters: [], persons: [] };
}

function refreshBundle(id) {
  const fresh = bundle(id);
  fresh.subject.rating = {
    total: 1,
    count: Object.fromEntries(Array.from({ length: 10 }, (_, i) => [i + 1, Number(i === 9)])),
  };
  return fresh;
}

test('周期刷新覆盖已补齐条目，重启后按最早到期顺序继续', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dango-catalog-refresh-'));
  const file = join(dir, 'catalog.sqlite');
  let db = openDatabase(file);
  let time = 86_400_000;
  const refreshMs = 20 * 3600000;
  const options = { refreshMs, now: () => time, limit: 1 };
  const calls = [];
  const client = { subjectBundle: async (id) => {
    calls.push(id);
    return refreshBundle(id);
  } };
  try {
    storeBundle(db, refreshBundle(2));
    storeBundle(db, refreshBundle(1));
    upsertSubject(db, { ...raw(3, 20), nsfw: true });
    assert.equal((await syncCatalogDetails(db, db, client, options)).fresh24h, 1);
    db.close();
    db = openDatabase(file);
    time += 30000;
    const finished = await syncCatalogDetails(db, db, client, options);
    assert.deepEqual([finished.total, finished.fresh24h, finished.remaining], [2, 2, 0]);
    assert.equal((await syncCatalogDetails(db, db, client, options)).processed, 0);
    time += refreshMs - 30000;
    assert.equal((await syncCatalogDetails(db, db, client, options)).succeeded, 1);
    assert.deepEqual(calls, [1, 2, 1]);
    time += 4 * 3600000 + 30000;
    assert.equal(detailSyncStatus(db, db, time, refreshMs).fresh24h, 1);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('周期任务保留不可访问作品和并发更新，并在限流冷却后继续', async () => {
  const db = openDatabase(':memory:');
  let time = 86_400_000;
  const options = { refreshMs: 3600000, now: () => time, random: () => 0 };
  const calls = [];
  const client = { subjectBundle: async (id) => {
    calls.push(id);
    if (id === 1) throw new UpstreamError('不可访问', 404);
    if (id === 2 && calls.length === 2) {
      upsertSubject(db, { ...raw(id, 100), name: '管理员已更新' });
    }
    if (id === 3 && calls.length === 3)
      throw new UpstreamError('限流', 429, { retryAt: time + 120000 });
    return refreshBundle(id);
  } };
  try {
    const first = storeBundle(db, refreshBundle(1));
    const second = storeBundle(db, refreshBundle(2));
    storeBundle(db, refreshBundle(3));
    const paused = await syncCatalogDetails(db, db, client, options);
    assert.equal(paused.unavailable, 1);
    assert.equal(paused.fresh24h, 0);
    assert.equal(paused.cooldown.until, time + 120000);
    assert.equal(getSubject(db, second).name, '管理员已更新');
    assert.equal(getSubject(db, first).name, '作品 1');
    assert.equal((await syncCatalogDetails(db, db, client, options)).processed, 0);
    time += 120000;
    const resumed = await syncCatalogDetails(db, db, client, options);
    assert.equal(resumed.fresh24h, 2);
    assert.deepEqual(calls, [1, 2, 3, 2, 3]);
  } finally {
    db.close();
  }
});

test('周期任务完整资料未能保存时不记录成功，保留之前的资料', async () => {
  const db = openDatabase(':memory:');
  try {
    const id = storeBundle(db, refreshBundle(1));
    const broken = refreshBundle(1);
    broken.subject.name = '无效更新';
    broken.episodes = [{ id: -1 }];
    const result = await syncCatalogDetails(db, db, { subjectBundle: async () => broken }, {
      now: () => 86_400_000, refreshMs: 3600000,
    });
    assert.deepEqual([result.failed, result.fresh24h, result.waiting], [1, 0, 1]);
    assert.equal(getSubject(db, id).name, '作品 1');
  } finally {
    db.close();
  }
});

test('优先补热门作品，续跑跳过已完成条目和限制条目，并保留空响应对应的归档关联', async () => {
  const db = openDatabase(':memory:');
  const state = new DatabaseSync(':memory:');
  try {
    upsertSubject(db, raw(1, 100));
    const popular = upsertSubject(db, raw(2, 200));
    upsertSubject(db, { ...raw(3, 300), nsfw: true });
    db.prepare("INSERT INTO characters VALUES('archived',1,'归档角色','{}')").run();
    db.prepare("INSERT INTO subject_characters VALUES(?,'archived','主角')").run(popular);
    const calls = [];
    const client = {
      subjectBundle: async (id) => {
        calls.push(id);
        return bundle(id);
      },
    };
    const first = await syncCatalogDetails(db, state, client, { limit: 1 });
    assert.equal(first.succeeded, 1);
    assert.equal(first.remaining, 1);
    assert.equal(getSubject(db, popular).source.detailComplete, true);
    assert.equal(getSubject(db, popular).characters[0].name, '归档角色');
    assert.deepEqual(getSubject(db, popular).tags, ['恋爱']);
    assert.equal((await syncCatalogDetails(db, state, client)).remaining, 0);
    assert.deepEqual(calls, [2, 1]);
  } finally {
    state.close();
    db.close();
  }
});

test('遇到限流立即结束本批，下一批延续冷却并可恢复失败条目', async () => {
  const db = openDatabase(':memory:');
  const state = new DatabaseSync(':memory:');
  try {
    upsertSubject(db, raw(1, 100));
    upsertSubject(db, raw(2, 50));
    let time = 0;
    const calls = [];
    const client = {
      subjectBundle: async (id) => {
        calls.push(id);
        if (time === 0) throw new UpstreamError('限流', 429, { retryAt: 7_200_000 });
        return bundle(id);
      },
    };
    const options = { now: () => time };
    const first = await syncCatalogDetails(db, state, client, options);
    assert.equal(first.failed, 1);
    assert.equal(first.cooldown.until, 7_200_000);
    assert.equal(first.recoveryLevel, 1);
    time = 7_199_999;
    assert.equal((await syncCatalogDetails(db, state, client, options)).processed, 0);
    time++;
    assert.equal((await syncCatalogDetails(db, state, client, options)).remaining, 0);
    assert.deepEqual(calls, [1, 1, 2]);
  } finally {
    state.close();
    db.close();
  }
});

test('Bangumi HTTP 限流携带可续跑的 Retry-After', async () => {
  const client = new BangumiClient({
    intervalMs: 0,
    fetchImpl: async () => new Response('', { status: 429, headers: { 'Retry-After': '90' } }),
  });
  const earliest = Date.now() + 89_000;
  await assert.rejects(client.request('/v0/subjects/1'), (error) => {
    assert.equal(error.upstreamStatus, 429);
    return error.retryAt >= earliest;
  });
});

test('并发批次遇到限流时取消尚未发出的请求，下一批仍能处理那些作品', async () => {
  const db = openDatabase(':memory:');
  const state = new DatabaseSync(':memory:');
  try {
    for (const id of [1, 2, 3, 4]) upsertSubject(db, raw(id, 100 - id));
    const paths = [];
    const client = new BangumiClient({
      intervalMs: 25,
      pipeline: true,
      fetchImpl: async (url) => {
        const path = new URL(url).pathname;
        paths.push(path);
        return new Response('', { status: 429 });
      },
    });
    const paused = await syncCatalogDetails(db, state, client, { workers: 3, now: () => 0 });
    assert.deepEqual(paths, ['/v0/subjects/1']);
    assert.equal(paused.failed, 1);
    assert.equal(paused.waiting, 1);
    assert.equal(paused.cooldown.until, 60_000);
    const success = await syncCatalogDetails(
      db,
      state,
      { subjectBundle: async (id) => bundle(id) },
      { workers: 3, now: () => 60_000 },
    );
    assert.equal(success.succeeded, 4);
    assert.equal(success.remaining, 0);
  } finally {
    state.close();
    db.close();
  }
});

test('网络持续出错时逐批翻倍退避，成功后按级恢复速率', async () => {
  const db = openDatabase(':memory:');
  const state = new DatabaseSync(':memory:');
  try {
    for (let id = 1; id <= 100; id++) upsertSubject(db, raw(id, 101 - id));
    let time = 0;
    const client = {
      async subjectBundle() {
        throw new UpstreamError('连接超时');
      },
    };
    for (const minutes of [1, 2, 4, 8, 15, 15]) {
      const failed = await syncCatalogDetails(db, state, client, { now: () => time });
      assert.equal(failed.failed, 3);
      assert.equal(failed.waiting, 3);
      assert.equal(failed.cooldown.until - time, minutes * 60_000);
      time = failed.cooldown.until;
      const pending = await syncCatalogDetails(db, state, client, { now: () => time - 1 });
      assert.equal(pending.processed, 0);
    }
    const rateChanges = [];
    const recovered = await syncCatalogDetails(
      db,
      state,
      { subjectBundle: async (id) => bundle(id) },
      { now: () => time, workers: 4, onRateChange: (level) => rateChanges.push(level) },
    );
    assert.deepEqual(rateChanges, [5, 4, 3, 2, 1, 0]);
    assert.equal(recovered.recoveryLevel, 0);
    assert.equal(recovered.remaining, 0);
    assert.equal(recovered.waiting, 0);
  } finally {
    state.close();
    db.close();
  }
});

test('同步专用客户端允许请求重叠，按照共享的间隔发出', async () => {
  const started = [];
  const firstResponse = Promise.withResolvers();
  const client = new BangumiClient({
    intervalMs: 30,
    pipeline: true,
    fetchImpl: async () => {
      started.push(Date.now());
      if (started.length === 1) await firstResponse.promise;
      return Response.json({});
    },
  });
  const first = client.request('/v0/subjects/1');
  const second = client.request('/v0/subjects/2');
  try {
    await second;
    assert.ok(started[1] - started[0] >= 30);
  } finally {
    firstResponse.resolve();
    await first;
  }
});
