import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { api, isApiCode, useRemote } from '../lib/api';
import { authorizeUrl, bindingChanged, connectProblem } from '../lib/bangumi';
import { useAccount, usePersonalScope } from './Account';
import { ErrorNotice } from './common';
import { Button } from './ui/button';
import { SettingsRow, SettingsSection, SwitchRow } from './SettingsSection';

type ConnectionStatus = {
  enabled: boolean;
  /** 每次授权成功都会换新，解绑后为 null。只留在页面内存里，不写进地址、本机存储或日志。 */
  bindingVersion?: string | null;
  connection: {
    username: string;
    bangumiId: number;
    syncWatched: boolean;
    syncRating: boolean;
    syncCollection: boolean;
  } | null;
};
const path = '/api/me/bangumi/connection';

type Outcome = { failed: boolean; message: string };
type Pending = {
  kind: 'unlink' | 'sync' | 'import';
  version: string | null;
  done: Promise<Outcome>;
};
const Operations = createContext<{ pending: Pending | null } | null>(null);

/** 跟随站内会话重建。只交接在途操作和简短结果，不保存预览、令牌或作品。 */
export function BangumiOperations({ children }: { children: ReactNode }) {
  const [operations] = useState<{ pending: Pending | null }>(() => ({ pending: null }));
  return <Operations.Provider value={operations}>{children}</Operations.Provider>;
}

export function useBangumiConnection() {
  const scope = usePersonalScope();
  const account = useAccount();
  return useRemote<ConnectionStatus>(
    'bangumi-connection',
    (signal, ctx) => api(path, { signal, accountId: ctx.accountId }),
    { ...scope, enabled: scope.enabled && account.mode === 'invite' },
  );
}

export type BangumiLink = ReturnType<typeof useBangumiLink>;
/**
 * 设置页的绑定状态。导入和账号绑定两段共用这一份，解绑后不会各显示各的。
 * 切换站内账号时由外层按 generation 重建。
 *
 * 会动到绑定的请求都带上用户点击时看到的那个版本。版本对不上就停下来重新查，
 * 由用户看过当前账号后再点，这里任何一处都不拿新版本补发原来的操作。
 */
export function useBangumiLink() {
  const { accountId, mode } = useAccount();
  const operations = useContext(Operations)!;
  const [resuming] = useState(() => operations.pending);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [data, setData] = useState<ConnectionStatus | null>(null);
  const [unknown, setUnknown] = useState(false);
  /** 已经知道手上的状态过时，正在重查。 */
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState<'connect' | 'check' | Pending['kind'] | null>(
    resuming?.kind ?? null,
  );
  const [problem, setProblem] = useState<{ from: 'connect' | 'change'; message: string } | null>(
    null,
  );
  /** 服务端正在处理上一次授权，这时只能查状态，不能再发起。 */
  const [finishing, setFinishing] = useState(false);
  const lock = useRef(!!resuming),
    alive = useRef(true),
    turn = useRef(0),
    latest = useRef<Promise<ConnectionStatus | null>>(Promise.resolve(null)),
    current = useRef<string | null | undefined>(undefined),
    explained = useRef(false);

  const show = useCallback((next: ConnectionStatus) => {
    current.current = next.bindingVersion ?? null;
    setData(next);
    // 服务端说已绑定却没给版本，就没法核对操作对象，按查不到处理。
    setUnknown(!!next.connection && !next.bindingVersion);
    setStale(false);
  }, []);
  /** 重新查绑定状态。只采用最后一次请求的结果，读不到时保留显示，但不能再据此操作。 */
  const refresh = useCallback((): Promise<ConnectionStatus | null> => {
    if (mode !== 'invite' || !alive.current) return Promise.resolve(null);
    const mine = ++turn.current;
    const work = (async () => {
      let next: ConnectionStatus | null = null;
      try {
        next = await api<ConnectionStatus>(path, { accountId });
      } catch {
        // 下面统一处理。
      }
      if (!alive.current) return null;
      // 途中又查了一次，以后一次为准。
      if (mine !== turn.current) return latest.current;
      if (next) show(next);
      else {
        setUnknown(true);
        setStale(false);
      }
      return next;
    })();
    latest.current = work;
    return work;
  }, [accountId, mode, show]);
  /** 旧状态可能已失效，先收起再查。调用方自己说明操作结果。 */
  const recheck = useCallback(() => {
    explained.current = true;
    setStale(true);
    return refresh();
  }, [refresh]);
  // 只管到这次重查有结果为止，之后绑定再变，要重新说明。
  useEffect(() => {
    if (!stale) explained.current = false;
  }, [stale]);

  useLayoutEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    void refresh();
    let cancelled = false;
    // 返回时的首次读取可能早于写入。等原请求结束再查一次，只有仍在显示的页面能解锁。
    if (resuming)
      void resuming.done.then(async (result) => {
        if (cancelled || !alive.current) return;
        const now = await recheck();
        if (cancelled || !alive.current) return;
        if (resuming.kind === 'import') setOutcome(result);
        else if (result.failed && !(resuming.kind === 'unlink' && now && !now.connection)) {
          setProblem({
            from: 'change',
            message: result.message || changeProblem(resuming.kind, now, resuming.version),
          });
        }
        if (operations.pending === resuming) operations.pending = null;
        lock.current = false;
        setBusy(null);
      });
    // 可能在别的标签页或设备上绑定、解绑过，回到这里时再查一次。
    const onFocus = () => void refresh();
    // 从授权页后退时，浏览器会原样恢复离开前的页面，要先解除等待。
    const onShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      if (!operations.pending) {
        lock.current = false;
        setBusy(null);
      }
      setStale(true);
      void refresh();
    };
    window.addEventListener('focus', onFocus);
    window.addEventListener('pageshow', onShow);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('pageshow', onShow);
    };
  }, [refresh, recheck, operations, resuming]);

  function track(kind: Pending['kind']) {
    let finish!: (result: Outcome) => void;
    const done = new Promise<Outcome>((resolve) => {
      finish = resolve;
    });
    const pending = { kind, version: seen, done };
    operations.pending = pending;
    return (result: Outcome) => {
      if (alive.current && operations.pending === pending) operations.pending = null;
      finish(result);
    };
  }

  /** 同一时间只做一件事。连点或连按回车时，后面的在这里就被挡住，不等界面变灰。 */
  function begin(kind: 'connect' | 'unlink' | 'sync' | 'check') {
    if (lock.current || operations.pending) return false;
    lock.current = true;
    setBusy(kind);
    setProblem(null);
    setOutcome(null);
    return true;
  }
  function end() {
    lock.current = false;
    if (alive.current) setBusy(null);
  }
  /**
   * 确认私密导入前先占住绑定，和上面的操作互斥。同一瞬间连点也拦得住。
   */
  function holdForImport() {
    if (lock.current || operations.pending) return null;
    return track('import');
  }
  const trusted = !!data && !unknown && !stale;
  // 用户眼前这份状态的版本。下面的操作都用它，不临时去查。
  const seen = data?.bindingVersion ?? null;

  async function connect() {
    if (!trusted || !begin('connect')) return;
    try {
      const { url } = await api<{ url: string; reused?: boolean }>('/api/me/bangumi/connect', {
        method: 'POST',
        body: { bindingVersion: seen },
        accountId,
      });
      const destination = authorizeUrl(url);
      // 已经离开这一页、换了账号，或途中发现绑定变了，就不再跳走。
      if (!alive.current) return end();
      if (current.current !== seen) {
        end();
        return setProblem({ from: 'connect', message: bindingChanged });
      }
      // 跳转需要时间，按钮保持等待，直到页面真正离开。
      window.location.assign(destination);
    } catch (error) {
      if (alive.current) {
        if (isApiCode(error, 'BGM_AUTH_BUSY')) setFinishing(true);
        else setProblem({ from: 'connect', message: connectProblem(error) });
        if (
          ['BGM_BINDING_CHANGED', 'BGM_LINK_REQUIRED', 'FEATURE_DISABLED'].some((code) =>
            isApiCode(error, code),
          )
        )
          await recheck();
      }
      end();
    }
  }
  /** 授权正在完成时，由用户主动查一次结果。 */
  async function check() {
    if (!begin('check')) return;
    await refresh();
    if (alive.current) setFinishing(false);
    end();
  }
  async function change(action: 'unlink' | 'sync', settings = {}) {
    if (!trusted || !begin(action)) return;
    const finish = track(action);
    let result = { failed: false, message: '' };
    try {
      const next = await api<ConnectionStatus>(path, {
        method: action === 'unlink' ? 'DELETE' : 'PUT',
        body: { ...settings, bindingVersion: seen },
        accountId,
      });
      if (!alive.current) return;
      // 回应可能来得很晚，这期间又换了绑定，所以只用来先收起旧内容，最后以重查为准。
      if (current.current === seen) show(next);
      await refresh();
    } catch (error) {
      const changed = isApiCode(error, 'BGM_BINDING_CHANGED');
      result = { failed: true, message: changed ? bindingChanged : '' };
      if (!alive.current) return;
      const unbound = isApiCode(error, 'BGM_LINK_REQUIRED');
      if (changed) setProblem({ from: 'change', message: bindingChanged });
      // 请求可能已经生效，只是回应没收到，所以先查实际状态再说话。
      const now = await (changed || unbound ? recheck() : refresh());
      if (!alive.current || changed) return;
      if (action === 'unlink' && now && !now.connection) return;
      setProblem({
        from: 'change',
        message: changeProblem(action, now, seen),
      });
    } finally {
      finish(result);
      end();
    }
  }
  return {
    /** 第一次查询还没有结果 */
    checking: mode === 'invite' && !data && !unknown,
    enabled: !!data?.enabled,
    connection: data?.connection ?? null,
    /** 界面上这份绑定的版本，没绑定时为 null */
    version: seen,
    /** 迟到的响应用它核对，读到的是此刻最新一次查询的版本 */
    isCurrent: (version: string | null) => current.current === version,
    known: !!data,
    /** 这次绑定变化是用户操作被拦下时查出来的，操作旁边已经有说明 */
    isExplained: () => explained.current,
    /** 状态是确认过的，可以据此操作 */
    trusted,
    stale,
    unknown,
    local: mode === 'local',
    busy,
    problem,
    finishing,
    refresh,
    recheck,
    connect,
    check,
    change,
    holdForImport,
    outcome,
    /** 用户已经去做别的了，之前的操作提示不再留着 */
    dismiss: () => {
      setProblem(null);
      setOutcome(null);
    },
  };
}

function changeProblem(
  action: 'unlink' | 'sync',
  now: ConnectionStatus | null,
  seen: string | null,
) {
  if (now && (now.bindingVersion ?? null) !== seen) return bindingChanged;
  if (action === 'sync') return '没有确认同步设置是否保存，请看开关现在的状态，需要时再改一次。';
  return now ? '没有解除成功，请再试一次。' : '还不能确认有没有解除绑定，请检查网络后再试。';
}

/** 上一次授权还没处理完时的说明，和「查看绑定状态」按钮放在一起。 */
export function ConnectNote({ link }: { link: BangumiLink }) {
  return link.finishing ? (
    <p className="inline-notice" role="status">
      正在完成授权。稍等一会儿，再查看绑定状态。
    </p>
  ) : link.problem?.from === 'connect' ? (
    <ErrorNotice message={link.problem.message} />
  ) : null;
}

/** 绑定或重新授权的按钮。整页同一时间只放一个。 */
export function ConnectButton({
  link,
  label,
  small,
  disabled,
}: {
  link: BangumiLink;
  label: string;
  small?: boolean;
  disabled?: boolean;
}) {
  const waiting = link.busy === 'connect';
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    if (!waiting) return setStuck(false);
    const timer = setTimeout(() => setStuck(true), 20_000);
    return () => clearTimeout(timer);
  }, [waiting]);
  return (
    <>
      <Button
        type="button"
        variant={small ? 'outline' : 'default'}
        className={small ? 'small' : ''}
        disabled={disabled || !!link.busy || (!link.finishing && !link.trusted)}
        onClick={() => void (link.finishing ? link.check() : link.connect())}
      >
        {link.finishing
          ? link.busy === 'check'
            ? '正在查看…'
            : '查看绑定状态'
          : waiting
            ? '正在打开 Bangumi…'
            : label}
      </Button>
      {waiting && (
        <span className="side-sub" role="status">
          {stuck ? '一直没有跳转的话，刷新页面后再试。' : <span className="sr-only">正在跳转</span>}
        </span>
      )}
    </>
  );
}

export function BangumiConnection({
  link,
  connectShown,
  locked,
}: {
  link: BangumiLink;
  /** 上面的导入区已经放了绑定按钮，这里不再重复 */
  connectShown: boolean;
  /** 正在写入导入结果，先不改绑定 */
  locked: boolean;
}) {
  const { connection } = link;
  if (!link.enabled) return null;
  const on = connection
    ? [
        connection.syncCollection && '收藏状态',
        connection.syncWatched && '进度和观感',
        connection.syncRating && '评分',
      ].filter(Boolean)
    : [];
  const busy = locked || !!link.busy || !link.trusted;
  return (
    <SettingsSection title="账号绑定">
      <SettingsRow
        title={connection ? `已绑定 @${connection.username}` : '还没有绑定'}
        hint={
          connection
            ? on.length > 0 && '重新授权同一账号会保留同步设置。换账号或解绑后，需要重新打开。'
            : '绑定后可以导入私密收藏，也可以选择把记录同步到 Bangumi。'
        }
      >
        {!connectShown && (
          <ConnectButton
            link={link}
            label={connection ? '重新授权' : '绑定 Bangumi'}
            small
            disabled={locked}
          />
        )}
        {connection && (
          <Button
            type="button"
            variant="outline"
            className="small"
            disabled={busy}
            onClick={() => void link.change('unlink')}
          >
            {link.busy === 'unlink' ? '正在解除…' : '解除绑定'}
          </Button>
        )}
      </SettingsRow>
      {!connectShown && <ConnectNote link={link} />}
      {link.problem?.from === 'change' && <ErrorNotice message={link.problem.message} />}
      {connection && (
        <details className="bgm-sync">
          <summary>
            <strong>把记录同步到 Bangumi</strong>
            <span>{on.length ? `已打开：${on.join('、')}` : '都没有打开'}</span>
          </summary>
          <p className="side-sub">
            这里管的是今后发到 Bangumi 的记录，和导入收藏无关。移出书架只影响本站。
          </p>
          <SwitchRow
            id="bangumi-sync-collection"
            title="同步收藏状态到 Bangumi"
            hint={
              connection.syncWatched
                ? '打分、发送总评或同步已看进度时，未收藏的作品会自动加入私密收藏。'
                : '打分或发送总评时，未收藏的作品会自动加入私密收藏。'
            }
            checked={connection.syncCollection}
            disabled={busy}
            onChange={(syncCollection) => void link.change('sync', { syncCollection })}
          />
          <SwitchRow
            id="bangumi-sync-watched"
            title="标记已看或记录单集观感时，同步到 Bangumi"
            hint={
              connection.syncCollection
                ? '未收藏的作品可能先加入 Bangumi 私密收藏，再同步观看进度。'
                : '只同步已经在 Bangumi 收藏的作品。'
            }
            checked={connection.syncWatched}
            disabled={busy}
            onChange={(syncWatched) => void link.change('sync', { syncWatched })}
          />
          <SwitchRow
            id="bangumi-sync-rating"
            title="打分时，同步 Bangumi 当前评分"
            hint="未开启收藏同步时，需先在 Bangumi 收藏作品。"
            checked={connection.syncRating}
            disabled={busy}
            onChange={(syncRating) => void link.change('sync', { syncRating })}
          />
        </details>
      )}
    </SettingsSection>
  );
}
