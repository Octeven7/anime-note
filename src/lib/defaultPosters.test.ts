import { expect, it } from 'vitest';
import {
  assignDefaultPoster,
  DEFAULT_POSTER_COUNT,
  defaultPosterIndex,
  defaultPosterSvg,
  rememberPosterSeed,
  subjectDefaultPoster,
  upcomingDefaultPosters,
} from './defaultPosters';

it('同一部番剧固定一张，不同番剧会用到全部款式', () => {
  expect(defaultPosterIndex(876)).toBe(defaultPosterIndex(876));
  const used = new Set(Array.from({ length: 400 }, (_, i) => defaultPosterIndex(i + 1)));
  expect(used.size).toBe(DEFAULT_POSTER_COUNT);
});

it('相邻 7 张不撞款，再次询问结果不变', () => {
  const list = Array.from({ length: 200 }, (_, i) => assignDefaultPoster('row' + i));
  for (let i = 0; i + 7 <= list.length; i++) expect(new Set(list.slice(i, i + 7)).size).toBe(7);
  expect(assignDefaultPoster('row3')).toBe(list[3]);
});

it('每张都是格式正确、不引用外部资源的 SVG', () => {
  for (let i = 0; i < DEFAULT_POSTER_COUNT; i++) {
    const svg = defaultPosterSvg(i);
    expect(svg).not.toMatch(/undefined|NaN|\[object/);
    expect(svg.replace('http://www.w3.org/2000/svg', '')).not.toMatch(/https?:|<image|<script/);
    expect((svg.match(/<g\b/g) || []).length).toBe((svg.match(/<\/g>/g) || []).length);
  }
});

it('嵌进同一页面时，不同款的渐变编号不重复', () => {
  const ids = Array.from({ length: DEFAULT_POSTER_COUNT }, (_, i) =>
    [...defaultPosterSvg(i).matchAll(/id="([^"]+)"/g)].map((m) => m[1]),
  ).flat();
  expect(new Set(ids).size).toBe(ids.length);
  for (let i = 0; i < DEFAULT_POSTER_COUNT; i++) {
    const svg = defaultPosterSvg(i);
    for (const [, ref] of svg.matchAll(/url\(#([^)]+)\)/g)) expect(svg).toContain(`id="${ref}"`);
  }
});

it('占位卡片的款式由随后加载的番剧按顺序接手', () => {
  const plan = upcomingDefaultPosters(10);
  expect(upcomingDefaultPosters(10)).toEqual(plan);
  expect(Array.from({ length: 10 }, (_, i) => assignDefaultPoster('late' + i))).toEqual(plan);
});

it('从列表点进详情，占位海报是同一款', () => {
  rememberPosterSeed('subject_x', 4242);
  expect(subjectDefaultPoster('subject_x')).toBe(assignDefaultPoster(4242));
});
