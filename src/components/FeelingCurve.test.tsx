import { it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { FeelingCurve, type EpisodeSummary } from './FeelingCurve';
import { episodeCellState } from './EpisodeGrid';
import type { Episode, Feeling } from '../types';

const ep = (sort: number) => ({ id: `e${sort}`, sort, type: 0 }) as Episode;
const summary = (entries: [number, Feeling][]) =>
  new Map<string, EpisodeSummary>(
    entries.map(([sort, feeling]) => [
      `e${sort}`,
      { episodeId: `e${sort}`, noteCount: 1, feeling, spoiler: false },
    ]),
  );
const buttons = (html: string) =>
  [...html.matchAll(/<button[^>]*class="([^"]*)"[^>]*aria-label="([^"]*)"/g)].map((m) => ({
    className: m[1],
    label: m[2],
  }));

it('前两话仅已看、第三话已看且有观感时，三格都能识别为已看，第三格同时带观感', () => {
  const html = renderToStaticMarkup(
    <FeelingCurve
      episodes={[ep(1), ep(2), ep(3)]}
      summary={summary([[3, 'good']])}
      watched={new Set(['e1', 'e2', 'e3'])}
      onSelect={() => {}}
    />,
  );
  const cells = buttons(html);
  expect(cells).toHaveLength(3);
  for (const cell of cells) expect(cell.className).toContain('is-seen');
  expect(cells[2].className).toContain('feel-3');
  expect(cells[2].label).toBe('第 3 话，已看，观感：好看');
  expect(cells[0].label).toBe('第 1 话，已看');
});

it('续作编号 22/23：第 22 话仅已看，第 23 话已看且为神回', () => {
  const html = renderToStaticMarkup(
    <FeelingCurve
      episodes={[ep(22), ep(23), ep(24)]}
      summary={summary([[23, 'masterpiece']])}
      watched={new Set(['e22', 'e23'])}
      nextId="e24"
      selectedId="e23"
      onSelect={() => {}}
    />,
  );
  const [e22, e23, e24] = buttons(html);
  expect(e22.className.split(' ')).toEqual(['episode-cell', 'is-seen']);
  expect(e23.className.split(' ')).toEqual(['episode-cell', 'feel-4', 'is-seen', 'is-selected']);
  expect(e23.label).toBe('第 23 话，已看，观感：神回');
  expect(e24.label).toBe('第 24 话，下一话');
  expect(e24.className).toContain('is-next');
});

it('长篇合成较少的点，格子只展开正在看的 100 话，统计按话数算', () => {
  const list = Array.from({ length: 201 }, (_, i) => ep(i + 1));
  const html = renderToStaticMarkup(
    <FeelingCurve
      episodes={list}
      summary={summary(list.map((e) => [e.sort, e.sort % 4 ? 'good' : 'masterpiece']))}
      watched={new Set(list.slice(0, 149).map((e) => e.id))}
      nextId="e150"
      selectedId="e8"
      onSelect={() => {}}
    />,
  );
  const cells = buttons(html);
  expect(cells).toHaveLength(100);
  expect(cells[0].label).toContain('第 101 话');
  expect([...html.matchAll(/aria-expanded="(\w+)"/g)].map((m) => m[1])).toEqual([
    'false',
    'true',
    'false',
  ]);
  const text = html.replace(/<[^>]+>/g, '');
  expect(text).toContain('第 1–100 话已看完');
  expect(text).toContain('第 101–200 话已看 49 / 100');
  expect(text).toContain('第 201 话未看');
  expect(html.match(/class="feel-dot /g)).toHaveLength(41);
  expect(html).toContain('已标观感 201 话 · 神回 50 · 每点为 5 话平均');
  expect(html).toContain('pathLength="1"');
});

it('长篇里预览落在合并后的位置，60 话以内仍按那一话的观感画', () => {
  const draw = (n: number) => {
    const list = Array.from({ length: n }, (_, i) => ep(i + 1));
    const html = renderToStaticMarkup(
      <FeelingCurve
        episodes={list}
        summary={summary(list.slice(1).map((e) => [e.sort, 'good']))}
        watched={new Set()}
        preview={{ episodeId: 'e1', feeling: 'awful' }}
        onSelect={() => {}}
      />,
    );
    return html
      .match(/<g class="feel-ghost".*?<circle cx="([\d.]+)" cy="([\d.]+)"/)!
      .slice(1)
      .map(Number);
  };
  expect(draw(28)).toEqual([20, 108]);
  // 四话好看加一话烂透了，平均 1.6
  expect(draw(201)[0]).toBe(20);
  expect(draw(201)[1]).toBeCloseTo(12 + 1.6 * 24);
});

it('100 话以内不出现分段', () => {
  const list = Array.from({ length: 100 }, (_, i) => ep(i + 1));
  const html = renderToStaticMarkup(
    <FeelingCurve episodes={list} summary={summary([])} watched={new Set()} onSelect={() => {}} />,
  );
  expect(buttons(html)).toHaveLength(100);
  expect(html).not.toContain('aria-expanded');
});

it('未看且无观感的话数读作未看；有观感但被手动标为未看时只读观感', () => {
  expect(episodeCellState(ep(5), null, false).label).toBe('第 5 话，未看');
  const manual = episodeCellState(ep(6), 'weak', false, 'e6');
  expect(manual.label).toBe('第 6 话，观感：不太行，下一话');
  expect(manual.className).not.toContain('is-seen');
});
