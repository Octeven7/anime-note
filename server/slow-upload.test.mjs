import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, readJson, LARGE_BODY_TIMEOUT } from './app.mjs';
import { openDatabase } from './database.mjs';

function request(chunks, gap) {
  return {
    headers: { 'content-type': 'application/json' },
    resume() {},
    async *iterator() {
      for (const chunk of chunks) {
        await new Promise((r) => setTimeout(r, gap));
        yield Buffer.from(chunk);
      }
    },
  };
}

test('慢速上传的陪看批次不会在 15 秒整包时限被掐断', () => {
  const db = openDatabase(':memory:');
  const server = createApp({ db, client: {} });
  try {
    // 25 张截图约 13 MB，按 60 KB/s 上传也要能传完。
    assert.ok(LARGE_BODY_TIMEOUT >= ((13 * 1024) / 60) * 1000);
    assert.ok(server.requestTimeout > LARGE_BODY_TIMEOUT);
    assert.ok(server.headersTimeout <= 15000);
  } finally {
    server.close();
    db.close();
  }
});

test('请求体按接口时限读取，超时返回 408', async () => {
  assert.deepEqual(await readJson(request(['{"a"', ':1}'], 5), 4096, 500), { a: 1 });
  await assert.rejects(readJson(request(['{', '}'], 80), 4096, 30), {
    status: 408,
    code: 'REQUEST_TIMEOUT',
  });
  await assert.rejects(readJson(request(['{"a":"12345678"}'], 1), 8, 500), { status: 413 });
});
