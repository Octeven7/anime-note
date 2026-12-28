import { useCallback, useEffect, useRef, useState } from 'react';
import { api, isApiCode, useRemote } from '../lib/api';
import { authorizeUrl, connectProblem } from '../lib/bangumi';
import { useAccount, usePersonalScope } from './Account';
import { ErrorNotice } from './common';
import { Button } from './ui/button';
import { SettingsRow, SettingsSection, SwitchRow } from './SettingsSection';

type ConnectionStatus = {
  enabled: boolean;
  connection: {
    username: string;
    bangumiId: number;
    syncWatched: boolean;
    syncRating: boolean;
    syncCollection: boolean;
  } | null;
};
const path = '/api/me/bangumi/connection';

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
 */
export function useBangumiLink() {
  const { accountId, mode } = useAccount();
  const [data, setData] = useState<ConnectionStatus | null>(null);
  const [unknown, setUnknown] = useState(false);
  const [busy, setBusy] = useState<'connect' | 'unlink' | 'sync' | 'check' | null>(null);
  const [problem, setProblem] = useState<{ from: 'connect' | 'change'; message: string } | null>(
    null,
  );
  /** 服务端正在处理上一次授权，这时只能查状态，不能再发起。 */
  const [finishing, setFinishing] = useState(false);
  const lock = useRef(false),
    alive = useRef(true),
    turn = useRef(0);

  const accept = useCallback((next: ConnectionStatus) => {
    turn.current++;
    setData(next);
    setUnknown(false);
  }, []);
  /** 重新查绑定状态。只采用最后一次请求的结果，读不到时保留已知状态。 */
  const refresh = useCallback(async () => {
    if (mode !== 'invite') return null;
    const mine = ++turn.current;
    try {
      const next = await api<ConnectionStatus>(path, { accountId });
      if (mine !== turn.current) return null;
      accept(next);
      return next;
    } catch {
      if (mine === turn.current) setUnknown(true);
      return null;
    }
  }, [accountId, mode, accept]);

  useEffect(() => {
    alive.current = true;
    void refresh();
    // 可能在别的标签页绑定或解绑过，回到这里时再查一次。
    const onFocus = () => void refresh();
    // 从授权页后退时，浏览器会原样恢复离开前的页面，要先解除等待。
    const onShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      lock.current = false;
      setBusy(null);
      void refresh();
    };
    window.addEventListener('focus', onFocus);
    window.addEventListener('pageshow', onShow);
    return () => {
      alive.current = false;
      turn.current++;
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('pageshow', onShow);
    };
  }, [refresh]);

  /** 同一时间只做一件事。连点或连按回车时，后面的在这里就被挡住，不等界面变灰。 */
  function begin(kind: 'connect' | 'unlink' | 'sync' | 'check') {
    if (lock.current) return false;
    lock.current = true;
    setBusy(kind);
    setProblem(null);
    return true;
  }
  function end() {
    lock.current = false;
    if (alive.current) setBusy(null);
  }

  async function connect() {
    if (!begin('connect')) return;
    try {
      const { url } = await api<{ url: string; reused?: boolean }>('/api/me/bangumi/connect', {
        method: 'POST',
        body: {},
        accountId,
      });
      const destination = authorizeUrl(url);
      // 已经离开这一页或换了账号，就不再跳走。
      if (!alive.current) return end();
      // 跳转需要时间，按钮保持等待，直到页面真正离开。
      window.location.assign(destination);
    } catch (error) {
      end();
      if (!alive.current) return;
      if (isApiCode(error, 'BGM_AUTH_BUSY')) return setFinishing(true);
      if (isApiCode(error, 'FEATURE_DISABLED')) void refresh();
      setProblem({ from: 'connect', message: connectProblem(error) });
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
    if (!begin(action)) return false;
    try {
      const next = await api<ConnectionStatus>(path, {
        method: action === 'unlink' ? 'DELETE' : 'PUT',
        body: action === 'unlink' ? {} : settings,
        accountId,
      });
      if (alive.current) accept(next);
      return true;
    } catch {
      if (!alive.current) return false;
      // 请求可能已经生效，只是回应没收到，所以先查实际状态再说话。
      const now = await refresh();
      if (action === 'unlink' && now && !now.connection) return true;
      if (alive.current)
        setProblem({
          from: 'change',
          message:
            action === 'sync'
              ? '没有确认同步设置是否保存，请看开关现在的状态，需要时再改一次。'
              : now
                ? '没有解除成功，请再试一次。'
                : '还不能确认有没有解除绑定，请检查网络后再试。',
        });
      return false;
    } finally {
      end();
    }
  }
  return {
    /** 第一次查询还没有结果 */
    checking: mode === 'invite' && !data && !unknown,
    enabled: !!data?.enabled,
    connection: data?.connection ?? null,
    known: !!data,
    unknown,
    local: mode === 'local',
    busy,
    problem,
    finishing,
    refresh,
    connect,
    check,
    change,
  };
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
        disabled={disabled || !!link.busy}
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
  const busy = locked || !!link.busy;
  return (
    <SettingsSection title="账号绑定">
      <SettingsRow
        title={connection ? `已绑定 @${connection.username}` : '还没有绑定'}
        hint={
          connection
            ? on.length > 0 && '重新授权会关掉已打开的同步，需要再打开。'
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
            hint="打分或发送总评时，未收藏的作品会自动加入私密收藏。"
            checked={connection.syncCollection}
            disabled={busy}
            onChange={(syncCollection) => void link.change('sync', { syncCollection })}
          />
          <SwitchRow
            id="bangumi-sync-watched"
            title="标记已看或记录单集观感时，同步到 Bangumi"
            hint="只对已在 Bangumi 收藏的作品生效。"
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
