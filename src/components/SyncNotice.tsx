import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { useAccount } from './Account';

export function SyncNotice({ path, label = '' }: { path: string; label?: string }) {
  const { accountId } = useAccount();
  const [text, setText] = useState('同步中…');
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const deadline = Date.now() + 30 * 60_000;
    let hide = setTimeout(() => setText(''), 5000);
    let timer = setTimeout(check, 500);
    async function check() {
      let wait = 1500;
      try {
        const result = await api<{ state: string; retryAfterMs?: number }>(path, {
          accountId,
          signal,
          timeoutMs: 5000,
        });
        if (signal.aborted) return;
        if (result.state !== 'pending') {
          clearTimeout(hide);
          setText(
            result.state === 'success' ? '同步成功' : result.state === 'failed' ? '同步失败' : '',
          );
          hide = setTimeout(() => setText(''), 2000);
          return;
        }
        wait = Math.max(wait, result.retryAfterMs ?? 0);
      } catch {
        wait = 10000;
      }
      if (!signal.aborted && Date.now() < deadline) timer = setTimeout(check, wait);
    }
    return () => {
      controller.abort();
      clearTimeout(timer);
      clearTimeout(hide);
    };
  }, [accountId, path]);
  return text ? (
    <p className="inline-notice" role="status">
      {label}
      {text}
    </p>
  ) : null;
}
