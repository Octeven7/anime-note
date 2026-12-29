import { openDatabase } from './database.mjs';
import { searchCatalog } from './catalog.mjs';
const db = openDatabase(undefined, { allowWatchlists: true });
try {
  const integrity = db.prepare('PRAGMA integrity_check').all();
  db.exec(
    "INSERT INTO subject_title_search(subject_title_search,rank) VALUES('integrity-check',1)",
  );
  const foreignKeys = db.prepare('PRAGMA foreign_key_check').all();
  const rankMismatch = db
    .prepare(
      `
    SELECT count(*) AS n FROM catalog_score_source s LEFT JOIN catalog_score_order o ON o.id=s.id
    WHERE o.id IS NULL OR o.score IS NOT s.score OR o.votes IS NOT s.votes OR o.bangumi_id<>s.bangumi_id
  `,
    )
    .get().n;
  const mismatch = db
    .prepare(
      'SELECT count(*) n FROM subjects s LEFT JOIN subject_search f ON f.rowid=s.rowid WHERE f.subject_id IS NULL OR f.subject_id<>s.id',
    )
    .get().n;
  if (
    integrity.some((r) => r.integrity_check !== 'ok') ||
    foreignKeys.length ||
    mismatch ||
    rankMismatch
  )
    throw new Error(
      `Integrity failure: ${JSON.stringify({ integrity, foreignKeys, mismatch, rankMismatch })}`,
    );
  const count = db.prepare('SELECT count(*) total,sum(nsfw=0) searchable FROM subjects').get();
  console.log(JSON.stringify({ integrity: 'ok', foreignKeys: 'ok', ftsRowids: 'ok', ...count }));
  const coverage = db
    .prepare(
      `
    SELECT count(*) AS searchable,
      count(*) FILTER (WHERE coalesce(r.detail_complete,0)=0) AS pendingDetails,
      count(*) FILTER (WHERE coalesce(s.image_url,'')='') AS missingPosterUrl,
      count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM subject_tags t WHERE t.subject_id=s.id)) AS withoutTags,
      count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM episodes e WHERE e.subject_id=s.id)) AS withoutEpisodes
    FROM subjects s LEFT JOIN source_records r ON r.subject_id=s.id WHERE s.nsfw=0
  `,
    )
    .get();
  console.log(JSON.stringify({ coverage }));
  for (const query of [
    'q=芙莉莲',
    'q=ぼっち',
    'year=2023&quarter=3&minScore=8&minVotes=100&tag=奇幻',
  ]) {
    const started = performance.now();
    const result = searchCatalog(db, new URLSearchParams(query));
    console.log(
      JSON.stringify({
        query,
        total: result.total,
        ms: Math.round((performance.now() - started) * 100) / 100,
        examples: result.items
          .slice(0, 3)
          .map((s) => ({ id: s.id, bangumiId: s.bangumi_id, title: s.name_cn || s.name })),
      }),
    );
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  db.close();
}
