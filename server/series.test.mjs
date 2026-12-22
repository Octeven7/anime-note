import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from './database.mjs';
import { storeBundle } from './catalog.mjs';
import { series, overrideSeries } from './series.mjs';
test('归档正反关联、人工屏蔽与恢复、重建和内容过滤', (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const [a, b, c] = [1, 2, 3].map((id) =>
    storeBundle(db, {
      subject: { id, type: 2, name: '动画' + id },
      episodes: [],
      persons: [],
      characters: [],
    }),
  );
  for (const n of [1, 2, 3, 4])
    db.prepare("INSERT INTO archive_records VALUES('subject-relations',?,?)").run(
      String(n),
      JSON.stringify({ subject_id: 1, related_subject_id: n, relation_type: 3, order: n }),
    );
  const rebuild = () =>
    db.exec('DELETE FROM series_links; INSERT INTO series_links SELECT * FROM archive_series');
  rebuild();
  assert.equal(series(db, a).items.length, 2);
  assert.equal(series(db, b).items[0].kind, 'prequel');
  overrideSeries(db, a, b, { kind: 'hidden' });
  rebuild();
  assert.equal(series(db, b).items.length, 0);
  assert.equal(series(db, b, { admin: true }).items[0].kind, 'hidden');
  overrideSeries(db, a, b, { kind: 'side' });
  assert.equal(series(db, b).items[0].kind, 'parent');
  overrideSeries(db, b, a, { kind: 'reset' });
  assert.equal(series(db, b).items[0].kind, 'prequel');
  for (const [code, kind] of [
    [1, 'adaptation'],
    [7, 'character'],
    [10, 'alternateVersion'],
    [14, 'collaboration'],
    [99, 'related'],
  ]) {
    db.prepare('UPDATE series_links SET relation_type=? WHERE related_id=?').run(code, b);
    assert.equal(series(db, a).items.find((x) => x.id === b).kind, kind);
    assert.equal(series(db, b).items.length, code === 14 || code === 99 ? 0 : 1);
  }
  db.prepare('UPDATE subjects SET nsfw=1 WHERE id=?').run(c);
  assert.equal(series(db, a).items.length, 1);
  assert.throws(() => series(db, c), { status: 404 });
  assert.throws(() => overrideSeries(db, a, a, { kind: 'side' }));
  assert.throws(() => overrideSeries(db, a, c, { kind: 'related' }));
});
