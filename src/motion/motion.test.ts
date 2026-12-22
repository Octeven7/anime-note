import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flipQueue } from './flip-queue';
import { direction, familyOf } from './page';
import { landedPoint, stringPath } from '../components/FeelingCurve';
import { finalEpisode, justFinished } from '../lib/finished';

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

describe('看完的判断', () => {
  const today = new Date('2026-06-01T12:00:00');
  const eps = [
    { id: 'e0', air_date: null },
    { id: 'e1', air_date: '2026-05-01' },
  ];
  const undated = eps.map((e) => ({ ...e, air_date: null }));
  it('章节收全时认最后一话，没收全不算', () => {
    expect(finalEpisode({ totalEpisodes: 2, air_date: '2026-04-01' }, eps, today)?.id).toBe('e1');
    expect(finalEpisode({ totalEpisodes: 12, air_date: '2026-04-01' }, eps, today)).toBeNull();
    expect(finalEpisode({ totalEpisodes: 2, air_date: null }, [])).toBeNull();
  });
  it('最后一话播出当天起才算，按日本日期', () => {
    const show = { totalEpisodes: 2, air_date: '2026-04-01' };
    expect(finalEpisode(show, eps, new Date('2026-04-30T14:59:00Z'))).toBeNull();
    expect(finalEpisode(show, eps, new Date('2026-04-30T15:01:00Z'))?.id).toBe('e1');
  });
  it('缺单集日期时，开播满一年才算播完', () => {
    expect(finalEpisode({ totalEpisodes: 2, air_date: '2026-04-01' }, undated, today)).toBeNull();
    expect(finalEpisode({ totalEpisodes: 2, air_date: '2010-04-01' }, undated, today)?.id).toBe(
      'e1',
    );
  });
  it('总话数未知时，开播满一年才算收全', () => {
    expect(finalEpisode({ totalEpisodes: null, air_date: '2026-04-01' }, eps, today)).toBeNull();
    expect(finalEpisode({ totalEpisodes: null, air_date: '2010-04-01' }, eps, today)?.id).toBe(
      'e1',
    );
  });
  it('总话数未知的老番不能在明确的播出日期之前庆祝', () => {
    const show = { totalEpisodes: null, air_date: '2010-04-01' };
    expect(finalEpisode(show, eps, new Date('2026-04-30T14:59:59Z'))).toBeNull();
    expect(finalEpisode(show, eps, new Date('2026-04-30T15:00:00Z'))?.id).toBe('e1');
  });
  it('缺日期的周年界限同样按日本零点算', () => {
    const show = { totalEpisodes: null, air_date: '2025-05-01' };
    expect(finalEpisode(show, undated, new Date('2026-04-30T14:59:59Z'))).toBeNull();
    expect(finalEpisode(show, undated, new Date('2026-04-30T15:00:00Z'))?.id).toBe('e1');
  });
  it('标记或记录最后一话都算，刚打开页面不算', () => {
    const none = { watched: false, notes: 0 };
    expect(justFinished(none, { watched: true, notes: 1 })).toBe(true);
    expect(justFinished({ watched: true, notes: 0 }, { watched: true, notes: 1 })).toBe(true);
    expect(justFinished(null, { watched: true, notes: 1 })).toBe(false);
    expect(justFinished({ watched: true, notes: 1 }, { watched: true, notes: 1 })).toBe(false);
    expect(justFinished({ watched: true, notes: 1 }, none)).toBe(false);
  });
});
