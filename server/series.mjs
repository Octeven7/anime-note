import { transaction } from './database.mjs';
import { viewingGuides } from './series-guides.mjs';
import { publicBook } from './handbooks.mjs';
import { InputError } from './catalog.mjs';
import { ServiceError, object } from './personal.mjs';

const inverse = {
  prequel: 'sequel',
  sequel: 'prequel',
  side: 'parent',
  parent: 'side',
  summary: 'original',
  original: 'summary',
  world: 'world',
  alternateWorld: 'alternateWorld',
  adaptation: 'adaptation',
  alternateVersion: 'alternateVersion',
  character: 'character',
  collaboration: 'collaboration',
  spinoff: 'main',
  main: 'spinoff',
  related: 'related',
  hidden: 'hidden',
};
const codes = {
  1: 'adaptation',
  2: 'prequel',
  3: 'sequel',
  4: 'summary',
  5: 'original',
  6: 'side',
  7: 'character',
  8: 'world',
  9: 'alternateWorld',
  10: 'alternateVersion',
  14: 'collaboration',
  11: 'spinoff',
  12: 'main',
};
function check(db, id) {
  if (!db.prepare('SELECT 1 FROM subjects WHERE id=? AND nsfw=0').get(id))
    throw new ServiceError(404, '作品不存在', 'NOT_FOUND');
}
// Only direct edges. Never infer chronological order across adaptations or spin-offs.
export function series(db, id, { admin = false } = {}) {
  check(db, id);
  const rows = db
    .prepare(
      `WITH edges AS (
 SELECT related_id,relation_type,position,NULL kind,0 rev FROM series_links WHERE subject_id=?
 UNION ALL SELECT subject_id,relation_type,position,NULL,1 FROM series_links WHERE related_id=? AND relation_type NOT IN (14,99)
 UNION ALL SELECT related_id,NULL,position,kind,0 FROM series_overrides WHERE subject_id=?)
 SELECT s.id,s.bangumi_id bangumiId,coalesce(nullif(s.name_cn,''),s.name) title,s.air_date airDate,s.platform,s.image_url image,e.relation_type code,e.kind,e.position,e.rev
 FROM edges e JOIN subjects s ON s.id=e.related_id AND s.nsfw=0
 ORDER BY e.kind IS NULL,e.rev,e.position,e.relation_type`,
    )
    .all(id, id, id);
  const seen = new Map();
  for (const { rev, ...row } of rows) {
    if (seen.has(row.id)) continue;
    const kind = codes[row.code] || 'related';
    seen.set(row.id, {
      ...row,
      source: row.kind ? 'manual' : 'archive',
      kind: row.kind || (rev ? inverse[kind] : kind),
      reverse: !!rev,
    });
  }
  return {
    subjectId: id,
    guides: viewingGuides(db, id, admin).map(g => {
      const handbook = !admin && publicBook(db, g.key);
      return handbook ? {...g, handbook} : g;
    }),
    items: [...seen.values()]
      .filter((x) => admin || x.kind !== 'hidden')
      .sort(
        (a, b) =>
          a.position - b.position ||
          (a.airDate || '9999').localeCompare(b.airDate || '9999') ||
          a.bangumiId - b.bangumiId,
      ),
  };
}
export function overrideSeries(db, id, target, input) {
  object(input, ['kind', 'position']);
  const { kind, position = 0 } = input;
  if (
    id === target ||
    typeof kind !== 'string' ||
    (kind !== 'reset' && !Object.hasOwn(inverse, kind)) ||
    !Number.isSafeInteger(position) ||
    Math.abs(position) > 100000
  )
    throw new InputError('无效的作品关联');
  return transaction(db, () => {
    check(db, id);
    check(db, target);
    const at = new Date().toISOString();
    for (const [a, b, k] of [
      [id, target, kind],
      [target, id, inverse[kind]],
    ]) {
      if (kind === 'reset')
        db.prepare('DELETE FROM series_overrides WHERE subject_id=? AND related_id=?').run(a, b);
      else
        db.prepare(
          'INSERT INTO series_overrides VALUES(?,?,?,?,?) ON CONFLICT(subject_id,related_id) DO UPDATE SET kind=excluded.kind,position=excluded.position,updated_at=excluded.updated_at',
        ).run(a, b, k, position, at);
    }
    return series(db, id, { admin: true });
  });
}
