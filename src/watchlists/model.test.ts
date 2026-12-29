import { expect, it } from 'vitest';
import { ApiError } from '../lib/api';
import {
  MASCOTS,
  changedFields,
  explain,
  explainUndo,
  filterSummary,
  isFiltered,
  nameProblem,
  noFilters,
  pickQuery,
  rebase,
  samePlace,
  textLength,
  type Failure,
} from './model';

const failure = (code: string, details?: Failure['details']) =>
  Object.assign(new ApiError(409, '服务端原文', code), { details }) as Failure;

it('团子和底色配对固定，汽水配蓝、抹茶配绿', () => {
  expect(MASCOTS.map((m) => m.id)).toEqual([
    'momo',
    'lemon',
    'matcha',
    'taro',
    'soda',
    'orange',
    'milk',
    'cocoa',
  ]);
  const tint = Object.fromEntries(MASCOTS.map((m) => [m.id, m.tint]));
  expect(tint.soda).toBe('#bce2ff');
  expect(tint.matcha).toBe('#b4e7ce');
  expect(new Set(Object.values(tint)).size).toBe(8);
});

it('字数按码点算，表情算一个字，首尾空白不计', () => {
  expect(textLength('🍡🍡')).toBe(2);
  expect(nameProblem('  ')).not.toBe('');
  expect(nameProblem(' ' + '🍡'.repeat(24) + ' ')).toBe('');
  expect(nameProblem('番'.repeat(25))).toContain('24');
});

it('筛选和随机用同一份条件，空条件和排序不混进去', () => {
  expect(pickQuery(noFilters)).toEqual({});
  const f = {
    ...noFilters,
    q: ' 雨 ',
    status: 'wish' as const,
    year: '2020',
    episodes: '1-12' as const,
    tags: ['日常'],
    sort: 'score' as const,
  };
  expect(pickQuery(f)).toEqual({
    q: '雨',
    status: 'wish',
    year: 2020,
    episodes: '1-12',
    tags: ['日常'],
  });
  expect(filterSummary(f)).toEqual(['雨', '12 集以内', '2020', '日常', '评分从高到低']);
  expect(isFiltered({ ...noFilters, sort: 'name' })).toBe(false);
  expect(isFiltered(f)).toBe(true);
});

it('每页数量改变时仍停在原来的位置', () => {
  expect(samePlace(1, 24, 100)).toBe(1);
  expect(samePlace(5, 24, 100)).toBe(1);
  expect(samePlace(6, 24, 100)).toBe(2);
  expect(samePlace(2, 100, 25)).toBe(5);
  for (let p = 1; p < 40; p++) {
    const first = (p - 1) * 25,
      at = samePlace(p, 25, 100);
    expect(first >= (at - 1) * 100 && first < at * 100).toBe(true);
  }
});

it('错误按编号说明，不带出服务端原文、片单名或番名', () => {
  for (const code of ['WL_STALE', 'WL_NAME_EXISTS', 'WL_SUBJECT_UNAVAILABLE', 'WL_READ_ONLY'])
    expect(explain(failure(code))).not.toContain('服务端原文');
  expect(explain(failure('WL_LIMIT_REACHED', { kind: 'lists', limit: 60 }))).toContain('60 张');
  expect(explain(failure('WL_LIMIT_REACHED', { kind: 'members', limit: 20000 }))).toContain(
    '20,000 部',
  );
  expect(explainUndo(failure('WL_STALE'))).toContain('没有撤销');
  expect(explainUndo(failure('WL_NAME_EXISTS'))).toContain('改名');
});

it('合并新版本时保留用户改过的字段，没动过的跟随最新', () => {
  const from = { name: '甲', description: '旧简介', mascot: 'soda' as const },
    mine = { ...from, name: ' 乙 ' },
    latest = { name: '丙', description: '别处写的简介', mascot: 'cocoa' as const };
  expect(changedFields(mine, from)).toEqual({ name: '乙' });
  expect(changedFields(from, from)).toEqual({});
  expect(rebase(mine, from, latest)).toEqual({ ...latest, name: '乙' });
  expect(changedFields(rebase(mine, from, latest), latest)).toEqual({ name: '乙' });
});
