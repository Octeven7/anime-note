import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('app.js', import.meta.url), 'utf8');
const part = (from, to) => source.slice(source.indexOf(from), source.indexOf(to));

// 用户反馈：保存后再截图，上一张的感想消失；再点同步只提示「记录已进入同步」，不打开主站。
function client() {
  const opened = [],
    toasts = [];
  const batch = { id: 'b', binding: { subjectId: 's', episodeId: 'e' }, sealed: false };
  batch.rows = [{ id: 'r', seconds: 5, text: '' }];
  const env = {
    ui: { draft: null, busy: '' },
    data: { batches: [batch] },
    S: {
      toDock() {},
      // 本机先写入，界面数据稍后才刷新。
      async editRow(id, row, seconds, text) {
        if (batch.sealed) throw Error('记录已进入同步，可在网页修改');
        env.stored = text;
      },
      async finish(id) {
        opened.push(id);
      },
    },
    toast: (text) => toasts.push(text),
    openMatch: () => assert.fail('不应要求重新选集'),
    act: async (name, fn) => {
      try {
        await fn();
      } catch (e) {
        toasts.push(e.message);
      }
    },
  };
  vm.runInNewContext(
    part('function clock(', 'const epLabel') +
      part('function draftFor(', 'function giveBackFocus') +
      part('function finishBatch(', '// ---------- 浮层') +
      ';Object.assign(globalThis,{draftFor,draftDirty,saveDraft,finishBatch})',
    env,
  );
  return { env, batch, opened, toasts };
}
const settle = () => new Promise((r) => setTimeout(r, 5));

test('保存后立刻重建编辑框，不会拿旧内容盖掉刚写的感想', async () => {
  const { env, batch } = client();
  env.draftFor(batch, batch.rows[0]).text = '刚写的感想';
  await env.saveDraft();
  // 保存后先重画了一次界面，本机数据随后才刷新。
  env.draftFor(batch, batch.rows[0]);
  batch.rows = [{ ...batch.rows[0], text: env.stored }];
  assert.equal(env.draftDirty(), false);
  await env.saveDraft();
  assert.equal(env.stored, '刚写的感想');
});
test('批次已进入同步时，残留的编辑内容不妨碍再次打开主站', async () => {
  const { env, batch, opened, toasts } = client();
  batch.sealed = true;
  env.ui.draft = { batch: 'b', row: 'r', time: '00:05', text: '残留' };
  assert.equal(env.draftDirty(), false);
  env.finishBatch(batch);
  await settle();
  assert.deepEqual(opened, ['b']);
  assert.deepEqual(toasts, []);
});
test('连续点保存，框里的文字不来回跳', async () => {
  const { env, batch } = client();
  env.draftFor(batch, batch.rows[0]).text = '名场面';
  for (let i = 0; i < 6; i++) {
    await env.saveDraft();
    // 每次保存后都先重画，界面上看到的文字必须一直在。
    assert.equal(env.draftFor(batch, batch.rows[0]).text, '名场面');
    batch.rows = [{ ...batch.rows[0], text: env.stored }];
    assert.equal(env.draftFor(batch, batch.rows[0]).text, '名场面');
  }
  assert.equal(env.stored, '名场面');
});
