import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { openDatabase } from './database.mjs';
import { createApp } from './app.mjs';
import { storeBundle } from './catalog.mjs';
import { LOCAL_USER_ID } from './personal.mjs';
import { companionImages, importCompanion } from './companion.mjs';
import { exportPersonal, restorePersonal } from './backup.mjs';

test('截图按视频原比例限制长短边，默认 720p；超限只重编码，受保护视频只记时间', async () => {
  const video = {
    currentTime: 45.6,
    currentSrc: 'blob:test',
    getBoundingClientRect: () => ({ width: 350 }),
  };
  const rows = [],
    attempts = [];
  let onMessage,
    draws = 0,
    rejectFirst = false;
  const canvas = {
    getContext: () => ({
      drawImage() {
        draws++;
      },
    }),
    toDataURL(type, q) {
      attempts.push(q);
      return (
        'data:' +
        type +
        ';base64,' +
        (rejectFirst && attempts.length === 1 ? 'x'.repeat(512000) : '/9j/2Q==')
      );
    },
  };
  vm.runInNewContext(readFileSync(new URL('../companion/capture.js', import.meta.url), 'utf8'), {
    document: {
      title: 'Test',
      querySelectorAll: (selector) => (selector === 'video' ? [video] : []),
      querySelector: () => null,
      addEventListener() {},
      createElement: () => canvas,
    },
    HTMLVideoElement: class {},
    location: new URL('https://example.org/watch'),
    crypto,
    TextEncoder,
    parseTitle: () => ({}),
    dangoDock: { record() {} },
    chrome: {
      runtime: {
        onMessage: {
          addListener(fn) {
            onMessage = fn;
          },
        },
        async sendMessage(m) {
          if (m.type === 'add') rows.push(m.row);
          return { ok: true };
        },
      },
    },
  });
  for (const [videoWidth, videoHeight, quality, w, h] of [
    [1920, 1080, undefined, 1280, 720],
    [3840, 2160, 1080, 1920, 1080],
    [1080, 1920, 720, 720, 1280],
    [1920, 1440, 1080, 1440, 1080],
    [640, 360, 1080, 640, 360],
    [1920, 1080, 9999, 1280, 720],
  ]) {
    Object.assign(video, { videoWidth, videoHeight });
    rejectFirst = quality === 1080;
    attempts.length = 0;
    const result = await new Promise((resolve) =>
      onMessage({ type: 'mark', quality }, null, resolve),
    );
    assert.equal(result.ok, true);
    assert.deepEqual([canvas.width, canvas.height], [w, h]);
    assert.deepEqual(attempts, rejectFirst ? [0.92, 0.82] : [0.88]);
    assert.equal(rows.at(-1).image, 'data:image/jpeg;base64,/9j/2Q==');
    assert.equal(draws, rows.length);
  }
  video.mediaKeys = {};
  await new Promise((resolve) => onMessage({ type: 'mark', quality: 1080 }, null, resolve));
  assert.equal(rows.at(-1).image, '');
  assert.equal(rows.at(-1).seconds, 45);
});

test('25 张高清图走 HTTP 导入、读取、恢复及去重，拒绝超长单图', async () => {
  const db = openDatabase(':memory:');
  const restored = openDatabase(':memory:');
  const app = createApp({ db, client: {} });
  try {
    const subjectId = storeBundle(db, {
      subject: { id: 100, type: 2, name: 'HD test' },
      episodes: [{ id: 101, sort: 1, type: 0 }],
      characters: [],
      persons: [],
    });
    const image = 'data:image/jpeg;base64,/9j/' + 'A'.repeat(511972);
    const payload = {
      id: crypto.randomUUID(),
      subjectId,
      episodeId: 'bgm-episode-101',
      rows: Array.from({ length: 25 }, (_, seconds) => ({
        id: crypto.randomUUID(),
        seconds,
        image,
        text: '高清',
      })),
    };
    app.listen(0, '127.0.0.1');
    await once(app, 'listening');
    const response = await fetch('http://127.0.0.1:' + app.address().port + '/api/me/companion', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    assert.equal(response.status, 201);
    const note = await response.json();
    assert.equal(companionImages(db, LOCAL_USER_ID, note.id).length, 25);
    const backup = exportPersonal(db, LOCAL_USER_ID);
    restorePersonal(restored, backup, { userId: LOCAL_USER_ID });
    const retry = importCompanion(restored, LOCAL_USER_ID, payload);
    assert.equal(companionImages(restored, LOCAL_USER_ID, retry.id)[24].image, image);
    assert.equal(restored.prepare('SELECT count(*) AS n FROM notes').get().n, 1);
    assert.throws(
      () =>
        importCompanion(db, LOCAL_USER_ID, {
          ...payload,
          rows: [{ ...payload.rows[0], image: image + 'AAAA' }],
        }),
      /截图格式/,
    );
  } finally {
    app.close();
    db.close();
    restored.close();
  }
});
