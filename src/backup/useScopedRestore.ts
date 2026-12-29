import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../lib/api';
import {
  watchlistsApi,
  type PersonalPreview,
  type PersonalRestoreResult,
  type Plan,
  type RestoreChoice,
  type RestoreResult,
  type SaveResult,
} from '../lib/watchlistsApi';
import { useAccount } from '../components/Account';
import { logoMood } from '../motion/moods';
import { useWatchlists } from '../watchlists/context';
import { undecided } from './ConflictRows';
import { explainRestore, type ListChoice, type Loaded, type Range } from './model';

export type Result = PersonalRestoreResult | RestoreResult;
type Unknown = Extract<SaveResult<Result>, { state: 'unknown' }>;
/** 一次核对。三种范围走不同接口，这里统一成一种形状给页面用。 */
export type Review = {
  personal?: PersonalPreview;
  lists?: Plan;
  skipped?: number[];
  /** 有番剧缺失时不能确认，直到用户明确同意跳过并重新核对。 */
  canConfirm: boolean;
  expiresAt: string | null;
};
type Job = Review & {
  confirm: (choices: string, lists: RestoreChoice[]) => Promise<SaveResult<Result>>;
  cancel: () => Promise<void>;
};
export type Stage =
  | { at: 'choose' }
  | { at: 'checking' }
  | { at: 'review'; review: Review }
  | { at: 'saving'; review: Review }
  | { at: 'done'; result: Result }
  /** canCheck 为 false 时连核对都做不到，例如登录已失效。 */
  | { at: 'unknown'; canCheck: boolean; canRetry: boolean; working: boolean; note: string };

const asError = (e: unknown) =>
  e instanceof ApiError ? e : new ApiError(0, (e as Error)?.message || '操作没有完成。');

/**
 * 带片单的恢复。放在设置页一级，切换设置分区时不丢进度。
 * 不预选范围，不自动改变范围，不自动重发。
 */
export function useScopedRestore(onDone: (file: Loaded, result: Result) => void) {
  const { accountId, generation } = useAccount();
  const { client, reread, say } = useWatchlists();
  const [file, setFile] = useState<Loaded | null>(null),
    [range, setRange] = useState<Range | null>(null),
    [stage, setStage] = useState<Stage>({ at: 'choose' }),
    [problem, setProblem] = useState(''),
    [choices, setChoices] = useState(''),
    [listChoices, setListChoices] = useState<Record<string, ListChoice>>({});
  const job = useRef<Job | null>(null),
    unknown = useRef<Unknown | null>(null),
    turn = useRef(0),
    busy = useRef(false),
    alive = useRef(true),
    done = useRef(onDone);
  done.current = onDone;
  // 片单能力没读到时自己建一个连接，离开设置页就中止。
  const own = useRef<AbortController | null>(null);

  const release = useCallback(async () => {
    const old = job.current;
    job.current = null;
    await old?.cancel().catch(() => {});
  }, []);
  useEffect(() => {
    alive.current = true;
    const controller = new AbortController();
    own.current = controller;
    return () => {
      alive.current = false;
      turn.current++;
      // 正在提交时不中止：结果改用页面底部的提示告诉用户。
      if (!busy.current) void release().finally(() => controller.abort());
    };
  }, [accountId, generation, release]);
  const saving = stage.at === 'saving',
    unsettled = stage.at === 'unknown';
  useEffect(() => {
    if (!saving && !unsettled) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [saving, unsettled]);

  const reset = useCallback(() => {
    turn.current++;
    unknown.current = null;
    void release();
    setStage({ at: 'choose' });
    setProblem('');
    setChoices('');
    setListChoices({});
  }, [release]);
  const open = useCallback(
    (next: Loaded | null) => {
      if (busy.current) return;
      reset();
      setFile(next);
      // 文件里只有片单时，能恢复的也只有片单。其余情况一律由用户选。
      setRange(next && !next.personal ? 'watchlists' : null);
    },
    [reset],
  );
  const pickRange = (next: Range) => {
    if (busy.current) return;
    setProblem('');
    setRange(next);
  };

  async function check(skip?: number[]) {
    if (!file || !range || busy.current) return;
    const mine = ++turn.current;
    unknown.current = null;
    setProblem('');
    setStage({ at: 'checking' });
    try {
      // 先放掉上一次上传的截图，免得占着额度。
      await release();
      const api =
        client ??
        (await watchlistsApi({ accountId, generation, enabled: true }, own.current!.signal));
      if (mine !== turn.current) return;
      let next: Job;
      if (range === 'watchlists') {
        const it = await api.preview(file.archive, skip);
        next = {
          lists: it.plan,
          skipped: skip,
          canConfirm: it.plan.canConfirm,
          expiresAt: it.plan.expiresAt,
          confirm: (_, lists) => it.confirm(lists),
          cancel: async () => {},
        };
      } else {
        const it = await api.previewPersonal(file.personal!, range, skip);
        next = {
          personal: it.plan,
          lists: it.plan.watchlists,
          skipped: skip,
          canConfirm: it.plan.canConfirm,
          expiresAt: it.plan.expiresAt,
          confirm: (picked, lists) =>
            range === 'all' ? it.confirm(picked, lists) : it.confirm(picked),
          cancel: it.cancel,
        };
      }
      if (mine !== turn.current) {
        void next.cancel();
        return;
      }
      job.current = next;
      setChoices(undecided(next.personal?.conflicts.length ?? 0));
      setListChoices((old) =>
        Object.fromEntries(
          (next.lists?.conflicts ?? []).map((c) => [
            c.sourceId,
            // 重新核对后要重新选择，只留下用户改过的名称。
            { name: old[c.sourceId]?.name || c.suggestedName },
          ]),
        ),
      );
      const { confirm: _confirm, cancel: _cancel, ...review } = next;
      setStage({ at: 'review', review });
    } catch (e) {
      if (mine !== turn.current) return;
      const error = asError(e);
      setStage({ at: 'choose' });
      // 刚拿到的核对结果就过期，只可能是设备时间不对。
      setProblem(
        error.code === 'WL_PLAN_STALE'
          ? '没有通过核对，没有写入任何内容。请确认这台设备的日期和时间准确，再试一次。'
          : explainRestore(error, range),
      );
      logoMood('bad');
    }
  }

  function settle(outcome: SaveResult<Result>, note = '') {
    if (outcome.state === 'saved') {
      unknown.current = null;
      job.current = null;
      if (outcome.result.scope !== 'personal') reread();
      if (!alive.current) return say('备份已恢复完成。');
      logoMood('nod');
      setStage({ at: 'done', result: outcome.result });
      done.current(file!, outcome.result);
    } else if (outcome.state === 'rejected') {
      refuse(outcome.error);
    } else {
      unknown.current = outcome;
      if (!alive.current)
        return say('刚才的恢复还没确认是否成功，请到设置里重新选择文件核对。', { failed: true });
      logoMood('bad');
      setStage({ at: 'unknown', canCheck: true, canRetry: !!outcome.retry, working: false, note });
    }
  }
  function refuse(e: unknown) {
    const message = explainRestore(asError(e), range!);
    if (!alive.current) return say(message, { failed: true });
    logoMood('bad');
    setStage({ at: 'choose' });
    setProblem(message);
  }
  /** 请求可能已经送达，但没法核对。不能说成失败。 */
  function lost(e: unknown) {
    if (!alive.current) return;
    unknown.current = null;
    setStage({
      at: 'unknown',
      canCheck: false,
      canRetry: false,
      working: false,
      note: asError(e).message,
    });
  }

  async function confirm(lists: RestoreChoice[]) {
    const current = job.current;
    if (!current?.canConfirm || stage.at !== 'review' || busy.current) return;
    busy.current = true;
    setProblem('');
    setStage({ at: 'saving', review: stage.review });
    let sent: Promise<SaveResult<Result>>;
    try {
      // 提交前的检查没通过时会直接抛出，此时请求还没有发出。
      sent = current.confirm(choices, lists);
    } catch (e) {
      busy.current = false;
      return refuse(e);
    }
    try {
      const outcome = await sent;
      busy.current = false;
      settle(outcome);
    } catch (e) {
      busy.current = false;
      lost(e);
    }
  }
  async function resolve(how: 'check' | 'retry') {
    const op = unknown.current;
    if (!op || busy.current || stage.at !== 'unknown') return;
    busy.current = true;
    setStage({ ...stage, working: true });
    try {
      const outcome = await (how === 'retry' && op.retry ? op.retry() : op.check());
      busy.current = false;
      settle(outcome, '仍然没有查到结果。');
    } catch (e) {
      busy.current = false;
      lost(e);
    }
  }

  return {
    file,
    range,
    stage,
    problem,
    choices,
    listChoices,
    open,
    pickRange,
    check: (skip?: number[]) => void check(skip),
    back: () => {
      if (!busy.current) reset();
    },
    setChoices,
    setListChoice: (id: string, next: ListChoice) =>
      setListChoices((old) => ({ ...old, [id]: next })),
    setAllLists: (action: 'keep' | 'copy') =>
      setListChoices((old) =>
        Object.fromEntries(Object.entries(old).map(([id, c]) => [id, { ...c, action }])),
      ),
    confirm: (lists: RestoreChoice[]) => void confirm(lists),
    resolve: (how: 'check' | 'retry') => void resolve(how),
  };
}
export type ScopedRestore = ReturnType<typeof useScopedRestore>;
