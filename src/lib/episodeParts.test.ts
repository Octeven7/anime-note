import { describe, expect, it } from 'vitest';
import { currentPart, episodeParts, followProgress, isOpen, type PartsState } from './episodeParts';

const eps = (n: number, from = 1) =>
  Array.from({ length: n }, (_, i) => ({ id: `e${i + from}`, sort: i + from }));
const shown = (state: PartsState, count: number) =>
  Array.from({ length: count }, (_, i) => i).filter((i) => isOpen(state, i));

describe('话数分段', () => {
  it('100 话以内不分段，超过才按 100 话切，一话不多不少', () => {
    for (const n of [1, 12, 100]) expect(episodeParts(eps(n))).toHaveLength(1);
    expect(episodeParts(eps(101)).map((p) => p.label)).toEqual(['1–100', '101']);
    const long = episodeParts(eps(1155));
    expect(long).toHaveLength(12);
    expect(long.at(-1)!.label).toBe('1101–1155');
    expect(long.flatMap((p) => p.episodes)).toHaveLength(1155);
    // 续作接着上一季编号，标签写实际话数
    expect(episodeParts(eps(120, 201)).map((p) => p.label)).toEqual(['201–300', '301–320']);
    expect(episodeParts([])).toEqual([]);
  });
  it('展开下一话所在的段，全看完时展开最后一段', () => {
    const parts = episodeParts(eps(366));
    expect(currentPart(parts, 'e1')).toBe(0);
    expect(currentPart(parts, 'e100')).toBe(0);
    expect(currentPart(parts, 'e101')).toBe(1);
    expect(currentPart(parts, undefined)).toBe(3);
  });
});

describe('进度变化时的展开', () => {
  const start: PartsState = { current: 0, watched: 0, open: {} };
  it('资料加载好以后只展开正确的那段', () => {
    const loaded = followProgress(start, { current: 2, watched: 240 });
    expect(shown(loaded, 4)).toEqual([2]);
  });
  it('看完第 100 话进到下一段，刚才那段不收走', () => {
    const at = { ...start, watched: 99 };
    const moved = followProgress(at, { current: 1, watched: 100 });
    expect(shown(moved, 4)).toEqual([0, 1]);
  });
  it('自己收起的段不会因为进度变化又打开', () => {
    const closed = { ...start, watched: 99, open: { 0: false } };
    expect(shown(followProgress(closed, { current: 1, watched: 100 }), 4)).toEqual([1]);
  });
  it('进度没变时原样返回，手动展开的段保留', () => {
    const opened = { ...start, watched: 5, open: { 3: true } };
    expect(shown(opened, 4)).toEqual([0, 3]);
    expect(followProgress(opened, { current: 0, watched: 5 })).toBe(opened);
  });
});
