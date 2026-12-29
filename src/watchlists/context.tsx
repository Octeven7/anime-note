import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { ApiError } from '../lib/api';
import {
  watchlistsApi,
  type MembershipList,
  type SaveResult,
  type Watchlist,
  type WatchlistsClient,
  type WriteResult,
} from '../lib/watchlistsApi';
import { useAccount } from '../components/Account';
import { logoMood } from '../motion/moods';
import { explainUndo, listUrl, type Failure, type Subject } from './model';

/**
 * idle：未登录或账号还没确认。absent：旧站没有这个功能。off：已关闭。
 * 只有 enabled 可以写入；idle、absent、off 时各页面保持原样。
 */
export type Phase = 'idle' | 'loading' | 'absent' | 'off' | 'readOnly' | 'enabled' | 'error';
export type Panel =
  | { kind: 'edit'; list?: Watchlist; subjects?: Subject[] }
  | { kind: 'delete'; list: Pick<Watchlist, 'id' | 'name' | 'version'> }
  | { kind: 'assign'; subjects: Subject[] }
  | { kind: 'add'; list: Pick<MembershipList, 'id' | 'name' | 'version'> };
type Unknown = Extract<SaveResult<WriteResult>, { state: 'unknown' }>;
type Handlers = { saved: (r: WriteResult) => void; refused: (e: Failure) => void };
export type Toast = {
  key: number;
  message: string;
  jump?: { label: string; href: string };
  undo?: { id: string; until: number };
  /** 失败提示一直留着，直到用户关掉或下一次操作开始。 */
  failed?: boolean;
};
export type Picked = Subject & { hidden?: boolean };
type Bulk = { scope: string; picked: Map<string, Picked> };

export interface WatchlistsState {
  phase: Phase;
  error: string;
  client: WatchlistsClient | null;
  /** 是否显示「片单」页签。确认能力之前沿用本次会话里该账号上次的结果，避免页签跳动。 */
  tab: boolean;
  revision: number;
  /** 正在保存，或上一次的结果还没核对清楚。此时不接受新的写入。 */
  locked: boolean;
  working: boolean;
  unsettled: { retry: boolean; note: string } | null;
  toast: Toast | null;
  panel: Panel | null;
  bulk: Bulk | null;
  cache: Map<string, unknown>;
  views: Map<string, unknown>;
  refresh: () => void;
  /** 片单在别处改过（例如恢复备份后），丢掉缓存重新读取。 */
  reread: () => void;
  write: (run: () => Promise<SaveResult<WriteResult>>, on: Handlers) => Promise<void>;
  settle: (how: 'check' | 'retry' | 'reread') => Promise<void>;
  undo: (id: string) => void;
  say: (message: string, more?: Omit<Toast, 'key' | 'message'>) => void;
  hush: () => void;
  open: (panel: Panel | null) => void;
  giveBack: () => void;
  startBulk: (scope: string) => void;
  stopBulk: () => void;
  /** 这几部已经处理完。等待期间新选的番留着，全部处理完才退出批量整理。 */
  settleBulk: (ids: string[]) => void;
  toggle: (item: Picked) => void;
  pickPage: (items: Picked[]) => void;
}
const quiet = () => {};
const absent: WatchlistsState = {
  phase: 'idle',
  error: '',
  client: null,
  tab: false,
  revision: 0,
  locked: false,
  working: false,
  unsettled: null,
  toast: null,
  panel: null,
  bulk: null,
  cache: new Map(),
  views: new Map(),
  refresh: quiet,
  reread: quiet,
  write: async () => {},
  settle: async () => {},
  undo: quiet,
  say: quiet,
  hush: quiet,
  open: quiet,
  giveBack: quiet,
  startBulk: quiet,
  stopBulk: quiet,
  settleBulk: quiet,
  toggle: quiet,
  pickPage: quiet,
};
const Context = createContext<WatchlistsState>(absent);
export const useWatchlists = () => useContext(Context);

const tabKey = (id: string | null) => 'paper-screen:watchlists-tab:' + (id ?? 'local');
function remembered(id: string | null) {
  try {
    return sessionStorage.getItem(tabKey(id)) === '1';
  } catch {
    return false;
  }
}
function remember(id: string | null, on: boolean) {
  try {
    if (on) sessionStorage.setItem(tabKey(id), '1');
    else sessionStorage.removeItem(tabKey(id));
  } catch {}
}
const hashPath = () => (location.hash.slice(1) || '/catalog').split('?')[0];
const pathOf = (scope: string) =>
  scope.startsWith('list:') ? listUrl(scope.slice(5)).slice(1) : '/' + scope;
const failure = (e: unknown): Failure =>
  (e instanceof ApiError
    ? e
    : new ApiError(0, (e as Error)?.message || '操作没有完成。')) as Failure;

/**
 * 一个账号代次一份状态。main.tsx 以 generation 作为 key，换号时整棵树重建：
 * 选择、弹窗、缓存、撤销和未确认的操作一起清空，在途请求随 signal 中止。
 */
export function WatchlistsProvider({ children }: { children: ReactNode }) {
  const { accountId, generation, canPersonal } = useAccount();
  const [phase, setPhase] = useState<Phase>('idle'),
    [client, setClient] = useState<WatchlistsClient | null>(null),
    [error, setError] = useState(''),
    [nonce, setNonce] = useState(0),
    [revision, setRevision] = useState(0),
    [working, setWorking] = useState(false),
    [unknown, setUnknown] = useState<{ op: Unknown; on: Handlers; note: string } | null>(null),
    [toast, setToast] = useState<Toast | null>(null),
    [panel, setPanel] = useState<Panel | null>(null),
    [bulk, setBulk] = useState<Bulk | null>(null);
  const life = useRef<AbortController | null>(null);
  const busy = useRef(false),
    serial = useRef(0);
  const [cache] = useState(() => new Map<string, unknown>()),
    [views] = useState(() => new Map<string, unknown>());

  useEffect(() => {
    if (!canPersonal) return;
    const controller = new AbortController();
    life.current = controller;
    return () => {
      controller.abort();
      life.current = null;
      busy.current = false;
    };
  }, [accountId, generation, canPersonal]);

  // 能力变化时只换客户端，不中止原来的 signal：尚未确认的操作还要靠它核对。
  useEffect(() => {
    const signal = life.current?.signal;
    if (!canPersonal || !signal) {
      setPhase('idle');
      setClient(null);
      return;
    }
    let current = true;
    setPhase((p) => (p === 'enabled' || p === 'readOnly' ? p : 'loading'));
    watchlistsApi({ accountId, generation, enabled: true }, signal).then(
      (next) => {
        if (!current || signal.aborted) return;
        setClient(next);
        setPhase(next.capabilities.mode);
        remember(accountId, next.capabilities.mode !== 'off');
      },
      (e) => {
        if (!current || signal.aborted) return;
        setClient(null);
        // 只有能力接口明确说没有，才算旧站；断网不能当成没有片单。
        if (e instanceof ApiError && (e.status === 404 || e.code === 'WL_UNSUPPORTED')) {
          remember(accountId, false);
          setPhase('absent');
        } else {
          setError(failure(e).message);
          setPhase('error');
        }
      },
    );
    return () => {
      current = false;
    };
  }, [accountId, generation, canPersonal, nonce]);

  const refresh = useCallback(() => setNonce((n) => n + 1), []);
  const reread = useCallback(() => {
    cache.clear();
    setRevision((n) => n + 1);
  }, [cache]);
  const say = useCallback<WatchlistsState['say']>(
    (message, more) => setToast({ key: ++serial.current, message, ...more }),
    [],
  );
  // 弹窗不是由固定的触发按钮打开的，要自己记住从哪里来，关窗后把焦点还回去。
  const origin = useRef<Element | null>(null);
  const open = useCallback((next: Panel | null) => {
    if (next && !document.querySelector('[role=dialog]')) origin.current = document.activeElement;
    setPanel(next);
  }, []);
  const giveBack = useCallback(() => {
    if (document.querySelector('[role=dialog]')) return;
    const el = origin.current;
    const target =
      el instanceof HTMLElement && el.isConnected ? el : document.getElementById('main');
    target?.focus({ preventScroll: true });
  }, []);
  const hush = useCallback(() => setToast(null), []);

  const finish = useCallback(
    (outcome: SaveResult<WriteResult>, on: Handlers) => {
      if (outcome.state === 'unknown') {
        setUnknown({ op: outcome, on, note: '' });
        logoMood('bad');
        return;
      }
      setUnknown(null);
      if (outcome.state === 'saved') {
        reread();
        logoMood('nod');
        on.saved(outcome.result);
        return;
      }
      const { code } = outcome.error;
      if (code === 'WL_READ_ONLY' || code === 'FEATURE_DISABLED') refresh();
      logoMood('bad');
      on.refused(outcome.error);
    },
    [reread, refresh],
  );
  const write = useCallback<WatchlistsState['write']>(
    async (run, on) => {
      const signal = life.current?.signal;
      if (busy.current || !signal) return;
      busy.current = true;
      setWorking(true);
      setToast(null);
      try {
        const outcome = await run();
        if (!signal.aborted) finish(outcome, on);
      } catch (e) {
        if (!signal.aborted) on.refused(failure(e));
      } finally {
        if (!signal.aborted) {
          busy.current = false;
          setWorking(false);
        }
      }
    },
    [finish],
  );
  // 不自动重发。核对只查回执；重试由用户决定，封装保证原编号、原内容、最多一次。
  const settle = useCallback<WatchlistsState['settle']>(
    async (how) => {
      const signal = life.current?.signal;
      if (!unknown || busy.current || !signal) return;
      if (how === 'reread') {
        setUnknown(null);
        reread();
        return;
      }
      busy.current = true;
      setWorking(true);
      try {
        const next = await (how === 'retry' && unknown.op.retry
          ? unknown.op.retry()
          : unknown.op.check());
        if (signal.aborted) return;
        finish(next, unknown.on);
        if (next.state === 'unknown')
          setUnknown({ op: next, on: unknown.on, note: '仍然没有查到结果。' });
      } catch (e) {
        if (!signal.aborted) setUnknown({ ...unknown, note: failure(e).message });
      } finally {
        if (!signal.aborted) {
          busy.current = false;
          setWorking(false);
        }
      }
    },
    [unknown, finish, reread],
  );
  const undo = useCallback<WatchlistsState['undo']>(
    (id) => {
      if (!client) return;
      void write(() => client.undo(id), {
        saved: () => say('已撤销'),
        refused: (e) => {
          say(explainUndo(e), { failed: true });
          reread();
        },
      });
    },
    [client, write, say, reread],
  );

  const max = client?.capabilities.maxSubjects ?? 100;
  const startBulk = useCallback((scope: string) => {
    setToast(null);
    setBulk({ scope, picked: new Map() });
  }, []);
  const stopBulk = useCallback(() => setBulk(null), []);
  const settleBulk = useCallback(
    (ids: string[]) =>
      setBulk((b) => {
        if (!b || !ids.some((id) => b.picked.has(id))) return b;
        const picked = new Map(b.picked);
        ids.forEach((id) => picked.delete(id));
        return picked.size ? { ...b, picked } : null;
      }),
    [],
  );
  const toggle = useCallback(
    (item: Picked) => {
      if (!bulk) return;
      const picked = new Map(bulk.picked);
      if (!picked.delete(item.id)) {
        if (picked.size >= max) return say(`一次最多选 ${max} 部，请先处理这一批。`);
        picked.set(item.id, item);
      }
      setBulk({ ...bulk, picked });
    },
    [bulk, max, say],
  );
  const pickPage = useCallback(
    (items: Picked[]) => {
      if (!bulk) return;
      const picked = new Map(bulk.picked);
      if (items.every((i) => picked.has(i.id))) items.forEach((i) => picked.delete(i.id));
      else {
        for (const item of items) if (picked.size < max) picked.set(item.id, item);
        if (items.some((i) => !picked.has(i.id))) say(`一次最多选 ${max} 部，本页有几部没有选上。`);
      }
      setBulk({ ...bulk, picked });
    },
    [bulk, max, say],
  );
  // 离开当前页就结束批量整理，也关掉弹窗。新建后直接选番是唯一跨页的弹窗。
  useEffect(() => {
    const moved = () => {
      const path = hashPath();
      setBulk((b) => (b && pathOf(b.scope) !== path ? null : b));
      setPanel((p) => (p?.kind === 'add' && listUrl(p.list.id).slice(1) === path ? p : null));
    };
    window.addEventListener('hashchange', moved);
    return () => window.removeEventListener('hashchange', moved);
  }, []);

  const value = useMemo<WatchlistsState>(
    () => ({
      phase,
      error,
      client,
      tab:
        phase === 'enabled' ||
        phase === 'readOnly' ||
        ((phase === 'loading' || phase === 'error') && remembered(accountId)),
      revision,
      locked: working || !!unknown,
      working,
      unsettled: unknown && { retry: !!unknown.op.retry, note: unknown.note },
      toast,
      panel,
      bulk,
      cache,
      views,
      refresh,
      reread,
      write,
      settle,
      undo,
      say,
      hush,
      open,
      giveBack,
      startBulk,
      stopBulk,
      settleBulk,
      toggle,
      pickPage,
    }),
    [
      phase,
      error,
      client,
      accountId,
      revision,
      working,
      unknown,
      toast,
      panel,
      bulk,
      cache,
      views,
      refresh,
      reread,
      write,
      settle,
      undo,
      say,
      hush,
      open,
      giveBack,
      startBulk,
      stopBulk,
      settleBulk,
      toggle,
      pickPage,
    ],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

/** 撤销入口的截止时间按服务端给的剩余秒数和本机单调时钟算，不看电脑的日期时间。 */
export const undoOf = (r: WriteResult): Toast['undo'] =>
  r.undoUntil && r.undoSecondsLeft > 0
    ? { id: r.requestId, until: performance.now() + r.undoSecondsLeft * 1000 }
    : undefined;

/**
 * 读取片单数据。同一组内换条件时先保留上一份结果，返回页面时先用缓存，再读最新。
 * 换条件或离开时中止旧的读取，仍然晚到的响应也不采用。
 */
export function useList<T>(
  group: string,
  key: string,
  load: (client: WatchlistsClient, signal: AbortSignal) => Promise<T>,
) {
  const { client, revision, cache, refresh } = useWatchlists();
  const id = group + '|' + key;
  const [state, setState] = useState<{
    group: string;
    data?: T;
    error?: Failure;
    loading: boolean;
  }>(() => ({ group, data: cache.get(id) as T | undefined, loading: true }));
  const [nonce, setNonce] = useState(0);
  const latest = useRef(load);
  latest.current = load;
  useEffect(() => {
    if (!client) return;
    let current = true;
    const reading = new AbortController();
    setState((s) => ({
      group,
      data: (cache.get(id) as T | undefined) ?? (s.group === group ? s.data : undefined),
      loading: true,
    }));
    Promise.resolve()
      .then(() => latest.current(client, reading.signal))
      .then(
        (data) => {
          if (!current) return;
          cache.set(id, data);
          setState({ group, data, loading: false });
        },
        (e) => {
          if (!current || (e as Error)?.name === 'AbortError') return;
          const error = failure(e);
          if (error.code === 'FEATURE_DISABLED' || error.code === 'WL_READ_ONLY') refresh();
          setState((s) => ({
            group,
            data: error.code === 'NOT_FOUND' ? undefined : s.data,
            error,
            loading: false,
          }));
        },
      );
    return () => {
      current = false;
      reading.abort();
    };
  }, [client, id, revision, nonce, group, cache, refresh]);
  const seen = state.group === group ? state : { group, loading: true, data: undefined };
  return {
    data: seen.data,
    error: (seen as typeof state).error,
    loading: seen.loading,
    reload: () => setNonce((n) => n + 1),
  };
}

/** 页面上的筛选、排序和页码只留在内存里，从详情返回时还在。不写进网址和浏览器存储。 */
export function useView<T extends object>(key: string, initial: T) {
  const { views } = useWatchlists();
  const [view, setView] = useState<T>(() => (views.get(key) as T | undefined) ?? initial);
  const update = (patch: Partial<T>) =>
    setView((v) => {
      const next = { ...v, ...patch };
      views.set(key, next);
      return next;
    });
  return [view, update] as const;
}
