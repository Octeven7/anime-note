const MARKER = {
  total: /(?:全|共)\s*([零〇一二三四五六七八九十百两\d]+)\s*[集话話]/,
  seasonRange:
    /(?:第\s*[一二三四五六七八九十\d]+\s*[-~–至到]\s*[一二三四五六七八九十\d]+\s*季|(?:全|共)\s*[一二三四五六七八九十两\d]+\s*季)/,
  season: /第\s*([零〇一二三四五六七八九十百两\d]+)\s*季/,
  combined: /\bS(\d+)E(\d+(?:\.\d+)?)\b/i,
  episode:
    /第\s*([零〇一二三四五六七八九十百两\d.]+)\s*[话話集]|\bEP(?:ISODE)?[ ._-]*(\d+(?:\.\d+)?)\b/i,
};
const TAG =
  '(?:4K|8K|1080P|2160P|720P|超高清|超清|高清|HDR|简体中字|中日双语|简中|中字|未删减版|完整版|周更|日更|合集)';
const LABEL = new RegExp(
  '^(?:' + TAG + '[ \\s/+・-]*)+$|^(?:\\d{2,4}年)?\\s*\\d{1,2}月(?:新番)?$',
  'i',
);
const EDGE_TAG = new RegExp('(?:^|\\s)(?:' + TAG + ')+(?=\\s|$)', 'gi');
function titleNumber(value) {
  if (!value || /^\d+(?:\.\d+)?$/.test(value)) return value || '';
  const digits = '零一二三四五六七八九';
  let total = 0,
    digit = 0;
  for (const ch of value.replaceAll('〇', '零').replaceAll('两', '二')) {
    if (ch === '十' || ch === '百') {
      total += (digit || 1) * (ch === '十' ? 10 : 100);
      digit = 0;
    } else {
      digit = digits.indexOf(ch);
      if (digit < 0) return '';
    }
  }
  return String(total + digit);
}
function parseTitle(raw) {
  const source = raw.normalize('NFKC').trim();
  const total = source.match(MARKER.total);
  const unscoped = source.replace(MARKER.seasonRange, ' ');
  const combined = unscoped.match(MARKER.combined);
  const season = unscoped.match(MARKER.season);
  const episode = unscoped.match(MARKER.episode);
  const clean = (text) =>
    text
      .replace(MARKER.total, ' ')
      .replace(MARKER.seasonRange, ' ')
      .replace(MARKER.combined, ' ')
      .replace(MARKER.season, ' ')
      .replace(MARKER.episode, ' ')
      .replace(EDGE_TAG, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  const chunks = [
    ...source.matchAll(
      /《([^》]+)》|【([^】]+)】|「([^」]+)」|『([^』]+)』|\[([^\]]+)\]|\(([^)]+)\)/g,
    ),
  ];
  const quoted = chunks
    .filter((match) => !match[6])
    .map((match) => clean(match.slice(1).find(Boolean)))
    .find((text) => text && !LABEL.test(text));
  const rest = source.replace(/[【\[(]([^】\])]+)[】\])]/g, (full, value) =>
    LABEL.test(value.trim()) ? ' ' : full,
  );
  const plain = clean(rest)
    .split(/\s+[|\-]\s+|\|/)
    .map((part) => part.trim())
    .find((part) => part && !LABEL.test(part));
  return {
    raw: source.slice(0, 300),
    title: (quoted || plain || '').slice(0, 100),
    total: total ? Number(titleNumber(total[1])) : null,
    season: titleNumber(combined?.[1] || season?.[1]),
    episode: titleNumber(combined?.[2] || episode?.[1] || episode?.[2]),
  };
}
function parsePlaylistEntry(raw) {
  const value = raw.normalize('NFKC').trim();
  const explicit = value.match(/^(?:第)?([一二三四五六七八九十两\d]+)\s*季\s*(\d+(?:\.\d+)?)$/);
  const title = parseTitle(value);
  return {
    ...title,
    season: explicit ? titleNumber(explicit[1]) : title.season,
    episode: explicit?.[2] || title.episode || value.match(/^\d+(?:\.\d+)?$/)?.[0] || '',
  };
}
