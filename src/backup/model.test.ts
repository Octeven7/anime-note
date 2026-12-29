import { describe, expect, it } from 'vitest';
import { ApiError } from '../lib/api';
import type { Archive, PersonalV3, Plan } from '../lib/watchlistsApi';
import {
  copyProblem,
  explainRestore,
  fileNames,
  finalChoices,
  insertedText,
  isPart,
  personalContents,
  readScoped,
  type Range,
} from './model';

const stamp = '2026-12-20T00:00:00.000Z';
const row = (id: string, name: string, subjectIds: string[] = []) => ({
  id,
  name,
  description: '',
  mascot: 'soda' as const,
  pinned: false,
  createdAt: stamp,
  updatedAt: stamp,
  subjectIds,
});
const file = (notes: unknown[] = []): PersonalV3 => ({
  format: 'paper-screen-personal',
  version: 3,
  owner: 'me',
  exportedAt: stamp,
  data: {
    subjects: [{ id: 'x', bangumi_id: 303, name: 'A', name_cn: '', air_date: null, nsfw: 0 }],
    watchlists: [row('a', '待看', ['x']), row('b', '空片单')],
    episodes: [],
    notes,
    drafts: [],
    revisions: [],
    collections: [],
    progress: [],
    watches: [],
    ratings: [],
  },
});
const archive = readScoped(file(), 'x')!.archive as Archive;
const side = (name: string) => ({ name, total: 1, updatedAt: stamp });
const plan = {
  conflicts: ['a', 'b'].map((sourceId, i) => ({
    sourceId,
    reason: 'name',
    current: side(['待看', '空片单'][i]),
    incoming: side(['待看', '空片单'][i]),
    suggestedName: 'x',
  })),
} as unknown as Plan;

describe('认出备份里有什么', () => {
  it('旧版备份走原来的路径，带片单的分清有没有个人记录', () => {
    expect(readScoped({ format: 'paper-screen-personal', version: 2 }, 'x')).toBeNull();
    expect(readScoped(null, 'x')).toBeNull();
    expect(readScoped(file(), 'x')!.personal).toBeUndefined();
    expect(readScoped(file([{ id: 'n' }]), 'x')!.personal).toBeDefined();
    expect(readScoped(archive, 'x')).toEqual({ name: 'x', archive });
  });
  it('缺引用的文件直接报错，不当成可以恢复', () => {
    const broken = file();
    broken.data.watchlists[0].subjectIds.push('missing');
    expect(() => readScoped(broken, 'x')).toThrow();
  });
  it('只列有内容的，评分按番数，已看不含未看', () => {
    expect(personalContents(file().data)).toBe('');
    expect(
      personalContents({
        notes: [1],
        progress: [{ watched: 1 }, { watched: 0 }],
        ratings: [{ subject_id: 'a' }, { subject_id: 'a' }],
      }),
    ).toBe('笔记 1 篇、已看 1 话、评分 1 部');
    expect(insertedText({ notes: 0, watch_events: 3 })).toBe('');
  });
  it('分成两份的文件能靠名称认出来，普通备份不会', () => {
    expect(isPart(fileNames.part(1))).toBe(true);
    expect(isPart(fileNames.part(2))).toBe(true);
    expect(isPart(fileNames.whole())).toBe(false);
    expect(fileNames.withoutLists(new Date(2026, 0, 2))).toBe(
      '团子手记-个人备份-2026-01-02-不含片单.json',
    );
  });
});

describe('片单冲突的选择', () => {
  const keep = { action: 'keep' as const, name: 'x' };
  it('有一处没选就不能提交，不补默认值', () => {
    expect(finalChoices({}, plan, archive)).toBeNull();
    expect(finalChoices({ a: keep, b: { name: '新的' } }, plan, archive)).toBeNull();
    expect(finalChoices({ a: keep, b: { action: 'copy', name: ' 新的 ' } }, plan, archive)).toEqual(
      [
        { sourceId: 'a', action: 'keep' },
        { sourceId: 'b', action: 'copy', name: '新的' },
      ],
    );
  });
  it('另存的名称不能和现有、备份里或另一张新片单重复，全角和大小写视为相同', () => {
    const at = (name: string, other = keep.name) =>
      copyProblem(
        { a: { action: 'copy', name }, b: { action: 'copy', name: other } },
        'a',
        plan,
        archive,
      );
    expect(at('待看')).not.toBe('');
    expect(at('空片单')).not.toBe('');
    expect(at('ＡＢ', 'ab')).not.toBe('');
    expect(at('')).not.toBe('');
    expect(at('全新')).toBe('');
  });
});

it('每种拒绝都说明没有写入，且不提技术词', () => {
  const codes = [
    'WL_PLAN_STALE',
    'WL_UPLOAD_EXPIRED',
    'WL_DAILY_PENDING',
    'WL_NAME_EXISTS',
    'WL_LIMIT_REACHED',
    'WL_TOO_LARGE',
    'WL_READ_ONLY',
    'FEATURE_DISABLED',
    'WL_SUBJECT_UNAVAILABLE',
    'RATE_LIMITED',
    'WL_STORAGE_UNAVAILABLE',
    'ACCOUNT_CHANGED',
    undefined,
  ] as const;
  for (const code of codes)
    for (const range of ['all', 'personal', 'watchlists'] as Range[]) {
      const text = explainRestore(new ApiError(409, '原因', code), range);
      expect(text).toMatch(/^没有写入任何内容。./);
      expect(text).not.toMatch(/令牌|预检|事务|v3|WL_/);
    }
});
