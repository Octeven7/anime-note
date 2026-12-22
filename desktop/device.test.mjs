import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

test('旧客户端批次升级、断网、重启、错号、浏览器启动失败及迟到回执均不误删', async () => {
  const id = crypto.randomUUID(),
    key = 'batch:' + id;
  const row = {
    id: crypto.randomUUID(),
    seconds: 7,
    text: '原始随想',
    image: 'data:image/jpeg;base64,/9j/2Q==',
  };
  const site = 'https://dangonote.com',
    binding = { subjectId: 'subject_abc', episodeId: 'bgm-episode-8' };
  const legacy = { id, site, binding, rows: [row] };
  let stored = structuredClone(legacy),
    allow = false,
    account = 'A',
    offline = true,
    opens = 0,
    uploads = 0,
    saved = false,
    missing = false;
  const local = {
    get: async () => (stored ? { [key]: structuredClone(stored) } : {}),
    set: async (data) => {
      stored = structuredClone(data[key]);
    },
    remove: async (k) => {
      assert.equal(k, key);
      stored = null;
    },
  };
  const errors = [];
  function restart() {
    const env = {
      window: { addEventListener() {} },
      DangoSource: {},
      SITE: site + '/',
      URL,
      local,
      ordered: (fn) => fn(),
      activeBatch: null,
      render() {},
      toast() {},
      confirm: () => allow,
      DangoUI: { editing: () => false, error: (m) => errors.push(m) },
      desktopChrome: {
        tabs: {
          create: async () => {
            opens++;
            throw Error('浏览器失败');
          },
        },
      },
    };
    vm.runInNewContext(readFileSync(new URL('device.js', import.meta.url), 'utf8'), env);
    env.device = async (action, payload) => {
      if (action === 'state') return { connected: true, account, name: 'QA' };
      assert.equal(payload.account, account);
      if (action === 'upload') {
        uploads++;
        assert.deepEqual(payload.batch.rows, [row]);
        assert.equal(payload.batch.id, id);
        if (offline) throw Error('回执丢失');
        return { account, noteId: 'note_abc', subjectId: binding.subjectId };
      }
      return {
        account,
        items: [
          missing
            ? { id, missing: true }
            : { id, noteId: 'note_abc', saved, subjectId: binding.subjectId },
        ],
      };
    };
    return env;
  }
  let app = restart();
  await app.syncBatch(id, true);
  await app.syncBatch(id);
  assert.deepEqual(stored, legacy);
  assert.equal(uploads, 0);
  allow = true;
  await Promise.all([app.syncBatch(id), app.syncBatch(id)]);
  assert.equal(uploads, 1);
  assert.equal(stored.sealed, true);
  assert.deepEqual(stored.rows, [row]);
  account = 'B';
  offline = false;
  app = restart();
  await app.syncBatch(id);
  assert.equal(uploads, 1);
  account = 'A';
  await app.syncBatch(id);
  assert.equal(uploads, 2);
  assert.equal(stored.receipt.noteId, 'note_abc');
  assert.equal(opens, 1);
  assert.ok(errors.includes('浏览器失败'));
  app = restart();
  await app.reconcile(true);
  assert.deepEqual(stored.rows, [row]);
  await app.syncBatch(id);
  assert.equal(opens, 2);
  assert.equal(uploads, 2);
  missing = true;
  await app.syncBatch(id);
  assert.deepEqual(stored.rows, [row]);
  missing = false;
  saved = true;
  account = 'B';
  await app.reconcile();
  assert.ok(stored);
  account = 'A';
  const reply = app.device;
  app.device = async (...args) => {
    const result = await reply(...args);
    if (args[0] === 'status') stored.receipt.noteId = 'note_def';
    return result;
  };
  await app.reconcile();
  assert.ok(stored);
  stored.receipt.noteId = 'note_abc';
  await restart().reconcile(true);
  assert.equal(stored, null);
});

test('上传时限与服务端大包一致，其他请求仍较快失败', async () => {
  const { LARGE_BODY_TIMEOUT } = await import('../server/app.mjs');
  const waits = [];
  const env = {
    window: { addEventListener() {} },
    DangoSource: {},
    SITE: 'https://dangonote.com/',
    crypto,
    desktopChrome: {},
    setTimeout: (_, ms) => waits.push(ms),
    clearTimeout() {},
    sendNative() {},
  };
  vm.runInNewContext(readFileSync(new URL('device.js', import.meta.url), 'utf8'), env);
  void env.device('upload');
  void env.device('state');
  const host = readFileSync(new URL('App.cs', import.meta.url), 'utf8');
  const [, upload, other] = host.match(/FromSeconds\(action=="upload"\?(\d+):(\d+)\)/).map(Number);
  assert.equal(upload * 1000, LARGE_BODY_TIMEOUT);
  assert.ok(waits[0] > upload * 1000);
  assert.ok(waits[1] > other * 1000 && waits[1] <= 60000);
});
