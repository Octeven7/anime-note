/** 本次打开网站期间看过的海报，按最近使用保留。图片只在内存里，刷新页面就没有了。 */
const LIMIT = 240;
const kept = new Map<string, string>();

export function cachedPoster(src: string | null | undefined): string | null {
  const url = src ? kept.get(src) : undefined;
  if (!src || !url) return null;
  kept.delete(src);
  kept.set(src, url);
  return url;
}
export function keepPoster(src: string, blob: Blob): string {
  const known = kept.get(src);
  if (known) return known;
  const url = URL.createObjectURL(blob);
  kept.set(src, url);
  if (kept.size > LIMIT) {
    const [oldest, old] = kept.entries().next().value!;
    kept.delete(oldest);
    // 已经画出来的图不受影响；稍等一下，让正在解码的那张读完
    setTimeout(() => URL.revokeObjectURL(old), 10_000);
  }
  return url;
}
