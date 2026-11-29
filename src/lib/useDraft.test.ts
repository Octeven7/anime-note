import { describe, it, expect } from 'vitest';
import {
  draftRecoveryKey,
  draftTargetKey,
  emptyContent,
  hasNoteContent,
  legacyDraftRecoveryKey,
  loadDraftRecovery,
} from './useDraft';
import type { DraftTarget } from './useDraft';
import type { Note } from '../types';

describe('自动保存触发条件', () => {
  it('空白、仅切换公开开关或添加空名场面不构成记录', () => {
    expect(hasNoteContent(emptyContent())).toBe(false);
    expect(hasNoteContent({ ...emptyContent(), body: ' \n ', isPublic: true })).toBe(false);
    expect(hasNoteContent({ ...emptyContent(), scenes: [{ time: '12:35', text: '  ' }] })).toBe(
      false,
    );
  });
  it('正文、单独观感或名场面描述均可自动保存', () => {
    expect(hasNoteContent({ ...emptyContent(), body: '这一集的演出' })).toBe(true);
    expect(hasNoteContent({ ...emptyContent(), feeling: 'good' })).toBe(true);
    expect(hasNoteContent({ ...emptyContent(), scenes: [{ time: '12:35', text: '转场' }] })).toBe(
      true,
    );
  });
});

describe('账号绑定的恢复键', () => {
  const target: DraftTarget = {
    subjectId: 'subject_1',
    episodeId: 'bgm-episode-10',
    scope: 'episode',
  };
  it('不同用户使用不同恢复键，旧版本无账号键只用于本机兼容', () => {
    const a = draftRecoveryKey('user_a', target);
    const b = draftRecoveryKey('user_b', target);
    expect(a).toContain('user_a');
    expect(b).toContain('user_b');
    expect(a).not.toEqual(b);
    expect(legacyDraftRecoveryKey(target)).toBe(
      `paper-screen:recovery:v2:${draftTargetKey(target)}`,
    );
    expect(a.startsWith('paper-screen:recovery:v3:user_a:')).toBe(true);
  });
  it('本机模式读取旧键并迁移到含 local-user 的新键', () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    };
    values.set(
      legacyDraftRecoveryKey(target),
      JSON.stringify({
        key: 'legacy-key',
        content: { ...emptyContent(), body: '旧的未提交草稿' },
      }),
    );
    const recovery = loadDraftRecovery(undefined, target, storage);
    expect(recovery.content.body).toBe('旧的未提交草稿');
    expect(values.has(legacyDraftRecoveryKey(target))).toBe(false);
    expect(JSON.parse(values.get(draftRecoveryKey('local-user', target)) || '{}').key).toBe(
      'legacy-key',
    );
  });
  it('A 切到 B 后再回到 A，B 不读取 A 的恢复内容，A 仍能取回', () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    };
    values.set(
      draftRecoveryKey('user_a', target),
      JSON.stringify({
        key: 'a-key',
        content: { ...emptyContent(), body: 'A 未提交' },
      }),
    );
    expect(
      loadDraftRecovery({ mode: 'invite', userId: 'user_a' }, target, storage).content.body,
    ).toBe('A 未提交');
    expect(
      loadDraftRecovery({ mode: 'invite', userId: 'user_b' }, target, storage).content.body,
    ).toBe('');
    expect(
      loadDraftRecovery({ mode: 'invite', userId: 'user_a' }, target, storage).content.body,
    ).toBe('A 未提交');
    expect(loadDraftRecovery({ mode: 'invite', userId: null }, target, storage).content.body).toBe(
      '',
    );
  });
  it('邀请模式先验证传入笔记的归属，切号后不使用上个账号的笔记正文', () => {
    const previous: Note = {
      id: 'note_a',
      subjectId: target.subjectId,
      subjectTitle: '作品',
      episodeId: target.episodeId!,
      episode: null,
      scope: 'episode',
      version: 4,
      createdAt: '',
      updatedAt: '',
      draft: { ...emptyContent(), body: 'A 的私密笔记', spoiler: null, updatedAt: '' },
      published: null,
    };
    const storage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
    const recovery = loadDraftRecovery(
      { mode: 'invite', userId: 'user_b' },
      { ...target, note: previous },
      storage,
    );
    expect(recovery.noteId).toBe(previous.id);
    expect(recovery.content.body).toBe('');
    expect(recovery.baseVersion).toBeUndefined();
  });
});
