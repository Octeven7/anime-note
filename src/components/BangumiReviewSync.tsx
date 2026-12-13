import { useState } from 'react';
import { SyncNotice } from './SyncNotice';
import { api } from '../lib/api';
import { Button } from './ui/button';
import { useAccount } from './Account';

type Preview = {
  token: string;
  username: string;
  targetPrivate: boolean;
  missing: boolean;
  existing: string;
  body: string;
  allowed: boolean;
};

export function BangumiReviewSync({ noteId }: { noteId: string }) {
  const account = useAccount();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [requestId, setRequestId] = useState('');
  const [error, setError] = useState('');
  const path = `/api/me/bangumi/reviews/${noteId}`;
  async function submit(plan?: Preview) {
    setBusy(true);
    setRequestId('');
    setError('');
    setPreview(null);
    try {
      if (plan) {
        const result = await api<{ requestId: string }>(path, {
          method: 'POST',
          body: { token: plan.token },
          accountId: account.accountId,
        });
        setRequestId(result.requestId);
      } else setPreview(await api<Preview>(path, { accountId: account.accountId }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="bangumi-import-row">
      {!preview && (
        <Button type="button" variant="ghost" disabled={busy} onClick={() => void submit()}>
          同步为 Bangumi 收藏短评
        </Button>
      )}
      {busy && <p role="status">正在联系 Bangumi…</p>}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {requestId && (
        <SyncNotice key={requestId} label="总评" path={`/api/me/bangumi/writes/${requestId}`} />
      )}
      {preview && (
        <>
          <p>
            目标账号 @{preview.username} · {preview.targetPrivate ? '仅自己可见' : '公开收藏'}
          </p>
          {preview.missing && <p>确认后将先在 Bangumi 创建私密收藏。</p>}
          <dl>
            {preview.existing && (
              <div>
                <dt>当前 Bangumi 短评</dt>
                <dd>{preview.existing}</dd>
              </div>
            )}
            <div>
              <dt>将发送的总评正文</dt>
              <dd>{preview.body}</dd>
            </div>
          </dl>
          {!preview.allowed && (
            <p>这篇总评有可见范围限制。请先在 Bangumi 将此收藏设为仅自己可见，再重新预览。</p>
          )}
          <div className="data-actions">
            {preview.allowed && (
              <Button type="button" onClick={() => void submit(preview)}>
                {preview.existing && preview.existing !== preview.body
                  ? '确认覆盖 Bangumi 短评'
                  : '确认同步短评'}
              </Button>
            )}
            <Button type="button" variant="ghost" onClick={() => setPreview(null)}>
              取消
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
