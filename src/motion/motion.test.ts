import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flipQueue } from './flip-queue';
import { direction, familyOf } from './page';
import { landedPoint, stringPath } from '../components/FeelingCurve';
import { allWatched } from '../lib/finished';

describe('海报翻面的先后', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const run = (count: number) => {
    const queue = flipQueue(() => Date.now());
    const start = Date.now();
    const done: { i: number; t: number }[] = [];
    for (let i = 0; i < count; i++)
      queue.add({
        at: () => ({ x: (i % 6) * 180, y: Math.floor(i / 6) * 280 }),
        run: () => done.push({ i, t: Date.now() - start }),
      });
    vi.advanceTimersByTime(2000);
    return done;
  };
  it('每一张都翻且只翻一次，不按排列顺序', () => {
    const order = run(24).map((d) => d.i);
    expect([...order].sort((a, b) => a - b)).toEqual(Array.from({ length: 24 }, (_, i) => i));
    expect(order).not.toEqual([...order].sort((a, b) => a - b));
  });
  it('张数再多也在限定时间内翻完', () => {
    for (const count of [6, 24, 96]) expect(run(count).at(-1)!.t).toBeLessThanOrEqual(400);
  });
  it('离开页面的那张会从队里撤掉', () => {
    const queue = flipQueue(() => Date.now());
    const flipped = vi.fn();
    queue.add({ at: () => ({ x: 0, y: 0 }), run: flipped })();
    vi.advanceTimersByTime(1000);
    expect(flipped).not.toHaveBeenCalled();
  });
});

describe('转场方向', () => {
  it('同一处的不同标签不算换页', () => {
    expect(familyOf('/notes')).toBe(familyOf('/library/reviews'));
    expect(familyOf('/settings/data')).toBe('/settings');
    expect(familyOf('/subject/a')).not.toBe(familyOf('/subject/b'));
  });
  it('按主导航的左右顺序走', () => {
    expect(direction('/catalog', '/schedule')).toBe(1);
    expect(direction('/settings', '/library')).toBe(-1);
  });
});

describe('曲线新点', () => {
  const p = (id: string, x: number, y: number) => ({ id, x, y }) as never;
  it('只在恰好落下一个点时播放', () => {
    expect(landedPoint([p('a', 0, 1)], [p('a', 0, 1), p('b', 1, 2)])).toBe('b');
    expect(landedPoint([p('a', 0, 1)], [p('a', 0, 3)])).toBe('a');
    expect(landedPoint([p('a', 0, 1)], [p('a', 0, 1)])).toBeNull();
    expect(landedPoint([], [p('a', 0, 1), p('b', 1, 2)])).toBeNull();
  });
  it('静止时是直线', () => {
    expect(stringPath([p('a', 0, 1), p('b', 4, 2)])).toBe('M0 1L4 2');
  });
});

describe('全部看完的判断', () => {
  const today = new Date('2026-06-01T12:00:00');
  const eps = (dates: (string | null)[]) =>
    dates.map((air_date, i) => ({ id: `e${i}`, air_date })) as never;
  const all = new Set(['e0', 'e1']);
  const show = { totalEpisodes: 2, air_date: '2026-04-01' } as never;
  it('播完并且每话都看过才算', () => {
    expect(allWatched(show, eps(['2026-04-01', '2026-05-01']), all, today)).toBe(true);
    expect(allWatched(show, eps(['2026-04-01', '2026-05-01']), new Set(['e0']), today)).toBe(false);
  });
  it('还没播完、章节不全、总话数未知都不算', () => {
    expect(allWatched(show, eps(['2026-04-01', '2026-07-01']), all, today)).toBe(false);
    expect(allWatched(show, eps(['2026-04-01']), all, today)).toBe(false);
    expect(
      allWatched({ totalEpisodes: null, air_date: null } as never, eps([null, null]), all, today),
    ).toBe(false);
  });
  it('缺单集日期时，开播满一年才算', () => {
    expect(allWatched(show, eps([null, null]), all, today)).toBe(false);
    expect(
      allWatched(
        { totalEpisodes: 2, air_date: '2010-04-01' } as never,
        eps([null, null]),
        all,
        today,
      ),
    ).toBe(true);
  });
});
