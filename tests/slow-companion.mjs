// Optional wall-clock exercise. Keep the daily suite fast. No external requests.
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { once } from 'node:events';
import { listenLoopback } from './loopback.mjs';
import { setTimeout as wait } from 'node:timers/promises';
import { randomBytes } from 'node:crypto';
import { createApp, LARGE_BODY_TIMEOUT } from '../server/app.mjs';
import { openDatabase } from '../server/database.mjs';
import { storeBundle } from '../server/catalog.mjs';
import { companionImages } from '../server/companion.mjs';
import { LOCAL_USER_ID } from '../server/personal.mjs';
const db = openDatabase(':memory:');
const subjectId = storeBundle(db, {
  subject: { id: 1, type: 2, name: '限速' },
  episodes: [{ id: 2, sort: 1, type: 0 }],
  characters: [],
  persons: [],
});
const api = createApp({ db, client: {} });
await listenLoopback(api);
const origin = 'http://127.0.0.1:' + api.address().port;
const headers = {
  'content-type': 'application/json',
  authorization: 'Bearer ' + randomBytes(32).toString('hex'),
};
const post = async (path, body) => {
  const res = await fetch(origin + path, {
    method: 'POST',
    headers,
    redirect: 'error',
    body: JSON.stringify(body),
  });
  assert.equal(res.status, 200);
  return res.json();
};
async function send(path, data, duration, stall = false) {
  const body = Buffer.from(JSON.stringify(data));
  const start = performance.now();
  const req = request(origin + path, {
    method: 'POST',
    headers: { ...headers, 'content-length': body.length },
  });
  const pending = once(req, 'response', {
    signal: AbortSignal.timeout(LARGE_BODY_TIMEOUT + 25000),
  });
  const step = 65536;
  req.write(body.subarray(0, step));
  if (!stall) {
    for (let i = step; i < body.length; i += step) {
      await wait(Math.max(0, start + (duration * i) / body.length - performance.now()));
      if (req.destroyed) break;
      req.write(body.subarray(i, i + step));
    }
    req.end();
  }
  const [res] = await pending;
  let result = '';
  for await (const chunk of res) result += chunk;
  req.destroy();
  const ms = Math.round(performance.now() - start);
  console.log(path, body.length, ms, res.statusCode);
  if (stall) assert.ok(ms >= LARGE_BODY_TIMEOUT - 1000);
  else assert.ok(ms >= duration * 0.98);
  return { status: res.statusCode, body: JSON.parse(result) };
}
try {
  await post('/api/me/desktop/approve', await post('/api/desktop/start', {}));
  const batch = () => ({
    id: crypto.randomUUID(),
    subjectId,
    episodeId: 'bgm-episode-2',
    rows: Array.from({ length: 25 }, (_, i) => ({
      seconds: i,
      text: '第' + i + '张',
      image: ('data:image/jpeg;base64,/9j/' + i).padEnd(512000, 'a'),
    })),
  });
  const web = '/api/me/companion',
    desk = '/api/desktop/upload';
  const a = batch(),
    b = { account: 'local', batch: batch() },
    c = batch();
  const [r, s, timeout] = await Promise.all([
    send(web, a, 212000),
    send(desk, b, 212000),
    send(web, c, 0, true),
  ]);
  assert.equal(r.status, 201);
  assert.equal(s.status, 200);
  assert.equal(timeout.status, 408);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM notes').get().n, 2);
  assert.equal((await post(desk, b)).noteId, s.body.noteId);
  for (const [id, input] of [
    [r.body.id, a],
    [s.body.noteId, b.batch],
  ]) {
    const images = companionImages(db, LOCAL_USER_ID, id);
    assert.equal(images.length, 25);
    images.forEach((row, i) => assert.ok(row.image === input.rows[i].image));
  }
  const retry = await send(web, c, 0);
  assert.equal(retry.status, 201);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM notes').get().n, 3);
  console.log('PASS 25 frames per client, 5-minute timeout, retry and dedup');
} finally {
  api.closeAllConnections();
  api.close();
  db.close();
}
