import type { Episode, Subject } from '../types';

/**
 * 能不能算「全部看完」：总话数已知、章节收全、最后一话已经播出，并且正篇每一话都已看。
 * 还在连载或资料不全时不算，免得追平了就庆祝。
 */
export function allWatched(
  subject: Pick<Subject, 'totalEpisodes' | 'air_date'>,
  main: Pick<Episode, 'id' | 'air_date'>[],
  watched: Set<string>,
  today = new Date(),
) {
  const total = subject.totalEpisodes;
  if (!total || !main.length || main.length < total) return false;
  if (!main.every((e) => watched.has(e.id))) return false;
  const day = today.toLocaleDateString('sv-SE');
  const last = main[main.length - 1].air_date;
  if (last) return last <= day;
  // 老番常缺单集日期：开播超过一年就当已经播完
  const year = new Date(today);
  year.setFullYear(year.getFullYear() - 1);
  return !!subject.air_date && subject.air_date <= year.toLocaleDateString('sv-SE');
}

const key = (account: string | null, id: string) =>
  `paper-screen:finished:${account ?? 'local'}:${id}`;
/** 每次看完只庆祝一次；取消已看或改回在看之后，下次看完再庆祝。 */
export function celebrated(account: string | null, id: string) {
  try {
    return localStorage.getItem(key(account, id)) === '1';
  } catch {
    return false;
  }
}
export function setCelebrated(account: string | null, id: string, value: boolean) {
  try {
    if (value) localStorage.setItem(key(account, id), '1');
    else localStorage.removeItem(key(account, id));
  } catch {
    /* 存不了就每次打开页面各算一次 */
  }
}
