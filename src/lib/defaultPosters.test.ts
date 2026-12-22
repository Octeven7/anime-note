import { expect, it } from 'vitest';
import {
  assignDefaultPoster,
  DEFAULT_POSTER_COUNT,
  defaultPosterIndex,
  defaultPosterSvg,
  defaultPosterUri,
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

it('没有编号和标题时也能给出海报', () => {
  expect(defaultPosterUri(assignDefaultPoster(''))).toMatch(/^data:image\/svg\+xml,/);
});
