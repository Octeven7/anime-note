import { useState } from 'react';
import { api, useRemote } from '../lib/api';
import { useAccount, usePersonalScope } from './Account';
import { ErrorNotice } from './common';
import { Button } from './ui/button';

type ConnectionStatus = {
  enabled: boolean;
  connection: {
    username: string;
    bangumiId: number;
    syncWatched: boolean;
    syncRating: boolean;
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

export function BangumiConnection() {
  const account = useAccount();
  const status = useBangumiConnection();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [outcome, setOutcome] = useState(() =>
    typeof window === 'undefined'
      ? null
      : new URLSearchParams(window.location.hash.split('?')[1]).get('bangumi'),
  );
  const connection = status.data?.connection;

  async function change(action: 'connect' | 'unlink' | 'sync', settings = {}) {
    setBusy(true);
    setError('');
    setOutcome(null);
    try {
      if (action === 'connect') {
        const { url } = await api<{ url: string }>('/api/me/bangumi/connect', {
          method: 'POST',
          body: {},
          accountId: account.accountId,
        });
        const destination = new URL(url);
        if (destination.origin !== 'https://bgm.tv' || destination.pathname !== '/oauth/authorize')
          throw new Error('Bangumi 授权地址无效。');
        window.location.assign(destination.href);
        return;
      }
      await api(path, {
        method: action === 'unlink' ? 'DELETE' : 'PUT',
        body: action === 'unlink' ? {} : settings,
        accountId: account.accountId,
      });
      status.reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card data-section">
      <h2 className="section-heading">Bangumi 账号</h2>
      {account.mode === 'local' ? (
        <p className="side-sub">
          当前是本机模式。公开收藏可在上方导入。绑定和已看同步需要使用已配置 Bangumi OAuth
          的邀请制站点。
        </p>
      ) : status.loading && !status.data ? (
        <p className="side-sub" role="status">
          正在检查 Bangumi 授权配置…
        </p>
      ) : status.data && !status.data.enabled ? (
        <p className="side-sub">本站尚未配置 Bangumi OAuth。公开收藏可在上方导入。</p>
      ) : null}
      {outcome === 'connected' && connection && <p role="status">Bangumi 账号已绑定。</p>}
      {outcome === 'failed' && <ErrorNotice message="Bangumi 授权未完成，请重新尝试。" />}
      {(error || status.error) && <ErrorNotice message={error || status.error || ''} />}
      {status.data?.enabled && (
        <>
          {connection ? (
            <>
              <p>已绑定 @{connection.username}</p>
              <label className="bangumi-import-check">
                <input
                  type="checkbox"
                  checked={connection.syncWatched}
                  disabled={busy || status.loading}
                  onChange={(e) => void change('sync', { syncWatched: e.target.checked })}
                />
                在团子手记手动标记单集已看时，同步到 Bangumi
              </label>
              <p className="side-sub">
                同步适用于已加入 Bangumi 收藏的作品。每次只同步手动标记的这一集。
              </p>
              <label className="bangumi-import-check">
                <input
                  type="checkbox"
                  checked={connection.syncRating}
                  disabled={busy || status.loading}
                  onChange={(e) => void change('sync', { syncRating: e.target.checked })}
                />
                在团子手记打分时，同步 Bangumi 当前评分
              </label>
              <p className="side-sub">
                评分同步适用于已加入 Bangumi 收藏的作品。总评可从对应笔记单独发送。
              </p>
            </>
          ) : (
            <p className="side-sub">绑定后可以按需开启已看同步。</p>
          )}
          <div className="data-actions">
            <Button
              type="button"
              variant="outline"
              disabled={busy || status.loading}
              onClick={() => void change('connect')}
            >
              {connection ? '重新授权' : '绑定 Bangumi'}
            </Button>
            {connection && (
              <Button
                type="button"
                variant="ghost"
                disabled={busy || status.loading}
                onClick={() => void change('unlink')}
              >
                解除绑定
              </Button>
            )}
          </div>
        </>
      )}
    </section>
  );
}
