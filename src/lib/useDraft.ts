import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from './api';
import type { Content, Note } from '../types';

export const emptyContent = (): Content => ({
  title: '',
  body: '',
  feeling: null,
  scenes: [],
  isPublic: false,
});
const contentOf = (n: Note): Content => ({
  title: n.draft.title || '',
  body: n.draft.body,
  feeling: n.draft.feeling,
  scenes: n.draft.scenes,
  isPublic: n.draft.isPublic,
  ...(n.draft.visibility === 'followers' ? { visibility: n.draft.visibility } : {}),
});
export const contentHash = (c: Content) =>
  JSON.stringify([
    c.title || '',
    c.body,
    c.feeling,
    c.scenes,
    c.visibility ?? (c.isPublic ? 'public' : 'private'),
  ]);
export const hasNoteContent = (c: Content) =>
  !!(c.title?.trim() || c.body.trim() || c.feeling || c.scenes.some((scene) => scene.text.trim()));
export interface DraftRecovery {
  noteId?: string;
  key: string;
  content: Content;
  baseVersion?: number;
}
export interface DraftTarget {
  subjectId: string;
  episodeId?: string;
  scope: 'episode' | 'overall';
  note?: Note;
}
export interface DraftAccount {
  mode: 'local' | 'invite';
  /** Invite accounts need a stable user id. `null` means the session is not initialized yet. */
  userId?: string | null;
  /** Increment this when the editor must be reset even if the same user signs back in. */
  generation?: number;
}
interface NormalizedAccount {
  mode: 'local' | 'invite';
  userId: string | null;
  headerId: string | null;
  generation: number;
}
function normalizeAccount(account?: DraftAccount): NormalizedAccount {
  const mode = account?.mode ?? 'local';
  if (mode === 'local')
    return { mode, userId: 'local-user', headerId: null, generation: account?.generation ?? 0 };
  const userId = account?.userId ?? null;
  return {
    mode,
    userId,
    headerId: userId,
    generation: account?.generation ?? 0,
  };
}
export function draftTargetKey(target: DraftTarget) {
  return target.note?.id || `${target.subjectId}:${target.episodeId || 'overall'}`;
}
export function draftRecoveryKey(userId: string, target: DraftTarget) {
  return `paper-screen:recovery:v3:${userId}:${draftTargetKey(target)}`;
}
export function legacyDraftRecoveryKey(target: DraftTarget) {
  return `paper-screen:recovery:v2:${draftTargetKey(target)}`;
}
type DraftStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export function loadDraftRecovery(
  accountInput: DraftAccount | undefined,
  target: DraftTarget,
  storage: DraftStorage = localStorage,
): DraftRecovery {
  const account = normalizeAccount(accountInput);
  if (!account.userId) return newRecovery(target, false);
  const key = draftRecoveryKey(account.userId, target);
  const read = (storageKey: string): DraftRecovery | null => {
    try {
      const saved = JSON.parse(storage.getItem(storageKey) || 'null');
      if (
        saved &&
        saved.content &&
        typeof saved.content.body === 'string' &&
        Array.isArray(saved.content.scenes) &&
        typeof saved.key === 'string'
      )
        return saved as DraftRecovery;
    } catch {}
    return null;
  };
  const saved = read(key);
  if (saved) return saved;
  if (account.mode === 'local') {
    const legacy = read(legacyDraftRecoveryKey(target));
    if (legacy) {
      try {
        storage.setItem(key, JSON.stringify(legacy));
        storage.removeItem(legacyDraftRecoveryKey(target));
      } catch {}
      return legacy;
    }
  }
  return newRecovery(target, account.mode === 'local');
}
function newRecovery(target: DraftTarget, useNoteContent: boolean): DraftRecovery {
  return {
    key: crypto.randomUUID(),
    noteId: target.note?.id,
    content: useNoteContent && target.note ? contentOf(target.note) : emptyContent(),
    baseVersion: useNoteContent ? target.note?.version : undefined,
  };
}
interface Runtime {
  account: NormalizedAccount;
  bindingId: string;
  target: DraftTarget;
  controller: AbortController;
  recovery: DraftRecovery;
  recoveryKey: string;
  content: Content;
  note: Note | null;
  savedHash: string;
  queue: Promise<unknown>;
  blocked: boolean;
  finished: boolean;
  paused: boolean;
  ready: boolean;
  mounted: boolean;
  timer?: ReturnType<typeof setTimeout>;
  publishSignature: string;
}
interface Snapshot {
  bindingId: string;
  content: Content;
  ready: boolean;
  status: string;
  error: string;
  conflict: boolean;
  bangumiSync?: Note['bangumiSync'];
}
function initialSnapshot(
  bindingId: string,
  account: NormalizedAccount,
  target: DraftTarget,
): Snapshot {
  if (account.mode === 'invite' && !account.userId)
    return {
      bindingId,
      content: emptyContent(),
      ready: false,
      status: '正在等待账号',
      error: '',
      conflict: false,
    };
  const recovery = loadDraftRecovery(account, target);
  return {
    bindingId,
    content: recovery.content,
    ready: false,
    status: '正在读取草稿',
    error: '',
    conflict: false,
  };
}
export function useDraft(target: DraftTarget, onSaved: () => void, accountInput?: DraftAccount) {
  const account = normalizeAccount(accountInput);
  const targetKey = draftTargetKey(target);
  const bindingId = `${account.mode}:${account.userId ?? ''}:${account.generation}:${targetKey}`;
  const [snapshot, setSnapshot] = useState<Snapshot>(() =>
    initialSnapshot(bindingId, account, target),
  );
  const runtime = useRef<Runtime | null>(null);
  const currentBinding = useRef(bindingId);
  currentBinding.current = bindingId;
  const noteRef = useRef<Note | null>(null);
  const noteView = useRef({
    get current() {
      return runtime.current?.bindingId === currentBinding.current ? noteRef.current : null;
    },
    set current(value: Note | null) {
      noteRef.current = value;
    },
  });
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;
  const visible =
    snapshot.bindingId === bindingId ? snapshot : initialSnapshot(bindingId, account, target);

  const isCurrent = (rt: Runtime) =>
    runtime.current === rt &&
    rt.mounted &&
    !rt.controller.signal.aborted &&
    rt.bindingId === currentBinding.current;
  const update = (rt: Runtime, patch: Partial<Snapshot>) => {
    if (!isCurrent(rt)) return;
    setSnapshot((previous) =>
      previous.bindingId === rt.bindingId ? { ...previous, ...patch } : previous,
    );
  };
  const keepRecovery = (rt: Runtime) => {
    if (rt.finished || rt.paused || !rt.account.userId) return;
    if (rt.account.mode === 'invite' && rt.recovery.noteId && !rt.note) return;
    try {
      if (!rt.note && !rt.recovery.noteId && !hasNoteContent(rt.content)) {
        localStorage.removeItem(rt.recoveryKey);
        return;
      }
      localStorage.setItem(
        rt.recoveryKey,
        JSON.stringify({
          noteId: rt.note?.id || rt.recovery.noteId,
          key: rt.recovery.key,
          content: rt.content,
          baseVersion: rt.note?.version ?? rt.recovery.baseVersion,
        }),
      );
    } catch {
      /* A server save can still succeed without browser storage. */
    }
  };
  const report = (rt: Runtime, error: Error) => {
    if (!isCurrent(rt)) return;
    if (error instanceof ApiError && error.code === 'STALE_REQUEST') return;
    if (error instanceof ApiError && (error.status === 401 || error.code === 'ACCOUNT_CHANGED')) {
      rt.blocked = true;
      update(rt, {
        ready: true,
        status: '登录已失效',
        error: error.message,
      });
      keepRecovery(rt);
      return;
    }
    if (error instanceof ApiError && error.status === 409) {
      rt.blocked = true;
      update(rt, { conflict: true });
    }
    update(rt, { status: '保存失败', error: error.message });
    keepRecovery(rt);
  };
  const ensureCurrent = (rt: Runtime) => {
    if (!isCurrent(rt)) throw new ApiError(0, '请求已取消', 'STALE_REQUEST');
  };
  const accountOptions = (rt: Runtime) =>
    rt.account.headerId ? { accountId: rt.account.headerId } : {};
  const init = async (rt: Runtime) => {
    if (rt.paused) return;
    if (!rt.recovery.noteId) {
      rt.ready = true;
      update(rt, {
        ready: true,
        status: hasNoteContent(rt.content) ? '等待保存' : '尚未记录 · 输入后自动保存',
      });
      return;
    }
    try {
      const n = await api<Note>(`/api/me/notes/${rt.recovery.noteId}`, {
        signal: rt.controller.signal,
        ...accountOptions(rt),
      });
      ensureCurrent(rt);
      rt.note = n;
      noteRef.current = n;
      rt.savedHash = contentHash(contentOf(n));
      if (
        rt.recovery.baseVersion !== undefined &&
        rt.recovery.baseVersion !== n.version &&
        contentHash(rt.recovery.content) !== rt.savedHash
      ) {
        rt.blocked = true;
        update(rt, {
          conflict: true,
          error: '服务器版本已经变化。本地恢复内容已保留，请导出后再读取服务器版本。',
          status: '版本冲突',
        });
      } else {
        if (
          (rt.recovery.baseVersion === undefined && !hasNoteContent(rt.recovery.content)) ||
          contentHash(rt.recovery.content) === rt.savedHash
        ) {
          rt.content = contentOf(n);
          update(rt, { content: rt.content });
        }
        update(rt, { status: '草稿已就绪' });
      }
      rt.ready = true;
      update(rt, { ready: true });
      keepRecovery(rt);
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return;
      report(rt, error as Error);
    }
  };
  useEffect(() => {
    const controller = new AbortController();
    const paused = account.mode === 'invite' && !account.userId;
    const recovery = paused ? newRecovery(target, false) : loadDraftRecovery(account, target);
    const trustedNote = account.mode === 'local' ? (target.note ?? null) : null;
    const rt: Runtime = {
      account,
      bindingId,
      target,
      controller,
      recovery,
      recoveryKey: account.userId ? draftRecoveryKey(account.userId, target) : '',
      content: recovery.content,
      note: trustedNote,
      savedHash: trustedNote ? contentHash(contentOf(trustedNote)) : contentHash(emptyContent()),
      queue: Promise.resolve(),
      blocked: false,
      finished: false,
      paused,
      ready: false,
      mounted: true,
      publishSignature: '',
    };
    runtime.current = rt;
    noteRef.current = trustedNote;
    setSnapshot(initialSnapshot(bindingId, account, target));
    if (!paused) void init(rt);
    return () => {
      rt.mounted = false;
      controller.abort();
      if (rt.timer) clearTimeout(rt.timer);
      if (runtime.current === rt) {
        keepRecovery(rt);
        runtime.current = null;
      }
    };
    // bindingId intentionally defines the editor lifetime: account, generation,
    // and target changes tear down timers, requests, and queued work.
  }, [bindingId]);
  const queueFlush = (rt: Runtime, allowEmpty: boolean) => {
    if (!isCurrent(rt) || rt.bindingId !== currentBinding.current)
      return Promise.reject(new ApiError(0, '请求已取消', 'STALE_REQUEST'));
    const run = rt.queue.then(async () => {
      if (!isCurrent(rt) || rt.bindingId !== currentBinding.current)
        throw new ApiError(0, '请求已取消', 'STALE_REQUEST');
      if (rt.blocked) throw new ApiError(409, '存在版本冲突或登录失效，请先读取服务器版本。');
      if (rt.account.mode === 'invite' && rt.recovery.noteId && !rt.note)
        throw new ApiError(0, '正在验证草稿归属', 'DRAFT_PAUSED');
      if (!rt.note) {
        if (!hasNoteContent(rt.content) && !allowEmpty) return null;
        ensureCurrent(rt);
        rt.note = await api<Note>('/api/me/notes', {
          method: 'POST',
          body: {
            subjectId: rt.target.subjectId,
            episodeId: rt.target.episodeId,
            scope: rt.target.scope,
            idempotencyKey: rt.recovery.key,
          },
          signal: rt.controller.signal,
          ...accountOptions(rt),
        });
        ensureCurrent(rt);
        if (rt.note) noteRef.current = rt.note;
        rt.savedHash = contentHash(contentOf(rt.note));
        if (
          !rt.content.visibility &&
          !rt.content.isPublic &&
          rt.note.draft.visibility !== 'private'
        ) {
          rt.content = {
            ...rt.content,
            isPublic: rt.note.draft.isPublic,
            visibility: rt.note.draft.visibility,
          };
          update(rt, { content: rt.content });
        }
        keepRecovery(rt);
      }
      const snapshotContent = structuredClone(rt.content),
        hash = contentHash(snapshotContent);
      if (hash === rt.savedHash) return rt.note;
      update(rt, { status: '保存中', error: '' });
      ensureCurrent(rt);
      const updated = await api<Note>(`/api/me/notes/${rt.note.id}/draft`, {
        method: 'PUT',
        body: { ...snapshotContent, expectedVersion: rt.note.version },
        signal: rt.controller.signal,
        ...accountOptions(rt),
      });
      ensureCurrent(rt);
      rt.note = updated;
      noteRef.current = updated;
      rt.savedHash = hash;
      keepRecovery(rt);
      update(rt, {
        status: contentHash(rt.content) === hash ? '草稿已保存' : '等待保存',
        error: '',
        ...(updated.bangumiSync ? { bangumiSync: updated.bangumiSync } : {}),
      });
      onSavedRef.current();
      return updated;
    });
    rt.queue = run.catch(() => {});
    return run.catch((error) => {
      report(rt, error);
      throw error;
    });
  };
  const flush = (allowEmpty = false) => {
    const rt = runtime.current;
    if (!rt || rt.paused || rt.bindingId !== bindingId)
      return Promise.reject(new ApiError(0, '账号尚未初始化，暂不能保存', 'DRAFT_PAUSED'));
    return queueFlush(rt, allowEmpty);
  };
  const flushRuntimeRef = useRef(queueFlush);
  flushRuntimeRef.current = queueFlush;
  useEffect(() => {
    const rt = runtime.current;
    if (!rt || rt.bindingId !== bindingId || rt.paused) return;
    keepRecovery(rt);
    if (!visible.ready || visible.conflict || rt.blocked) return;
    if (!rt.note && !hasNoteContent(visible.content)) {
      update(rt, { status: '尚未记录 · 输入后自动保存' });
      return;
    }
    if (contentHash(visible.content) === rt.savedHash) {
      update(rt, { status: '草稿已保存' });
      return;
    }
    update(rt, { status: '等待保存' });
    const timer = setTimeout(() => {
      void flushRuntimeRef.current(rt, false).catch(() => {});
    }, 700);
    rt.timer = timer;
    return () => {
      clearTimeout(timer);
      if (rt.timer === timer) rt.timer = undefined;
    };
  }, [visible.content, visible.ready, visible.conflict, bindingId]);
  useEffect(() => {
    const before = (e: BeforeUnloadEvent) => {
      const rt = runtime.current;
      if (
        rt &&
        ((rt.note && contentHash(rt.content) !== rt.savedHash) ||
          (!rt.note && hasNoteContent(rt.content)))
      ) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', before);
    return () => window.removeEventListener('beforeunload', before);
  }, []);
  const setContent = (value: Content | ((previous: Content) => Content)) => {
    const rt = runtime.current;
    if (!rt || rt.bindingId !== bindingId || rt.paused) return;
    const changed = typeof value === 'function' ? value(rt.content) : value;
    const next =
      changed.isPublic !== rt.content.isPublic && changed.visibility === rt.content.visibility
        ? { ...changed, visibility: changed.isPublic ? ('public' as const) : ('private' as const) }
        : changed;
    rt.content = next;
    setSnapshot((previous) =>
      previous.bindingId === rt.bindingId ? { ...previous, content: next } : previous,
    );
  };
  const publish = async (
    spoiler: boolean | null,
    score?: number,
    ratingSnapshot?: number,
    syncReview = false,
  ) => {
    const rt = runtime.current;
    if (!rt || rt.bindingId !== bindingId) throw new Error('编辑器尚未初始化');
    try {
      const n = await flush(score !== undefined);
      if (!n) throw new Error('还没有记录内容，写下感想或选择一个观感后再保存。');
      ensureCurrent(rt);
      const shared = rt.content.isPublic || rt.content.visibility === 'followers';
      if (shared && spoiler === null) throw new Error('公开发布前请选择含剧透或不含剧透。');
      const signature = contentHash(rt.content) + JSON.stringify([spoiler, score, ratingSnapshot]);
      if (rt.publishSignature === signature) {
        if (!syncReview || !n.published) return n;
        const reviewSync = await api<Note['reviewSync']>(`/api/me/bangumi/reviews/${n.id}`, {
          method: 'POST',
          body: { publishedRevisionId: n.published.id },
          signal: rt.controller.signal,
          ...accountOptions(rt),
        });
        ensureCurrent(rt);
        return { ...n, reviewSync };
      }
      update(rt, { status: '发布中' });
      const result = await api<Note>(`/api/me/notes/${n.id}/publish`, {
        method: 'POST',
        body: {
          expectedVersion: n.version,
          ...(shared ? { spoiler } : {}),
          ...(score === undefined ? {} : { score }),
          ...(syncReview ? { syncReview: true } : {}),
          ...(ratingSnapshot === undefined ? {} : { ratingSnapshot }),
        },
        signal: rt.controller.signal,
        ...accountOptions(rt),
      });
      ensureCurrent(rt);
      rt.note = result;
      noteRef.current = result;
      rt.publishSignature = signature;
      keepRecovery(rt);
      update(rt, { status: '已保存', error: '' });
      onSavedRef.current();
      return result;
    } catch (error) {
      report(rt, error as Error);
      throw error;
    }
  };
  const loadServer = async () => {
    const rt = runtime.current;
    if (!rt || rt.bindingId !== bindingId) return;
    if (!rt.note) {
      void init(rt);
      return;
    }
    try {
      const n = await api<Note>(`/api/me/notes/${rt.note.id}`, {
        signal: rt.controller.signal,
        ...accountOptions(rt),
      });
      ensureCurrent(rt);
      rt.note = n;
      noteRef.current = n;
      rt.content = contentOf(n);
      rt.savedHash = contentHash(rt.content);
      rt.publishSignature = '';
      rt.blocked = false;
      update(rt, {
        content: rt.content,
        conflict: false,
        error: '',
        status: '已读取服务器版本',
      });
      keepRecovery(rt);
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return;
      report(rt, error as Error);
    }
  };
  return {
    content: visible.content,
    setContent,
    ready: visible.ready,
    status: visible.status,
    bangumiSync: visible.bangumiSync,
    error: visible.error,
    conflict: visible.conflict,
    flush,
    publish,
    retry: async () => {
      const rt = runtime.current;
      if (!rt || rt.bindingId !== bindingId) return;
      if (rt.ready && !rt.blocked) return flush();
      rt.blocked = false;
      await init(rt);
    },
    loadServer,
    note: noteView.current,
    close: async () => {
      const rt = runtime.current;
      if (!rt || rt.bindingId !== bindingId) return;
      keepRecovery(rt);
      if (!rt.blocked) {
        await flush();
        // A companion scene can consist solely of a timestamp and a private image.
        const hasCapture = rt.note?.companion && rt.content.scenes.length > 0;
        if (!rt.note || (!hasCapture && !hasNoteContent(rt.content) && !rt.note.published)) {
          if (rt.note) {
            await api(`/api/me/notes/${rt.note.id}`, {
              method: 'DELETE',
              body: { expectedVersion: rt.note.version },
              signal: rt.controller.signal,
              ...accountOptions(rt),
            });
            noteRef.current = null;
          }
          rt.finished = true;
          try {
            localStorage.removeItem(rt.recoveryKey);
          } catch {}
          return;
        }
        if (rt.note.published && contentHash(rt.note.published) === contentHash(rt.content)) {
          rt.finished = true;
          try {
            localStorage.removeItem(rt.recoveryKey);
          } catch {}
        }
      }
    },
    recoveryKey: account.userId ? draftRecoveryKey(account.userId, target) : '',
    discardRecovery: () => {
      const rt = runtime.current;
      if (!rt || rt.bindingId !== bindingId) return;
      rt.finished = true;
      rt.blocked = true;
      try {
        localStorage.removeItem(rt.recoveryKey);
      } catch {}
    },
  };
}
