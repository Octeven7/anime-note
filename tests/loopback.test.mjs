import assert from 'node:assert/strict';
import { randomInt } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { listenLoopback } from './loopback.mjs';

test('loopback binds a fetchable port and retries an occupied port with the correct origin', async (t) => {
  const busy = await listenLoopback(createServer());
  t.after(() => busy.close());
  const tried = [];
  const server = await listenLoopback(
    (port) => {
      tried.push(port);
      return createServer((req, res) => res.end('http://' + req.headers.host + '/' + port));
    },
    () => (tried.length ? randomInt(49152, 65536) : busy.address().port),
  );
  t.after(() => server.close());
  const { address, port } = server.address();
  assert.equal(address, '127.0.0.1');
  assert.equal(tried[0], busy.address().port);
  assert.notEqual(port, tried[0]);
  assert.equal(tried.at(-1), port);
  assert.ok(port >= 49152 && port <= 65535);
  const url = 'http://' + address + ':' + port;
  assert.equal(await (await fetch(url)).text(), url + '/' + port);
});

test('loopback retries only bind conflicts and propagates the last error', async () => {
  for (const [code, limit] of [
    ['EACCES', 32],
    ['EADDRINUSE', 32],
    ['EINVAL', 1],
  ]) {
    const server = new EventEmitter();
    let attempts = 0;
    const failure = Object.assign(Error(code), { code });
    server.listen = () => {
      attempts++;
      queueMicrotask(() => server.emit('error', failure));
    };
    await assert.rejects(listenLoopback(server), (error) => error === failure);
    assert.equal(attempts, limit);
    assert.equal(server.listenerCount('listening'), 0);
  }
});
