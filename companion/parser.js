const MARKER = {
  total:
    /(?:全|共)\s*([零〇一二三四五六七八九十百两\d]+)\s*[集话話]|(?:全|共)?\s*\d+\s*[-~–至到]\s*(\d+)\s*[话話集]全?集?|(\d+)\s*[集话]\s*全/,
  seasonRange:
    /第\s*[一二三四五六七八九十\d]+\s*[-~–+至到和及]\s*[一二三四五六七八九十\d]+\s*季|(?:全|共)\s*[一二三四五六七八九十两\d]+\s*季(?:全集)?|两季(?:全集)?/,
  season: /第\s*([零〇一二三四五六七八九十百两\d]+)\s*季/,
  combined: /\bS(\d+)E(\d+(?:\.\d+)?)\b/i,
  episode:
    /第\s*([零〇一二三四五六七八九十百两\d.]+)\s*[话話集]|更新至\s*第?\s*([零〇一二三四五六七八九十百两\d.]+)\s*[话話集]|\bEP(?:ISODE)?[ ._-]*(\d+(?:\.\d+)?)\b/i,
  episodeRange: /第?\s*\d+\s*[、,，/]\s*\d+(?:\s*[、,，/]\s*\d+)*\s*[话話集]/,
};
const TAG =
  '(?:4K(?:超高清|修复|资源|纯享|分辨率)?|8K|1080P|2160P|720P|超高清|超清|高清|HDR|杜比视界|杜比全景声|简体中字|中日双语|中日字幕|中文字幕|简中|繁体|中字|官方英配|华娱卫视国语|国语|台配|英配|粤配|未删减版?|完整版?|周更|日更|合集|BD(?:rip)?|蓝光|无水印|修复资源|特典|收藏向|已完结|音乐集|录播|全熟|速存|首发|纯享|资源|分享|网盘|下载|1080P\\+|4K\\+|高码率)';
const LABEL = new RegExp(
  '^(?:' + TAG + '[ \\s/+・·-]*)+$|^(?:\\d{2,4}年)?\\s*\\d{1,2}月(?:新番)?$|^(?:官方|动漫|正式)?(?:预告|PV|CM|OP|ED|OST|MV|AMV|MAD)\\d*$',
  'i',
);
const EDGE_TAG = new RegExp('(?:^|\\s)(?:' + TAG + ')+(?=\\s|$)', 'gi');
const NEGATIVE_WORDS =
  /预告|pv|cm|特报|先导|解说|一口气|看完|剧情|解析|详解|盘点|吐槽|影评|漫解|速看|分钟看完|推荐|安利|reaction|反应|实况|录播|人物志|剪辑|混剪|回顾|有声|听书|朗读|小说|真人|舞台|漫画|开箱|同人|cos|联名|键盘|周边|手书|mmd|资源|网盘|下载|分享|音乐|歌曲|主题曲|片头曲|片尾曲|原声|ost|amv|mad|翻唱|演奏|指弹|补档|补番|片段|精选|硬核|爆肝|高能|催泪|神作|名场面|收藏|安利向|手书|混剪|整活|二创/i;
const TAG_WORDS =
  /4K|8K|1080P|2160P|720P|超高清|超清|高清|HDR|杜比|中字|字幕|国语|台配|英配|粤配|双语|未删减|完整版|周更|日更|合集|BD|蓝光|水印|修复|特典|收藏|已完结|音乐集|录播|全熟|速存|首发|纯享|资源|分享|网盘|下载|高码率/i;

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

function tidyTitle(value) {
  let text = value
    .normalize('NFKC')
    .replace(/[~〜]/gu, ' ')
    .replace(/(?<=[\u3400-\u9fff])[-–—](?=[\u3400-\u9fff])/gu, '')
    .replace(/の/g, (m, offset, whole) => {
      // 只在“我推の孩子”这类中英混排、没有其他假名的标题里把 の 当“的”。
      if (/[\u3041-\u3096\u30a1-\u30fa]/u.test(whole.replaceAll('の', ''))) return m;
      return '的';
    })
    .replace(/\s+/gu, ' ')
    .trim();
  // 去掉常见的叙述性前缀，保留真正番名。
  text = text.replace(
    /^(?:建议所有[^，,。！!]*?[，,。！!]?|一口气(?:看完|看)?[《「『]?|耗时[^！!，,。]*?[！!，,]?|脑子丢掉[，,]?|瓶子看|老外看|特工为了[^！!。]*?[！!。]?|治愈催泪神作|10分神作[！!]?|开局就是大结局的故事见过没[？?]?[-—]?|详解[:：]?|第[一二三四五六七八九十\d]+集[｜|]\s*)/u,
    ' ',
  );
  text = text.replace(/^[《「『【\[(]+|[》」』】\])]+$/gu, '');
  text = text.replace(/(?:国语|台配|英配|粤配)(?:[／/](?:国语|台配|英配|粤配))*/gu, ' ');
  text = text.replace(/[(（][^)）]*$/u, ' ');
  text = text.replace(/\s+-\s+.*$/u, ' ');
  text = text.replace(/\s*[|｜]\s*.*$/u, ' ');
  text = text.replace(
    /\s*(?:预告|pv\d*|cm\d*|特报|先导|解说|一口气|看完|剧情|解析|详解|盘点|吐槽|影评|漫解|速看|分钟看完|推荐|安利|reaction|反应|实况|录播|人物志|剪辑|混剪|回顾|音乐|歌曲|主题曲|片头曲|片尾曲|原声|ost|amv|mad|翻唱|演奏|指弹|补档|资源|网盘|下载|分享|片段|特典|收藏|\b(?:op|ed|pv)\b).*$/iu,
    ' ',
  );
  text = text.replace(/\s*(?:全集|全)$/u, ' ');
  text = text.replace(/\s*[／/]\s*[A-Za-z][A-Za-z0-9 :+._-]*$/u, ' ');
  text = text.replace(/\s*[／/]\s*(?:国语|台配|英配|粤配|中字|字幕).*$/u, ' ');
  text = text.replace(/\s*(?:任务|第)\s*\d+\s*[<《「『][^>》」』]*[>》」』].*$/u, ' ');
  text = text.replace(/\s+(?:国语|台配|英配|粤配|中字|字幕|蓝光|高清|1080P|720P).*$/iu, ' ');
  return text.replace(/\s+/gu, ' ').trim();
}

function clean(label, text) {
  return tidyTitle(
    text
      .replace(MARKER.total, ' ')
      .replace(MARKER.episodeRange, ' ')
      .replace(MARKER.seasonRange, ' ')
      .replace(MARKER.combined, ' ')
      .replace(MARKER.season, ' ')
      .replace(MARKER.episode, ' ')
      .replace(EDGE_TAG, ' ')
      .replace(label, ' '),
  );
}

function scoreCandidate(text, quoted = false) {
  if (!text || text.length < 2 || text.length > (quoted ? 100 : 60)) return -99;
  if (/^\d+(?:\.\d+)?$/.test(text)) return /^\d{1,4}$/.test(text) ? 2 : -99;
  if (LABEL.test(text)) return -99;
  let score = 0;
  if (quoted) score += 10;
  const cjk = [...text].filter((ch) => /[\u3400-\u9fff]/u.test(ch)).length;
  const latin = [...text].filter((ch) => /[a-z0-9]/iu.test(ch)).length;
  score += Math.min(cjk, 12);
  score += Math.min(latin, 8);
  if (NEGATIVE_WORDS.test(text)) score -= 8;
  if (TAG_WORDS.test(text)) score -= 4;
  if (/^(?:第|全|共|更新至|已更新|连载|完结)/u.test(text)) score -= 4;
  if (/[！!？?]/u.test(text)) score -= 3;
  if (text.length > 30) score -= 4;
  if (/^[^\p{L}\p{N}]+$/u.test(text)) score = -99;
  return score;
}

function kindOf(source) {
  const s = source.normalize('NFKC').toLowerCase();
  if (/有声|听书|朗读|小说/u.test(s)) return 'audiobook';
  if (/预告|pv\d*|cm\d*|特报|先导|正式pv|预告片/u.test(s)) return 'trailer';
  // 标题以集号开头且没有预告/解说信号时，优先当作正片，避免“第一集｜…漫画还原”被“漫画”误判。
  if (/^(?:第\s*[一二三四五六七八九十百两\d.]+\s*[话集]|[①-⑳])/u.test(s) && !/解说|一口气|看完|reaction|录播/u.test(s))
    return 'main';
  if (
    /解说|一口气|看完|剧情|解析|详解|盘点|吐槽|影评|漫解|速看|分钟看完|推荐|安利|reaction|反应|实况|录播|人物志|剪辑|混剪|回顾|作画集|总集篇|时期形态|镜面自用|表白留念|瓶子看|老外看|新番[:：]/u.test(
      s,
    )
  )
    return 'commentary';
  if (/补档|补番|资源|网盘|下载|分享|片段/u.test(s)) return 'backfill';
  if (/\bop\b|\bed\b|ost|amv|mad|\bmv\b|翻唱|演奏|音乐|歌曲|主题曲|片头曲|片尾曲|bgm|指弹|原声/u.test(s))
    return 'music';
  if (/真人|舞台|漫画|开箱|同人|cos|联名|键盘|周边|手书|mmd|重制/u.test(s)) return 'other';
  return 'main';
}

function parseTitle(raw) {
  const source = raw.normalize('NFKC').trim();
  const totalMatch = source.match(MARKER.total);
  const totalValue = totalMatch ? (totalMatch[1] ?? totalMatch[2] ?? totalMatch[3]) : '';
  const unscoped = source.replace(MARKER.seasonRange, ' ');
  const combined = unscoped.match(MARKER.combined);
  const season = unscoped.match(MARKER.season);
  const episode = unscoped.match(MARKER.episode);
  // 括号候选：先清洗，只有标签/集号/纯数字会被排除，再按“标题相似度”挑。
  const chunks = [
    ...source.matchAll(
      /《([^》]+)》|【([^】]+)】|「([^」]+)」|『([^』]+)』|\[([^\]]+)\]|\(([^)]+)\)/g,
    ),
  ];
  const quotedCandidates = chunks
    .filter((match) => !match[6])
    .map((match) => clean(LABEL, match.slice(1).find(Boolean)))
    .filter(Boolean);
  // 去掉所有括号后的主干，再按分隔符切成候选。
  const rest = source.replace(/[《「『【\[(][^》」』】\])]*[》」』】\])]/g, ' ');
  const plain = clean(LABEL, rest)
    .split(/\s+[|｜]\s+|—{1,2}|[|｜]|\s+[/／]\s+/u)
    .map((part) => tidyTitle(part))
    .filter(Boolean);
  let title = '';
  let best = -99;
  for (const candidate of quotedCandidates) {
    const score = scoreCandidate(candidate, true);
    if (score > best) {
      best = score;
      title = candidate;
    }
  }
  for (const candidate of plain) {
    const score = scoreCandidate(candidate, false);
    if (score > best) {
      best = score;
      title = candidate;
    }
  }
  if (!title) title = tidyTitle(source);
  title = title.replace(/\s*(?:完整版|未删减版?|高清|中字|国语|台配|周更|日更)\s*$/u, '').trim();
  return {
    raw: source.slice(0, 300),
    title: title.slice(0, 100),
    total: totalValue ? Number(titleNumber(totalValue)) : null,
    season: titleNumber(combined?.[1] || season?.[1]),
    episode: titleNumber(combined?.[2] || episode?.[1] || episode?.[2] || episode?.[3]),
    kind: kindOf(source),
  };
}

function parsePlaylistEntry(raw) {
  const value = raw.normalize('NFKC').trim();
  const explicit = value.match(/^(?:第)?([一二三四五六七八九十两\d]+)\s*季\s*(\d+(?:\.\d+)?)$/);
  const title = parseTitle(value);
  const labelOnly =
    /^(?:第?\s*[\d零一二三四五六七八九十百两.]+\s*[话集]?|第\s*[一二三四五六七八九十百两\d]+\s*季\s*\d*)$/u.test(
      value,
    );
  const nonEpisode = /^(?:感谢观看|点点关注.*|补档|周更.*|预告.*|PV.*)$/iu.test(value);
  return {
    ...title,
    title: labelOnly || nonEpisode ? '' : title.title,
    season: explicit ? titleNumber(explicit[1]) : title.season,
    episode:
      explicit?.[2] ||
      title.episode ||
      (nonEpisode ? '' : value.match(/^\d+(?:\.\d+)?$/)?.[0]) ||
      '',
  };
}
