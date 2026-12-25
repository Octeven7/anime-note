import { describe, expect, it } from 'vitest';
import { curveEnd, curvePoints, groupSize } from './curvePoints';
import type { Feeling } from '../types';

const box = { left: 20, right: 580 };
const eps = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `e${i}` }));

describe('观感曲线的点', () => {
  it('任何集数，圆点加描边都不重叠，也不出框', () => {
    for (const n of [1, 2, 12, 13, 24, 28, 50, 60, 61, 100, 126, 201, 366, 1122, 9000]) {
      const c = curvePoints(eps(n), () => 'good', box);
      const xs = c.points.map((p) => p.x);
      expect(xs.length, `${n}`).toBe(Math.ceil(n / c.size));
      for (let i = 1; i < xs.length; i++)
        expect(xs[i] - xs[i - 1], `${n} 话`).toBeGreaterThan(c.radius * 2 + c.stroke);
      expect(Math.min(...xs)).toBeGreaterThanOrEqual(box.left);
      expect(Math.max(...xs)).toBeLessThanOrEqual(box.right + 0.001);
      expect(new Set(c.points.flatMap((p) => p.episodeIds)).size).toBe(n);
    }
  });
  it('60 话以内一话一点，位置和高度与原来一致', () => {
    const list = eps(28);
    const mood = (id: string): Feeling | null =>
      id === 'e0' ? 'masterpiece' : id === 'e27' ? 'awful' : null;
    const c = curvePoints(list, mood, box);
    expect(groupSize(60)).toBe(1);
    expect(c.points.map((p) => [p.id, p.x, p.level, p.feeling])).toEqual([
      ['e0', 20, 0, 'masterpiece'],
      ['e27', 580, 4, 'awful'],
    ]);
    expect(c.radius).toBe(6);
    expect(c.line).toBe(3);
  });
  it('长篇只画到标过观感的最后一话，短番照旧画满全部集数', () => {
    const upTo = (n: number) => (id: string) =>
      Number(id.slice(1)) < n ? ('good' as const) : null;
    expect(curveEnd(eps(1155), upTo(349))).toBe(349);
    expect(curveEnd(eps(1155), upTo(5))).toBe(60);
    expect(curveEnd(eps(1155), upTo(0))).toBe(60);
    expect(curveEnd(eps(28), upTo(3))).toBe(28);
    const c = curvePoints(eps(1155).slice(0, 349), upTo(349), box);
    expect(c.size).toBe(10);
    expect(c.points.at(-1)!.x).toBeCloseTo(box.right);
  });
  it('长篇按几话取平均，没标的不算，整组没标就跳过', () => {
    expect([61, 100, 201, 366, 1122].map(groupSize)).toEqual([2, 3, 5, 10, 30]);
    const mood = (id: string): Feeling | null => {
      const i = Number(id.slice(1));
      if (i < 5) return i === 0 ? 'masterpiece' : i === 1 ? 'fair' : null;
      return i < 10 ? null : 'good';
    };
    const c = curvePoints(eps(201), mood, box);
    expect(c.points[0]).toMatchObject({ id: 'e0', level: 1, feeling: 'good' });
    expect(c.points[1].id).toBe('e10');
    expect(c.points).toHaveLength(40);
  });
});
