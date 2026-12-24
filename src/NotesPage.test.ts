import { it, expect } from 'vitest';
import { readShelfQuery, shelfProgress, shelfUrl } from './NotesPage';

it('书架按已看/总集数计算进度，续作编号不影响计数', () => {
  const p = shelfProgress(9, 13);
  expect(p.label).toBe('已看 9 / 13 集');
  expect(p.percent).toBeCloseTo(69.23, 1);
  expect(shelfProgress(20, 12).percent).toBe(100);
});

it('总集数未知时不显示为 0%', () => {
  const p = shelfProgress(4, null);
  expect(p.percent).toBeNull();
  expect(p.label).toBe('已看 4 集 · 总集数未知');
  expect(shelfProgress(undefined, 0).label).toBe('已看 0 集 · 总集数未知');
});

it('书架筛选从地址读取，缺省交给默认在看，非法值忽略', () => {
  expect(readShelfQuery('')).toEqual({ status: null, page: 1 });
  expect(readShelfQuery('status=done&page=3')).toEqual({ status: 'done', page: 3 });
  expect(readShelfQuery('status=all')).toEqual({ status: '', page: 1 });
  expect(readShelfQuery('status=evil&page=-2')).toEqual({ status: null, page: 1 });
  expect(shelfUrl('', 1)).toBe('#/library?status=all');
  expect(shelfUrl('doing', 2)).toBe('#/library?status=doing&page=2');
});
