import { useLayoutEffect, useRef, useState } from 'react';
import { SyncNotice } from './SyncNotice';
import { Star } from 'lucide-react';
import { api, useRemote, formatDate } from '../lib/api';
import { useAccount, usePersonalScope } from './Account';
import { useBangumiConnection } from './BangumiConnection';
import { play, stop } from '../motion/core';
import { Roll } from '../motion/hooks';
import { logoMood } from '../motion/moods';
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
  const box = useRef<HTMLDivElement>(null),
    last = useRef(value),
    clicked = useRef(false);
  // 星星接力：分数存好之后，从旧分数一颗颗跳到新分数。
  useLayoutEffect(() => {
    const old = last.current,
      now = value ?? 0;
    last.current = value;
    if (old === value || value === null) return;
    const from = old ?? 0;
    // 打开页面时读到已有的分数不算，只有自己刚点的才跳
    if (!clicked.current) return;
    clicked.current = false;
    box.current?.querySelectorAll('svg').forEach((star, k) => {
      stop(star);
      if (k >= from && k < now)
        void play(
          star,
          [
            { transform: 'none' },
            { transform: 'translateY(-7px) scale(1.25) rotate(-14deg)', offset: 0.45 },
            { transform: 'none' },
          ],
          220,
          { delay: (k - from) * 20 },
        );
      if (k >= now && k < from)
        void play(
          star,
          [{ transform: 'none' }, { transform: 'scale(.8)', offset: 0.6 }, { transform: 'none' }],
          140,
          { delay: (from - 1 - k) * 18 },
        );
    });
  }, [value]);
  return (
    <div
      ref={box}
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
          onClick={() => {
            clicked.current = true;
            onChange(score);
          }}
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
      logoMood('nod');
      onChanged();
    } catch (e) {
      setError((e as Error).message);
      logoMood('bad');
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
        <span className="my-score">
          <Roll value={score ?? '—'} ready={!!latest} /> / 10
        </span>
      </div>
      <StarRating
        value={score}
        disabled={busy || (state.loading && !state.data && !saved)}
        onChange={(value) => void rate(value)}
      />
      <p className="side-sub" role="status">
        {busy ? '正在保存分数…' : ''}
      </p>
      {sync?.requestId && (
        <SyncNotice
          key={sync.requestId}
          label="评分"
          path={`/api/me/bangumi/writes/${sync.requestId}`}
        />
      )}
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
