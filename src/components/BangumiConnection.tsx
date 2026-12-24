import { useState } from 'react';
import { api, useRemote } from '../lib/api';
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
    <SettingsSection title="账号绑定" hint={connection && '移出书架只影响本站。'}>
      {account.mode === 'local' ? (
        <p className="side-sub">本机模式不能绑定 Bangumi，公开收藏可在下方导入。</p>
      ) : status.loading && !status.data ? (
        <p className="side-sub" role="status">
          正在检查 Bangumi 授权配置…
        </p>
      ) : status.data && !status.data.enabled ? (
        <p className="side-sub">本站尚未配置 Bangumi OAuth。公开收藏可在下方导入。</p>
      ) : null}
      {outcome === 'connected' && connection && (
        <p className="inline-notice" role="status">
          Bangumi 账号已绑定。
        </p>
      )}
      {outcome === 'failed' && <ErrorNotice message="Bangumi 授权未完成，请重新尝试。" />}
      {(error || status.error) && <ErrorNotice message={error || status.error || ''} />}
      {status.data?.enabled && (
        <>
          <SettingsRow
            title={connection ? `已绑定 @${connection.username}` : '还没有绑定'}
            hint={connection ? undefined : '绑定后可以同步收藏、进度和评分，也能导入私密收藏。'}
          >
            <Button
              type="button"
              variant="outline"
              className="small"
              disabled={busy || status.loading}
              onClick={() => void change('connect')}
            >
              {connection ? '重新授权' : '绑定 Bangumi'}
            </Button>
            {connection && (
              <Button
                type="button"
                variant="ghost"
                className="small"
                disabled={busy || status.loading}
                onClick={() => void change('unlink')}
              >
                解除绑定
              </Button>
            )}
          </SettingsRow>
          {connection && (
            <>
              <SwitchRow
                id="bangumi-sync-collection"
                title="同步收藏状态到 Bangumi"
                hint="打分或发送总评时，未收藏的作品会自动加入私密收藏。"
                checked={connection.syncCollection}
                disabled={busy || status.loading}
                onChange={(syncCollection) => void change('sync', { syncCollection })}
              />
              <SwitchRow
                id="bangumi-sync-watched"
                title="标记已看或记录单集观感时，同步到 Bangumi"
                hint="只对已在 Bangumi 收藏的作品生效。"
                checked={connection.syncWatched}
                disabled={busy || status.loading}
                onChange={(syncWatched) => void change('sync', { syncWatched })}
              />
              <SwitchRow
                id="bangumi-sync-rating"
                title="打分时，同步 Bangumi 当前评分"
                hint="未开启收藏同步时，需先在 Bangumi 收藏作品。"
                checked={connection.syncRating}
                disabled={busy || status.loading}
                onChange={(syncRating) => void change('sync', { syncRating })}
              />
            </>
          )}
        </>
      )}
    </SettingsSection>
  );
}
