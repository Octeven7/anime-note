import { useRef, useState } from 'react';
import { SyncNotice } from './SyncNotice';
import { Star } from 'lucide-react';
import { api, useRemote, formatDate } from '../lib/api';
import { useAccount, usePersonalScope } from './Account';
import { useBangumiConnection } from './BangumiConnection';
import type { Ratings } from '../types';

export function StarRating({
  value,
  disabled,
  onChange,
}: {
  value: number | null;
  disabled?: boolean;
  onChange: (value: number) => void;
}) {
  const [hover, setHover] = useState<number | null>(null);
  return (
    <div
      className="star-rating"
      role="group"
      aria-label="我的整体评分"
      onMouseLeave={() => setHover(null)}
    >
      {Array.from({ length: 10 }, (_, i) => i + 1).map((score) => (
        <button
          key={score}
          type="button"
          aria-label={`评为 ${score} 分`}
          aria-pressed={value === score}
          disabled={disabled}
          onMouseEnter={() => setHover(score)}
          onFocus={() => setHover(score)}
          onBlur={() => setHover(null)}
          onClick={() => onChange(score)}
          className={(hover ?? value ?? 0) >= score ? 'lit' : ''}
        >
          <Star size={22} strokeWidth={2} aria-hidden="true" />
        </button>
      ))}
    </div>
  );
}

export function SubjectRating({
  subjectId,
  revision,
  onChanged,
  onRated,
  onBusyChange,
  showHistory = true,
}: {
  subjectId: string;
  revision: number;
  onChanged: () => void;
  onRated?: (score: number) => void;
  onBusyChange?: (busy: boolean) => void;
  showHistory?: boolean;
}) {
  const account = useAccount();
  const bangumi = useBangumiConnection();
  const state = useRemote<Ratings>(
    `${subjectId}:${revision}`,
    (signal, ctx) =>
      api(`/api/me/subjects/${subjectId}/ratings`, { signal, accountId: ctx.accountId }),
    usePersonalScope(),
  );
  const [saved, setSaved] = useState<Ratings | null>(null),
    [busy, setBusy] = useState(false),
    [open, setOpen] = useState(false),
    [error, setError] = useState('');
  const [sync, setSync] = useState<Ratings['bangumiSync']>();
  const lock = useRef(false);
  const latest =
    saved && (!state.data?.current || saved.current!.rated_at >= state.data.current.rated_at)
      ? saved
      : state.data;
  const score = latest?.current?.score ?? null;
  async function rate(value: number) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    onBusyChange?.(true);
    setError('');
    setSync(undefined);
    try {
      const result = await api<Ratings>(`/api/me/subjects/${subjectId}/ratings`, {
        method: 'POST',
        body: { score: value },
        accountId: account.accountId,
      });
      setSaved(result);
      setSync(result.bangumiSync);
      onRated?.(value);
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      lock.current = false;
      setBusy(false);
      onBusyChange?.(false);
    }
  }
  const history = latest?.items || [];
  async function retrySync() {
    setBusy(true);
    setError('');
    try {
      setSync(
        await api<NonNullable<Ratings['bangumiSync']>>(`/api/me/bangumi/ratings/${subjectId}`, {
          method: 'POST',
          body: {},
          accountId: account.accountId,
        }),
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="my-rating">
      <div className="side-row">
        <span className="side-label">我的评分</span>
        <span className="my-score">{score ?? '—'} / 10</span>
      </div>
      <StarRating
        value={score}
        disabled={busy || (state.loading && !state.data && !saved)}
        onChange={(value) => void rate(value)}
      />
      <p className="side-sub" role="status">
        {busy ? '正在保存分数…' : '点第几颗星就是几分，独立于文字总评。'}
      </p>
      {sync?.requestId && <SyncNotice key={sync.requestId} label="评分" path={`/api/me/bangumi/writes/${sync.requestId}`} />}
      {sync && !sync.requestId && (
        <p className="side-sub" role="status">
          {sync.message}
        </p>
      )}
      {(sync?.ok === false || (score !== null && bangumi.data?.connection)) && (
        <button
          type="button"
          className="link-button"
          disabled={busy}
          onClick={() => void retrySync()}
        >
          {sync?.ok === false ? '重试同步评分' : '同步当前评分到 Bangumi'}
        </button>
      )}
      {showHistory && history.length > 0 && (
        <>
          <button
            type="button"
            className="link-button"
            aria-expanded={open}
            onClick={() => setOpen((o) => !o)}
          >
            {open ? '▾' : '▸'} 评分历史（{history.length}）
          </button>
          {open && (
            <ul className="rating-history drop-in">
              {history.map((item) => (
                <li key={item.id}>
                  <span>{formatDate(item.rated_at)}</span>
                  <strong>{item.score} 分</strong>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {(error || state.error) && (
        <p role="alert" className="error side-sub">
          {error || state.error}
        </p>
      )}
    </section>
  );
}
