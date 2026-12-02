import { it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { FeelingCurve, episodeCellState, type EpisodeSummary } from './FeelingCurve';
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

it('未看且无观感的话数读作未看；有观感但被手动标为未看时只读观感', () => {
  expect(episodeCellState(ep(5), null, false).label).toBe('第 5 话，未看');
  const manual = episodeCellState(ep(6), 'weak', false, 'e6');
  expect(manual.label).toBe('第 6 话，观感：不太行，下一话');
  expect(manual.className).not.toContain('is-seen');
});
