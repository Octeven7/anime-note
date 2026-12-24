// Explicit first installation. Never replace an editor's work.
import { readFileSync } from 'node:fs';
import { openDatabase, transaction } from './database.mjs';
import { installGuides } from './series-guides.mjs';
import { overrideSeries, series } from './series.mjs';
import { saveBook } from './handbooks.mjs';
const data = JSON.parse(readFileSync(new URL('./series-038.json', import.meta.url)));
if (!process.argv[2]) throw Error('Database path required');
const db = openDatabase(process.argv[2]);
try {
  transaction(db, () => {
    for (const table of ['viewing_guides', 'series_overrides', 'handbook_versions'])
      if (db.prepare('SELECT 1 FROM ' + table + ' LIMIT 1').get())
        throw Error('Already initialized: ' + table);
    const find = db.prepare('SELECT id FROM subjects WHERE bangumi_id=? AND nsfw=0');
    for (const source of ['manual', 'auto']) installGuides(db, data[source], source);
    for (const [a, b, kind] of data.links)
      overrideSeries(db, find.get(a).id, find.get(b).id, { kind });
    for (const [key, document] of Object.entries(data.books)) {
      saveBook(db, key, { revision: 0, action: 'active', document });
      const id = find.get(document.steps[0].bgm).id;
      if (!series(db, id).guides.some((g) => g.key === key && g.handbook))
        throw Error('Missing book ' + key);
      console.log(key, id, document.plans.length);
    }
    console.log(db.prepare('SELECT source,count(*) n FROM viewing_guides GROUP BY source').all());
  });
} finally {
  db.close();
}
