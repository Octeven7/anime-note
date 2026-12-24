import type { Episode, Subject } from '../types';

/** 资料里的播出日期是日本日期，所以「今天」也按日本算，免得在别的时区晚一天。 */
const inJapan = (d: Date) => d.toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' });

/**
 * 这部番已经播出的最后一话。章节还没收全，或最后一话还没播时返回 null，
 * 免得追平了就当成看完。中间跳过、没标记的话不影响。
 */
export function finalEpisode<T extends Pick<Episode, 'id' | 'air_date'>>(
  subject: Pick<Subject, 'totalEpisodes' | 'air_date'>,
  main: T[],
  today = new Date(),
): T | null {
  const last = main[main.length - 1];
  if (!last) return null;
  const total = subject.totalEpisodes;
  if (total && main.length < total) return null;
  const day = inJapan(today);
  if (last.air_date && last.air_date > day) return null;
  if (total && last.air_date) return last;
  // 用日本日历比较周年，避免客户端时区和夏令时改变日期。
  const cutoff = String(Number(day.slice(0, 4)) - 1) + day.slice(4);
  return subject.air_date && subject.air_date <= cutoff ? last : null;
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
