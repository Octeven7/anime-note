import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Check, X } from 'lucide-react';
import {
  Dialog,
  DialogPortal,
  DialogOverlay,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogClose,
} from './ui/dialog';
import { Button } from './ui/button';
import { FeelFace } from './common';
import { feelMood, logoMood, shake } from '../motion/moods';
import { useAccount } from './Account';
import { api, isApiCode } from '../lib/api';
import { feelings, type Feeling, type Note, type Progress } from '../types';

export interface QuickEpisode {
  id: string;
  sort: number;
  name?: string;
  name_cn?: string;
}
interface QuickResult {
  note: Note;
  progress: Progress;
  replayed: boolean;
  bangumiSync?: { ok: boolean; message: string };
}

/** 每次打开生成一个幂等键；网络失败后重试沿用同一个，后端不会记两次。 */
function newKey() {
  return typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/**
 * 快速记一集：选一个观感，可选写一句话，提交后保存为私密手记并标记这一话已看。
 * 收藏状态不变。想写完整笔记或换一话时去作品详情。
 */
export function QuickRecordDialog({
  subjectId,
  subjectTitle,
  episode,
  hint,
  onSaved,
  onClose,
}: {
  subjectId: string;
  subjectTitle: string;
  episode: QuickEpisode;
  /** 目标集说明，例如放送表提示这是最新播出话。 */
  hint?: string;
  onSaved: () => void;
  onClose: () => void;
}) {
  const account = useAccount();
  const accountRef = useRef(account.accountId);
  const actions = useRef<HTMLDivElement>(null);
  const [key] = useState(newKey),
    [feeling, setFeeling] = useState<Feeling | null>(null),
    [body, setBody] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [watchedElsewhere, setWatchedElsewhere] = useState(false),
    [result, setResult] = useState<QuickResult | null>(null);
  useEffect(() => {
    if (account.accountId !== accountRef.current) onClose();
  }, [account.accountId, onClose]);

  const episodeName = episode.name_cn || episode.name;
  const detailHref = `#/subject/${subjectId}`;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!feeling || busy) return;
    setBusy(true);
    setError('');
    try {
      const saved = await api<QuickResult>(
        `/api/me/subjects/${encodeURIComponent(subjectId)}/episodes/${encodeURIComponent(episode.id)}/quick-record`,
        {
          method: 'POST',
          body: { feeling, ...(body.trim() ? { body: body.trim() } : {}), idempotencyKey: key },
          accountId: account.accountId,
        },
      );
      setResult(saved);
      logoMood('ok');
      onSaved();
    } catch (e) {
      if (isApiCode(e, 'EPISODE_ALREADY_WATCHED')) {
        setWatchedElsewhere(true);
        onSaved();
      } else {
        setError((e as Error).message);
        logoMood('bad');
        shake(actions.current);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogPortal>
        <DialogOverlay className="dialog-overlay" />
        <DialogContent className="quick-dialog">
          <header className="share-dialog-head">
            <div>
              <DialogTitle className="drawer-title">记第 {episode.sort} 话</DialogTitle>
              <DialogDescription className="drawer-sub">
                {subjectTitle}
                {episodeName ? ` · ${episodeName}` : ''}
              </DialogDescription>
            </div>
            <DialogClose asChild>
              <button type="button" className="icon-button" aria-label="关闭" disabled={busy}>
                <X size={20} />
              </button>
            </DialogClose>
          </header>

          {result ? (
            <div className="quick-done drop-in" role="status">
              <span className="seen-stamp">
                <Check size={16} strokeWidth={3} />
                已看
              </span>
              <p>已记下第 {episode.sort} 话，手记保存为仅自己可见。</p>
              {result.bangumiSync && (
                <p className={result.bangumiSync.ok ? 'side-sub' : 'filter-error'}>
                  Bangumi：{result.bangumiSync.message}
                  {!result.bangumiSync.ok && '（本地记录已保存）'}
                </p>
              )}
              <div className="quick-actions">
                <Button onClick={onClose}>好的</Button>
                <a className="link-button" href={detailHref} onClick={onClose}>
                  去作品页补写
                </a>
              </div>
            </div>
          ) : watchedElsewhere ? (
            <div className="quick-done drop-in" role="alert">
              <p>这一话已经标为已看了，可能是在别的页面或设备上记过。</p>
              <div className="quick-actions">
                <Button asChild>
                  <a href={detailHref} onClick={onClose}>
                    打开作品页编辑
                  </a>
                </Button>
                <Button variant="ghost" onClick={onClose}>
                  关闭
                </Button>
              </div>
            </div>
          ) : (
            <form className="quick-form" onSubmit={(e) => void submit(e)}>
              {hint && <p className="side-sub">{hint}</p>}
              <fieldset className="quick-feelings" disabled={busy}>
                <legend>这一话的观感</legend>
                {feelings.map((f, i) => (
                  <label key={f.value} className={`quick-feel feel-${i}`}>
                    <input
                      type="radio"
                      name="quick-feeling"
                      value={f.value}
                      checked={feeling === f.value}
                      onChange={(e) => {
                        setFeeling(f.value);
                        feelMood(e.currentTarget.parentElement, i);
                      }}
                    />
                    <FeelFace value={f.value} size={34} />
                    <span>{f.label}</span>
                  </label>
                ))}
              </fieldset>
              <label className="quick-body">
                一句话（可选）
                <textarea
                  rows={3}
                  maxLength={2000}
                  value={body}
                  disabled={busy}
                  placeholder="想到什么写什么，之后可以在作品页补完整。"
                  onChange={(e) => setBody(e.target.value)}
                />
              </label>
              {error && (
                <p className="filter-error" role="alert">
                  {error}
                </p>
              )}
              <div className="quick-actions" ref={actions}>
                <Button type="submit" disabled={!feeling || busy}>
                  {busy ? '正在保存……' : error ? '重试' : '记下并标为已看'}
                </Button>
                <a className="link-button" href={detailHref} onClick={onClose}>
                  记别的话
                </a>
              </div>
            </form>
          )}
        </DialogContent>
      </DialogPortal>
    </Dialog>
  );
}
