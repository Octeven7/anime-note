import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from './database.mjs';
import { BangumiClient, UpstreamError } from './bangumi.mjs';
import { getSubject, upsertSubject } from './catalog.mjs';
import { syncCatalogDetails } from './catalog-detail-sync.mjs';

function raw(id, votes) {
  return { id, type: 2, name: `作品 ${id}`, rating: { total: votes } };
}

function bundle(id) {
  return { subject: { ...raw(id, 1), tags: ['恋爱'] }, episodes: [], characters: [], persons: [] };
}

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
