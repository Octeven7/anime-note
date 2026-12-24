import { expect, it } from 'vitest';
import { entryLabel, pickBranch, reasons, type Guide } from './SeriesGuide';
import { decades, sharedName, shelve, shortTitle } from './SeriesRelated';

const step = (id: string) => ({ id, bgm: 1, title: id, airDate: null });
const branches = [
  { label: '电视', steps: [step('a'), step('b')] },
  { label: '电影', steps: [step('c'), step('b')] },
];
const guide = (source: string): Guide => ({ key: 'k', name: 'n', note: '', source, branches });
const related = (id: string, kind: string, airDate: string | null = null, platform = 'TV') => ({
  id,
  bangumiId: 1,
  title: id,
  airDate,
  kind,
  platform,
});

it('理由按句拆分，集数区间和书名号不被拆开', () => {
  expect(reasons('先看本篇 1–24 话，再进入《0》。剧场版是后日谈。')).toEqual([
    '先看本篇 1–24 话，再进入《0》',
    '剧场版是后日谈',
  ]);
  expect(reasons('')).toEqual([]);
});

it('记住的路线只在包含当前作品时沿用', () => {
  expect(pickBranch(branches, 'b', '电影')).toBe(1);
  expect(pickBranch(branches, 'a', '电影')).toBe(0);
  expect(pickBranch(branches, 'c', null)).toBe(1);
  expect(pickBranch(branches, 'x', '已删除')).toBe(0);
});

it('入口区分人工推荐、自动首播排序和仅有关联', () => {
  const items = [related('a', 'sequel')];
  expect(entryLabel({ guides: [guide('manual')], items })).toBe('补番指南');
  expect(entryLabel({ guides: [guide('auto')], items })).toBe('首播顺序');
  expect(entryLabel({ guides: [], items })).toBe('系列关联');
  expect(entryLabel({ items: [] })).toBeNull();
});

const shape = (items: Parameters<typeof shelve>[0]) =>
  shelve(items).map((g) => [g.label, g.works.map((w) => w.id)]);

it('关联作品按关系归类、类内按首播时间，未知关系排在最后', () => {
  expect(
    shape([
      related('b', 'x'),
      related('w', 'world'),
      related('late', 'sequel', '2020-01-01'),
      related('early', 'sequel', '2010-01-01'),
    ]),
  ).toEqual([
    ['续作', ['early', 'late']],
    ['同一世界观', ['w']],
    ['相关', ['b']],
  ]);
});

it('作品多时才把番外拆成剧场版和 OVA，缺少类型时仍归番外', () => {
  const side = [
    related('film', 'side', null, '剧场版'),
    related('ova', 'side', null, 'OVA'),
    related('tv', 'side'),
  ];
  expect(shape(side)).toEqual([['番外', ['film', 'ova', 'tv']]]);
  const old = { ...related('old', 'side'), platform: undefined };
  expect(shape([...side, old, related('s', 'sequel'), related('p', 'prequel')])).toEqual([
    ['前传', ['p']],
    ['续作', ['s']],
    ['剧场版', ['film']],
    ['OVA', ['ova']],
    ['番外', ['tv', 'old']],
  ]);
});

it('省去多数作品共用的系列名，剩余部分看不懂时保留全名', () => {
  const titles = [
    '名侦探柯南 贝克街的亡灵',
    '名侦探柯南：零的日常',
    '名侦探柯南 M30',
    '名侦探柯南 vs Wooo',
    '魔术快斗',
  ];
  const items = titles.map((t) => related(t, 'side'));
  const name = sharedName(items);
  expect(name).toBe('名侦探柯南');
  expect(titles.map((t) => shortTitle(t, [name]))).toEqual([
    '贝克街的亡灵',
    '零的日常',
    'M30',
    '名侦探柯南 vs Wooo',
    '魔术快斗',
  ]);
  for (const rest of ['第二季', '2', '剧场版', 'PART4', 'III'])
    expect(shortTitle('某作 ' + rest, ['某作'])).toBe('某作 ' + rest);
  expect(sharedName(items.slice(2))).toBe('');
});

it('整类超过两排时按年代分段，日期未定的放最后', () => {
  const works = Array.from({ length: 13 }, (_, i) => related('w' + i, 'side', 1995 + i + '-01-01'));
  expect(decades([...works, related('tba', 'side')]).map(([l, w]) => [l, w.length])).toEqual([
    ['1990 年代', 5],
    ['2000 年代', 8],
    ['日期待定', 1],
  ]);
  expect(decades(works.slice(0, 12))).toHaveLength(1);
});
