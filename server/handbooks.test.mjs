import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from './database.mjs';
import { storeBundle } from './catalog.mjs';
import { installGuides } from './series-guides.mjs';
import { series } from './series.mjs';
import { feedback, inbox } from './series-admin.mjs';
import { saveBook, readBook } from './handbooks.mjs';
test('指南拆集、版本、回退、内部字段隔离与反馈绑定', (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const id = storeBundle(db, {
    subject: { id: 1, type: 2, name: '番', date: '2020-01-01' },
    episodes: [0, 1].map((type) => ({ id: 100 + type, type, sort: 23, name: '集' })),
    characters: [],
    persons: [],
  });
  installGuides(
    db,
    [{ key: 'test', name: '番', note: '', branches: [{ label: '默认', ids: [1] }] }],
    'manual',
  );
  const doc = {
    intro: '介绍',
    pick: '推荐',
    internal: '考据',
    pending: '',
    defaultPlan: 'default',
    relations: [{ from: 'a', to: 'b', kind: '分歧', why: '理由' }],
    steps: ['normal', 'beta'].map((id, i) => ({
      id,
      bgm: 1,
      title: id,
      line: '路线',
      range: i ? 'SP:23' : '23',
      need: '建议',
      why: '理由',
      loss: '损失',
      returnTo: '',
      requires: i ? 'normal' : '',
    })),
    plans: [
      {
        id: 'default',
        name: '方案',
        forWhom: '新手',
        why: '理由',
        cost: '代价',
        order: ['normal', 'beta'],
      },
    ],
  };
  const read = () => series(db, id).guides[0].handbook;
  const save = (revision, action, document = doc) =>
    saveBook(db, 'test', { revision, action, document });
  assert.equal(read(), undefined);
  save(0, 'active');
  assert.deepEqual(
    read().steps.map((x) => x.episodes),
    [[100], [101]],
  );
  assert.equal(read().internal, undefined);
  assert.equal(read().pending, undefined);
  const message = { id, key: 'test', version: 1, planId: 'default', stepId: 'beta', body: '反馈' };
  feedback(db, 'local-user', message);
  assert.equal(inbox(db, new URLSearchParams()).items[0].stepId, 'beta');
  assert.throws(() => feedback(db, 'local-user', { ...message, stepId: 'x', body: 'bad' }));
  const pending = { ...doc, pending: '待核', pick: '草稿' };
  save(1, 'draft', pending);
  assert.equal(read().pick, '推荐');
  assert.throws(() => save(1, 'active'), { status: 409 });
  assert.throws(() => save(2, 'active', pending), /待核/);
  const overlap = structuredClone(doc);
  overlap.steps[1].range = '23';
  assert.throws(() => save(2, 'active', overlap), /重复集段/);
  overlap.steps[1].range = 'SP:24';
  assert.throws(() => save(2, 'active', overlap), /核对集段/);
  const reversed = structuredClone(doc);
  reversed.plans[0].order.reverse();
  assert.throws(() => save(2, 'active', reversed), /前置/);
  save(2, 'paused');
  assert.equal(read(), undefined);
  const old = readBook(db, 'test', 1);
  save(old.revision, 'active', old.document);
  assert.equal(read().version, 4);
  assert.throws(() => feedback(db, 'local-user', { ...message, body: '旧版' }), /刷新/);
  db.exec('DELETE FROM episodes');
  assert.equal(read(), undefined);
});
