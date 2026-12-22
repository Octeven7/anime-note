import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from './database.mjs';
import { storeBundle } from './catalog.mjs';
import { series } from './series.mjs';
import { installGuides } from './series-guides.mjs';
import {
  directory,
  editable,
  saveGuide,
  feedback,
  inbox,
  resolveFeedback,
  searchWorks,
} from './series-admin.mjs';
test('管理员建立分支、暂停、恢复、冲突及重导保护，系列反馈独立收件', (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const [id] = [1, 2, 3].map((id) =>
    storeBundle(db, {
      subject: { id, type: 2, name: '番' + id, date: '2020-01-01' },
      episodes: [],
      persons: [],
      characters: [],
    }),
  );
  const seed = [{ key: 'a', name: '番', note: '', branches: [{ label: '初看', ids: [1, 2] }] }];
  installGuides(db, seed, 'auto');
  assert.equal(searchWorks(db, '番1').items[0].id, id);
  const revision = () => editable(db, series(db, id, { admin: true }).guides[0]).revision;
  const input = {
    key: 'a',
    revision: revision(),
    name: '新顺序',
    note: '提示',
    branches: [
      {
        label: '改编',
        steps: [
          { bgm: 2, optional: false },
          { bgm: 1, optional: true },
        ],
      },
    ],
  };
  saveGuide(db, input);
  assert.throws(() => saveGuide(db, input), { status: 409 });
  assert.throws(() =>
    saveGuide(db, {
      ...input,
      revision: revision(),
      branches: [...input.branches, ...input.branches],
    }),
  );
  installGuides(db, seed, 'auto');
  assert.equal(series(db, id).guides[0].name, '新顺序');
  assert.equal(directory(db).items.length, 1);
  const msg = { id, key: 'a', branch: '改编', body: '建议' };
  feedback(db, 'local-user', msg);
  assert.throws(() => feedback(db, 'local-user', msg));
  assert.throws(() => feedback(db, 'local-user', { ...msg, branch: '错误' }));
  assert.throws(() => feedback(db, 'local-user', { ...msg, user_id: 'other' }));
  assert.equal(db.prepare('SELECT count(*) n FROM feedback').get().n, 0);
  const box = inbox(db, new URLSearchParams());
  assert.equal(box.open, 1);
  resolveFeedback(db, { id: box.items[0].id, status: 'done' });
  assert.equal(inbox(db, new URLSearchParams('status=done')).total, 1);
  saveGuide(db, { ...input, revision: revision(), paused: true });
  installGuides(db, seed, 'auto');
  assert.equal(series(db, id).guides.length, 0);
  assert.throws(() => feedback(db, 'local-user', { ...msg, body: 'test' }));
  saveGuide(db, { ...input, revision: revision(), paused: false });
  assert.equal(series(db, id).guides[0].branches[0].steps[1].optional, true);
  const created = saveGuide(db, { ...input, key: null, revision: null });
  assert.notEqual(created.key, 'a');
  assert.equal(series(db, id).guides.length, 2);
});
