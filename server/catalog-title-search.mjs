import { readFileSync } from 'node:fs';
import OpenCC from 'opencc-js/t2cn';

const toSimplified = OpenCC.Converter({ from: 't', to: 'cn' });
const roman = ['i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix', 'x', 'xi', 'xii'];
const chineseDigits = new Map([...'零一二三四五六七八九'].map((digit, index) => [digit, index]));
chineseDigits.set('〇', 0);
chineseDigits.set('两', 2);

export function normalizeTitle(value) {
  const canonical = toSimplified(
    value
      .replace(/[Ⅰ-Ⅻⅰ-ⅻ]/gu, (digit) => String(((digit.codePointAt(0) - 0x2160) % 16) + 1))
      .normalize('NFKC')
      .toLowerCase(),
  );
  return canonical
    .replace(/(?<![a-z0-9])[ivx]+(?![a-z0-9])/gu, (token, offset) => {
      const number = roman.indexOf(token) + 1;
      // A bare Latin "I" in prose is a pronoun. Keep it unless it is a sequel marker.
      if (!number) return token;
      if (token === 'i') {
        const tail = canonical.slice(offset + 1);
        const afterSeason = /(?:season|part|vol(?:ume)?|第)[\s.]*$/u.test(
          canonical.slice(0, offset),
        );
        if (/[\p{L}\p{N}]/u.test(tail) && !/^[\s]*[季期篇部卷]/u.test(tail) && !afterSeason)
          return token;
      }
      return String(number);
    })
    .replace(/[一二两三四五六七八九]?十[一二三四五六七八九]?/gu, (number) => {
      const [tens, units] = number.split('十');
      return String((chineseDigits.get(tens) ?? 1) * 10 + (chineseDigits.get(units) ?? 0));
    })
    .replace(/[零〇一二两三四五六七八九]/gu, (digit) => String(chineseDigits.get(digit)))
    .replace(/[^\p{L}\p{M}\p{N}]/gu, '');
}

// These aliases are curated catalog data, with no title-specific branches in scoring.
const customAliases = new Map(
  Object.entries(
    JSON.parse(readFileSync(new URL('./custom_aliases.json', import.meta.url), 'utf8')),
  ).map(([id, entry]) => [
    Number(id),
    [...new Set(entry.aliases.map(normalizeTitle).filter(Boolean))].sort(),
  ]),
);

const characterTokens = (key) =>
  [...new Set(key)].map((character) => 'u' + character.codePointAt(0).toString(16));
const titleWriter = (db) =>
  db.prepare('INSERT INTO subject_title_keys(subject_id,key,origin,tokens) VALUES (?,?,?,?)');

function titleKeys(name, nameCn, aliases) {
  const keys = new Map();
  for (const title of aliases) {
    const key = normalizeTitle(title);
    if (key) keys.set(key, 1);
  }
  for (const title of [name, nameCn]) {
    const key = normalizeTitle(title);
    if (key) keys.set(key, 0);
  }
  return keys;
}

function insertTitleKey(insert, id, key, origin) {
  insert.run(id, key, origin, characterTokens(key).join(' '));
}

export function backfillTitleKeys(db) {
  const aliases = db.prepare('SELECT name FROM subject_aliases WHERE subject_id=?');
  const insert = titleWriter(db);
  for (const subject of db.prepare('SELECT id,name,name_cn FROM subjects').iterate()) {
    const names = aliases.all(subject.id).map(({ name }) => name);
    for (const [key, origin] of titleKeys(subject.name, subject.name_cn, names)) {
      insertTitleKey(insert, subject.id, key, origin);
    }
  }
}

export function replaceTitleKeys(db, id, bangumiId, name, nameCn, aliases) {
  const keys = titleKeys(name, nameCn, aliases);
  const previous = db
    .prepare('SELECT key,origin FROM subject_title_keys WHERE subject_id=? AND origin<2')
    .all(id);
  if (previous.length !== keys.size || !previous.every((row) => keys.get(row.key) === row.origin)) {
    db.prepare('DELETE FROM subject_title_keys WHERE subject_id=? AND origin<2').run(id);
    const insert = titleWriter(db);
    for (const [key, origin] of keys) insertTitleKey(insert, id, key, origin);
  }
  // A title may be imported after the server starts and after the alias config was loaded.
  const configured = customAliases.get(bangumiId);
  if (configured) {
    const existing = db
      .prepare('SELECT key FROM subject_title_keys WHERE subject_id=? AND origin=2')
      .all(id);
    if (
      existing.length !== configured.length ||
      !existing.every(({ key }) => configured.includes(key))
    ) {
      db.prepare('DELETE FROM subject_title_keys WHERE subject_id=? AND origin=2').run(id);
      const insert = titleWriter(db);
      for (const key of configured) insertTitleKey(insert, id, key, 2);
    }
  }
}

export function customTitleKeys(db) {
  const subjectId = db.prepare('SELECT id FROM subjects WHERE bangumi_id=?');
  const expected = [];
  for (const [bangumiId, keys] of customAliases) {
    const subject = subjectId.get(bangumiId);
    if (subject) for (const key of keys) expected.push([subject.id, key]);
  }
  const actual = new Set(
    db
      .prepare('SELECT subject_id,key FROM subject_title_keys WHERE origin=2')
      .all()
      .map(({ subject_id, key }) => JSON.stringify([subject_id, key])),
  );
  return actual.size === expected.length && expected.every((row) => actual.has(JSON.stringify(row)))
    ? null
    : expected;
}

export function refreshCustomTitleKeys(db, keys) {
  db.prepare('DELETE FROM subject_title_keys WHERE origin=2').run();
  const insert = titleWriter(db);
  for (const [id, key] of keys) insertTitleKey(insert, id, key, 2);
}

// Returns the lowest-cost window containing the entire query in order.
function subsequencePenalty(key, query) {
  const wanted = [...query];
  const starts = Array(wanted.length).fill(-1);
  let best = Infinity;
  let length = 0;
  for (const character of key) {
    // Work backward so duplicate query characters must use distinct title positions.
    for (let i = wanted.length - 1; i > 0; i--) {
      if (character !== wanted[i] || starts[i - 1] < 0) continue;
      starts[i] = starts[i - 1];
      if (i === wanted.length - 1) {
        const gap = length - starts[i] - i;
        best = Math.min(best, 24 * gap + 4 * starts[i]);
      }
    }
    if (character === wanted[0]) starts[0] = length;
    length++;
  }
  return best + Math.max(0, length - wanted.length);
}

const tierWidth = 1_000_000;
function sequelPenalty(key, query) {
  const number = query.match(/\d+$/u)?.[0];
  if (!number) return 0;
  const suffix = key.match(/(\d+)([季期篇部卷]?)$/u);
  if (suffix?.[1] !== number) return 64;
  return suffix[2] ? 32 : 0;
}

function matchScore(key, query, origin) {
  if (key === query) return origin;
  const start = key.indexOf(query);
  if (start === 0) return tierWidth + origin;
  if (start > 0) {
    return 2 * tierWidth + Math.min([...key.slice(0, start)].length * 4 + origin, tierWidth - 1);
  }
  const penalty = subsequencePenalty(key, query);
  return Number.isFinite(penalty)
    ? 3 * tierWidth + Math.min(penalty + sequelPenalty(key, query) + origin, tierWidth - 1)
    : null;
}

const registered = new WeakSet();
const ftsPhrase = (value) => '"' + value.replaceAll('"', '""') + '"';

export function titleMatches(db, query) {
  const key = normalizeTitle(query);
  if (!key) {
    return { sql: 'SELECT id AS subject_id, 0 AS match_rank FROM subjects WHERE 0', args: [] };
  }
  if (!registered.has(db)) {
    db.function('catalog_title_score', { deterministic: true }, matchScore);
    registered.add(db);
  }
  // The character index is a necessary condition only. Score verifies order and multiplicity
  // on a single title so no partial hit can cross between aliases.
  const legacy =
    [...query].length >= 3
      ? {
          sql: 'SELECT subject_id, ? FROM subject_search WHERE text MATCH ?',
          arg: ftsPhrase(query),
        }
      : { sql: 'SELECT subject_id, ? FROM subject_search WHERE instr(text,?)>0', arg: query };
  return {
    sql:
      'WITH scored AS MATERIALIZED (' +
      ' SELECT subject_id,catalog_title_score(key,?,origin) AS score FROM subject_title_keys ' +
      ' WHERE rowid IN (SELECT rowid FROM subject_title_search WHERE subject_title_search MATCH ?)' +
      ') SELECT subject_id,min(score) AS match_rank FROM (' +
      ' SELECT subject_id,score FROM scored WHERE score IS NOT NULL UNION ALL ' +
      legacy.sql +
      ') GROUP BY subject_id',
    args: [key, characterTokens(key).join(' AND '), 4 * tierWidth, legacy.arg],
  };
}
