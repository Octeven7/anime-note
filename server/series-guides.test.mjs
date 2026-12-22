import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from './database.mjs';
import { storeBundle } from './catalog.mjs';
import { series, overrideSeries } from './series.mjs';
import { installGuides } from './series-guides.mjs';

test('分支和可选节点独立于档案、关系修订和自动顺序，导入失败回滚', (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const [a, b] = [1, 2, 3].map((id) =>
    storeBundle(db, {
      subject: { id, type: 2, name: '番' + id, date: '2020-01-01' },
      episodes: [],
      persons: [],
      characters: [],
    }),
  );
  const guide = { key: 'a', name: '首播', note: '', branches: [{ label: 'A', ids: [1, 2] }] };
  installGuides(db, [guide], 'auto');
  const manual = {
    ...guide,
    key: 'm',
    branches: [
      { label: '甲', ids: [2, '1?'] },
      { label: '乙', ids: [1, 3] },
    ],
  };
  installGuides(db, [manual], 'manual');
  installGuides(db, [guide], 'auto');
  overrideSeries(db, a, b, { kind: 'prequel' });
  db.exec('DELETE FROM series_links; INSERT INTO series_links SELECT * FROM archive_series');
  assert.equal(series(db, a).items[0].kind, 'prequel');
  assert.equal(series(db, a).guides.length, 1);
  assert.deepEqual(
    series(db, a).guides[0].branches.map((b) => b.steps.map((x) => x.bgm)),
    [
      [2, 1],
      [1, 3],
    ],
  );
  assert.equal(series(db, b).guides[0].branches[0].steps[1].optional, true);
  for (const ids of [[1, 1], [1, 99], []])
    assert.throws(() =>
      installGuides(db, [{ ...manual, branches: [{ label: 'A', ids }] }], 'manual'),
    );
  assert.equal(series(db, a).guides[0].key, 'm');
  db.exec("UPDATE subjects SET air_date='2999-01-01' WHERE bangumi_id=3");
  assert.deepEqual(series(db, a).guides, []);
  assert.throws(() => installGuides(db, [manual], 'manual'));
  db.exec("UPDATE subjects SET nsfw=1,air_date='2020-01-01' WHERE bangumi_id=3");
  assert.deepEqual(series(db, a).guides, []);
});
