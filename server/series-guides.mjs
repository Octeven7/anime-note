import { transaction } from './database.mjs';

export function installGuides(db, guides, source) {
  if (!['manual', 'auto'].includes(source)) throw Error('unknown source');
  return transaction(db, () => {
    const protectedKey = db.prepare(
      "SELECT 1 FROM viewing_guides WHERE key=? AND source IN ('editor','paused')",
    );
    db.prepare('DELETE FROM viewing_guides WHERE source=?').run(source);
    const head = db.prepare('INSERT INTO viewing_guides VALUES(?,?,?,?)');
    const step = db.prepare('INSERT INTO viewing_steps VALUES(?,?,?,?,?)');
    const lookup = db.prepare(
      "SELECT 1 FROM subjects WHERE bangumi_id=? AND nsfw=0 AND air_date<=date('now','+8 hours')",
    );
    for (const { key, name, note, branches } of guides) {
      if (protectedKey.get(key)) continue;
      if (!key || !name || !branches.length) throw Error('empty guide');
      head.run(key, source, name, note);
      const labels = new Set();
      for (const { label, ids } of branches) {
        if (!label || !ids.length || labels.has(label)) throw Error(name);
        labels.add(label);
        ids.forEach((raw, i) => {
          const id = Number(String(raw).replace(/\?$/, ''));
          if (!Number.isSafeInteger(id) || !lookup.get(id)) throw Error(name + ' ' + raw);
          step.run(key, label, i, id, Number(String(raw).endsWith('?')));
        });
      }
    }
  });
}

export function viewingGuides(db, id, admin = false) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='viewing_steps'").get())
    return [];
  const rows = db
    .prepare(
      `SELECT g.key,g.name,g.note,CASE WHEN g.source='editor' THEN 'manual' ELSE g.source END source,v.branch,v.optional,s.id,s.bangumi_id bgm,
    coalesce(nullif(s.name_cn,''),s.name) title,s.air_date airDate
    FROM viewing_guides g JOIN viewing_steps v ON g.key=v.guide
    LEFT JOIN subjects s ON s.bangumi_id=v.bgm AND s.nsfw=0 AND s.air_date<=date('now','+8 hours')
    WHERE g.key IN (SELECT guide FROM viewing_steps WHERE bgm=(SELECT bangumi_id FROM subjects WHERE id=?))
    AND (? OR g.source<>'paused')
    ORDER BY 4 DESC,g.key,v.rowid`,
    )
    .all(id, Number(admin));
  const all = new Map();
  for (const { key, name, note, source, branch, optional, ...item } of rows) {
    if (!all.has(key)) all.set(key, { key, name, note, source, branches: [] });
    const list = all.get(key).branches;
    if (list.at(-1)?.label !== branch) list.push({ label: branch, steps: [] });
    list.at(-1).steps.push({ ...item, optional: !!optional });
  }
  // Never silently skip an unavailable prerequisite or fall back to an automatic route.
  return [...all.values()].filter(
    (g) =>
      (admin || g.source === rows[0].source) && g.branches.every((b) => b.steps.every((x) => x.id)),
  );
}
