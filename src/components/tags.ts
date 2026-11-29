/**
 * 标签清洗：去掉和“类型”重复的平台词、年份季度、过短的英文缩写，
 * 以及（给定作品时）与作品名、制作公司重复的标签。找番推荐、背景气泡和详情页共用。
 */
/** 只保留文字和数字，用于比较“~after-story~”与“～AFTER STORY～”这类写法不同的同一词。 */
const squash = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const PLATFORM = new Set([
  'tv',
  'ova',
  'oad',
  'web',
  '剧场版',
  '短片',
  '动态漫画',
  '动画',
  'tv动画',
  '其他',
]);

export function isNoiseTag(tag: string, context: string[] = []) {
  const key = tag.trim().toLowerCase();
  if (!key || PLATFORM.has(key)) return true;
  if (/^\d{4}(年(\d{1,2}月)?)?$/.test(key) || /^\d{4}\s*[冬春夏秋]/.test(key)) return true;
  if (/^[a-z0-9~\-_.]{1,2}$/.test(key)) return true;
  const bare = squash(key);
  return context.some((c) => {
    const text = squash(c || '');
    return !!text && !!bare && (text === bare || (bare.length >= 3 && text.includes(bare)));
  });
}

/** 去噪并按大小写去重，保留原顺序。 */
export function cleanTags(tags: string[], context: string[] = []) {
  const seen = new Set<string>();
  return tags.filter((t) => {
    const key = t.trim().toLowerCase();
    if (isNoiseTag(t, context) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
