import { expect, it } from 'vitest';
import {
  currentMarks,
  groupRelations,
  outsideNote,
  pickPlan,
  planScale,
  planSteps,
  rangeLabel,
  splitExtras,
  splitStages,
  usableHandbook,
  type Handbook,
} from './SeriesHandbook';

const step = (id: string, subjectId: string, range = '') => ({
  id,
  subjectId,
  subjectTitle: subjectId,
  bgm: 1,
  episodes: [],
  title: id,
  line: '',
  range,
  need: '必看',
  why: '',
  loss: '',
  returnTo: '',
  requires: '',
});
const plan = (id: string, order: string[]) => ({
  id,
  name: id,
  forWhom: '',
  why: '',
  cost: '',
  order,
});
const book: Handbook = {
  version: 1,
  intro: '',
  pick: '',
  defaultPlan: 'full',
  relations: [],
  steps: [step('tv', 's1', '1-24'), step('mind', 's1', '25-26'), step('air', 's2')],
  plans: [plan('full', ['tv', 'air', 'mind']), plan('film', ['air'])],
};

it('集段写成读者看得懂的说法，特别篇不与正篇混淆', () => {
  expect(rangeLabel('1-24')).toBe('第 1–24 话');
  expect(rangeLabel('8')).toBe('第 8 话');
  expect(rangeLabel('0-12')).toBe('第 0–12 话');
  expect(rangeLabel('SP:23')).toBe('特别篇 23');
});

it('按方案顺序取步骤，拆段的同一部只算一部', () => {
  const steps = planSteps(book, book.plans[0]);
  expect(steps.map((s) => s.id)).toEqual(['tv', 'air', 'mind']);
  expect(planScale(steps)).toBe('共 2 部作品');
});

it('集数齐全时报话数，末尾可选项另计', () => {
  const eps = (id: string, n: number, need = '必看') => ({
    ...step(id, 's1'),
    episodes: Array.from({ length: n }, (_, i) => i),
    need,
  });
  const steps = [eps('a', 24), eps('b', 1, '建议'), eps('c', 1, '可选')];
  expect(planScale(steps)).toBe('共 25 话，另有 1 项可选');
  expect(splitExtras(steps).extras.map((s) => s.id)).toEqual(['c']);
  const film = { ...step('f', 's2'), line: '新剧场版' };
  expect(planScale([eps('a', 28), film])).toBe('共 28 话和 1 部电影');
  expect(planScale([film])).toBe('共 1 部电影');
  // 有一部说不清集数时，不报会让人误解的话数
  expect(planScale([eps('a', 28), film, step('x', 's3')])).toBe('共 3 部作品');
  // 中间的可选项留在原位，全可选时仍保留第一步
  expect(splitExtras([eps('a', 1), eps('b', 1, '可选'), eps('c', 1)]).extras).toEqual([]);
  expect(splitExtras([eps('a', 1, '可选'), eps('b', 1, '可选')]).main).toHaveLength(1);
});

it('当前作品拆成多段时不整片高亮，只标每段开头', () => {
  const steps = [step('a', 's1'), step('b', 's1'), step('c', 's2'), step('d', 's1')];
  expect(currentMarks(steps, 's1').map((m) => m.tag)).toEqual([true, false, false, true]);
  expect(currentMarks(steps, 's1').some((m) => m.highlight)).toBe(false);
  expect(currentMarks(steps, 's2')[2]).toEqual({ tag: true, highlight: true });
});

it('同一起点的关系归到一组', () => {
  const r = (from: string, to: string) => ({ from, to, kind: '', why: '' });
  expect(
    groupRelations([r('本篇', 'a'), r('结尾', 'c'), r('本篇', 'b')]).map(([from, x]) => [
      from,
      x.map((y) => y.to),
    ]),
  ).toEqual([
    ['本篇', ['a', 'b']],
    ['结尾', ['c']],
  ]);
});

it('当前作品不在方案里时指出去处', () => {
  expect(outsideNote(book, book.plans[0], 's1')).toBe('');
  expect(outsideNote(book, book.plans[1], 's1')).toContain('「full」');
  expect(outsideNote(book, book.plans[0], 's9')).toContain('比较路线与版本');
});

it('长路线按阶段分段，编号连续；短路线不分段', () => {
  const lines = [...'甲乙乙丙丙丙乙乙乙'];
  const long = lines.map((line, i) => ({ ...step('s' + i, 's' + i), line }));
  expect(splitStages(long).map((s) => [s.name, s.start, s.steps.length])).toEqual([
    ['甲', 0, 1],
    ['乙', 1, 2],
    ['丙', 3, 3],
    ['乙', 6, 3],
  ]);
  expect(splitStages(long.slice(0, 8))).toHaveLength(1);
});

it('记住的方案失效时回到默认推荐', () => {
  expect(pickPlan(book, 'film')).toBe('film');
  expect(pickPlan(book, '旧版')).toBe('full');
  expect(pickPlan(book, null)).toBe('full');
});

it('缺字段、默认方案失效或步骤引用缺失时不使用指南', () => {
  expect(usableHandbook(book)).toBe(true);
  expect(usableHandbook(undefined)).toBe(false);
  expect(usableHandbook({ ...book, defaultPlan: 'x' })).toBe(false);
  expect(usableHandbook({ ...book, plans: [plan('full', ['tv', 'gone'])] })).toBe(false);
});
