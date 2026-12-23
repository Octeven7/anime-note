export const SITE_PAGE = 25;
export type Issue = 'missing' | 'hidden' | 'redundant' | null;
export type LinkedWork = {
  bgm: number;
  position: number | null;
  id: string | null;
  title: string | null;
  airDate: string | null;
  votes: number | null;
  issue?: Issue;
};
export type SearchTerm = {
  id: number;
  term: string;
  note: string;
  enabled: boolean;
  revision: number;
  createdAt: string;
  updatedAt: string;
  works: LinkedWork[];
};
export type TermFilter = 'all' | 'broken' | 'placed' | 'redundant' | 'off';

/** 访客搜这个词时，有番剧出不来。停用的词不算问题。 */
export const isBroken = (t: SearchTerm) =>
  t.enabled &&
  (!t.works.length || t.works.some((w) => w.issue === 'missing' || w.issue === 'hidden'));
const isRedundant = (t: SearchTerm) =>
  t.enabled && !isBroken(t) && t.works.some((w) => w.issue === 'redundant');

export function matchesFilter(t: SearchTerm, filter: TermFilter) {
  if (filter === 'broken') return isBroken(t);
  if (filter === 'redundant') return isRedundant(t);
  if (filter === 'placed') return t.works.some((w) => w.position !== null);
  if (filter === 'off') return !t.enabled;
  return true;
}
export function matchesText(t: SearchTerm, text: string) {
  const wanted = text.normalize('NFKC').trim().toLowerCase();
  return (
    !wanted ||
    [t.term, t.note, ...t.works.flatMap((w) => [w.title ?? '', '#' + w.bgm])].some((value) =>
      value.normalize('NFKC').toLowerCase().includes(wanted),
    )
  );
}

/** 把一部番放到指定名次。名次被占时，原来的依次往后让。 */
export function placeAt<T extends { bgm: number; position: number | null }>(
  works: T[],
  bgm: number,
  position: number | null,
): T[] {
  const moved = new Map<number, number | null>([[bgm, position]]);
  if (position !== null) {
    let next = position;
    for (;;) {
      const holder = works.find((w) => !moved.has(w.bgm) && w.position === next);
      if (!holder) break;
      moved.set(holder.bgm, ++next);
    }
  }
  return works.map((w) => (moved.has(w.bgm) ? { ...w, position: moved.get(w.bgm)! } : w));
}
/** 手动填写时允许暂时撞车，保存前要解决。 */
export function clash(works: { bgm: number; position: number | null }[]) {
  const seen = new Set<number>();
  for (const { position } of works) {
    if (position === null) continue;
    if (seen.has(position)) return position;
    seen.add(position);
  }
  return null;
}
export const sitePage = (position: number) => Math.ceil(position / SITE_PAGE);
export const draftQuery = (works: { bgm: number; position: number | null }[]) =>
  works.map((w) => w.bgm + (w.position ? ':' + w.position : '')).join(',');
