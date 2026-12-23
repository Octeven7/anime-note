import { describe, expect, it } from 'vitest';
import {
  clash,
  draftQuery,
  isBroken,
  matchesFilter,
  matchesText,
  placeAt,
  sitePage,
  type SearchTerm,
} from './searchTerms';

const work = (bgm: number, position: number | null = null) => ({
  bgm,
  position,
  id: 'subject_' + bgm,
  title: '番' + bgm,
  airDate: null,
  votes: 1,
});
const term = (extra: Partial<SearchTerm> = {}): SearchTerm => ({
  id: 1,
  term: '火力少年王',
  note: '',
  enabled: true,
  revision: 1,
  createdAt: '',
  updatedAt: '',
  works: [work(622288)],
  ...extra,
});

describe('搜索词位置', () => {
  it('名次被占时原来的依次后移，不碰其他番剧', () => {
    const next = placeAt([work(1, 3), work(2, 4), work(3, 9), work(4)], 4, 3);
    expect(next.map((w) => w.position)).toEqual([4, 5, 9, 3]);
    expect(clash(next)).toBeNull();
  });
  it('可恢复自动，也能找出重复名次', () => {
    expect(placeAt([work(1, 3)], 1, null)[0].position).toBeNull();
    expect(clash([work(1, 3), work(2, 3)])).toBe(3);
  });
  it('换算正式站页码与预览参数', () => {
    expect([1, 25, 26, 80].map(sitePage)).toEqual([1, 1, 2, 4]);
    expect(draftQuery([work(1, 6), work(2)])).toBe('1:6,2');
  });
});
describe('搜索词检查', () => {
  it('只把访客搜不到的启用词算作问题', () => {
    const missing = [{ ...work(9), id: null, title: null, issue: 'missing' as const }];
    expect(isBroken(term({ works: missing }))).toBe(true);
    expect(isBroken(term({ works: missing, enabled: false }))).toBe(false);
    expect(isBroken(term({ works: [{ ...work(9), issue: 'redundant' }] }))).toBe(false);
    expect(matchesFilter(term({ works: [{ ...work(9), issue: 'redundant' }] }), 'redundant')).toBe(
      true,
    );
  });
  it('可按词、番名、备注和编号查找', () => {
    const t = term({ note: '社区外号' });
    for (const q of ['火力', '番622288', '外号', '#622288', ''])
      expect(matchesText(t, q)).toBe(true);
    expect(matchesText(t, '骨王')).toBe(false);
  });
});
