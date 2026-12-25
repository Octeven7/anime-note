import type { Feeling } from '../types';

/** 纵向位置：神回在最上面 */
export const CURVE_LEVEL: Record<Feeling, number> = {
  masterpiece: 0,
  good: 1,
  fair: 2,
  weak: 3,
  awful: 4,
};
const BY_LEVEL = Object.keys(CURVE_LEVEL) as Feeling[];

/** 一话一点最多画到这么多话，再多点就小得看不清 */
const SINGLE_MAX = 60;
/** 合并后最多这么多点，间距仍大于圆点直径 */
const GROUP_MAX = 42;
const GROUP_SIZES = [2, 3, 5, 10, 20, 30, 50, 100, 200, 500];

export interface CurvePoint {
  /** 这一点里第一话的 ID */
  id: string;
  /** 这一点包含的全部话 */
  episodeIds: string[];
  x: number;
  /** 0 神回 – 4 烂透了，合并后可以是小数 */
  level: number;
  /** 圆点颜色，取最接近的一档 */
  feeling: Feeling;
}

/**
 * 曲线横向画到第几话。短番画全部；长篇只画到标过观感的最后一话，
 * 否则一千话里看了三百话，曲线会挤在左边一小截。
 */
export function curveEnd(
  episodes: { id: string }[],
  feelingOf: (id: string) => Feeling | null | undefined,
) {
  if (episodes.length <= SINGLE_MAX) return episodes.length;
  let last = episodes.length - 1;
  while (last >= 0 && !feelingOf(episodes[last].id)) last--;
  return Math.max(SINGLE_MAX, last + 1);
}

/** 一个点代表几话 */
export function groupSize(count: number) {
  if (count <= SINGLE_MAX) return 1;
  return (
    GROUP_SIZES.find((size) => Math.ceil(count / size) <= GROUP_MAX) ?? Math.ceil(count / GROUP_MAX)
  );
}

/**
 * 观感曲线上的点。集数少时一话一点；集数多时相邻几话合成一点，取平均观感，
 * 圆点和线随间距变细，任何集数都不会叠在一起。
 */
export function curvePoints(
  episodes: { id: string }[],
  feelingOf: (id: string) => Feeling | null | undefined,
  { left, right }: { left: number; right: number },
) {
  const size = groupSize(episodes.length);
  const slots = Math.max(2, Math.ceil(episodes.length / size));
  const gap = (right - left) / (slots - 1);
  const points: CurvePoint[] = [];
  for (let i = 0; i < episodes.length; i += size) {
    const group = episodes.slice(i, i + size);
    const levels = group.flatMap((ep) => {
      const f = feelingOf(ep.id);
      return f ? [CURVE_LEVEL[f]] : [];
    });
    if (!levels.length) continue;
    const level = levels.reduce((a, b) => a + b, 0) / levels.length;
    points.push({
      id: group[0].id,
      episodeIds: group.map((ep) => ep.id),
      x: left + (i / size) * gap,
      level,
      feeling: BY_LEVEL[Math.round(level)],
    });
  }
  // 圆点外面还有描边，直径加描边要小于间距
  const stroke = gap < 13 ? 1.4 : 2;
  const radius = Math.max(1.6, Math.min(6, (gap - 1 - stroke) / 2));
  return { points, size, radius, stroke, line: Math.max(1.4, Math.min(3, radius / 1.8)) };
}
