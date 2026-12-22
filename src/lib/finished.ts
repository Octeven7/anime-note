import type { Episode, Subject } from '../types';

/**
 * 这部番的最后一话。章节还没收全时返回 null，免得把最新一话当成最后一话。
 * 看没看完只认这一话：中间跳过、没标记的不影响；也不看播出日期，
 * 资料里的日期常和实际差一天，能记下最后一话就说明已经看到了。
 */
export function finalEpisode<T extends Pick<Episode, 'id'>>(
  subject: Pick<Subject, 'totalEpisodes' | 'air_date'>,
  main: T[],
  today = new Date(),
): T | null {
  const last = main[main.length - 1];
  if (!last) return null;
  if (subject.totalEpisodes) return main.length >= subject.totalEpisodes ? last : null;
  // 不知道总话数：开播满一年才当作章节已经收全
  const year = new Date(today);
  year.setFullYear(year.getFullYear() - 1);
  return subject.air_date && subject.air_date <= year.toLocaleDateString('sv-SE') ? last : null;
}

export interface FinalState {
  watched: boolean;
  notes: number;
}
/** 最后一话刚被标为已看，或刚多了一条记录。before 为空表示刚打开页面，不算。 */
export const justFinished = (before: FinalState | null, now: FinalState) =>
  !!before && ((now.watched && !before.watched) || now.notes > before.notes);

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
