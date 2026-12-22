import { useEffect, useRef, useState } from 'react';
import { Check, PenLine } from 'lucide-react';
import { Button } from './ui/button';
import { FeelFace } from './common';
import { useAccount } from './Account';
import { api, isApiCode } from '../lib/api';
import { feelings, type Episode, type Feeling } from '../types';
import { feelMood, logoMood, shake } from '../motion/moods';

const newKey = () =>
  typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

/**
 * 曲线下面的快速记录：点一只团子，曲线上先用虚线画出它会落在哪，
 * 点「记下」才保存。没看过的话走快速记录（同时标为已看），
 * 已看过的话新建一条仅自己可见的笔记。想多写几句就打开笔记页，选好的观感会带过去。
 */
export function CurveRecord({
  subjectId,
  episode,
  seen,
  rated,
  onPreview,
  onSaved,
  onMore,
}: {
  subjectId: string;
  episode: Episode;
  seen: boolean;
  /** 这一话是否已经有观感 */
  rated: boolean;
  onPreview: (feeling: Feeling | null) => void;
  onSaved: () => void;
  onMore: (feeling: Feeling | null) => void;
}) {
  const account = useAccount();
  const [pick, setPick] = useState<Feeling | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const key = useRef(newKey()),
    row = useRef<HTMLDivElement>(null);
  const choose = (f: Feeling | null) => {
    // 换了内容就换一个幂等键；同一份内容重试时沿用，不会记两次
    if (f !== pick) key.current = newKey();
    setPick(f);
    setError('');
    onPreview(f);
  };
  useEffect(() => {
    choose(null);
  }, [episode.id]);
  async function save() {
    if (!pick || busy) return;
    setBusy(true);
    setError('');
    const personal = { accountId: account.accountId };
    const note = () =>
      api('/api/me/notes', {
        method: 'POST',
        body: {
          subjectId,
          episodeId: episode.id,
          scope: 'episode',
          feeling: pick,
          visibility: 'private',
          idempotencyKey: key.current,
        },
        ...personal,
      });
    try {
      if (seen) await note();
      else
        try {
          await api(
            `/api/me/subjects/${encodeURIComponent(subjectId)}/episodes/${encodeURIComponent(episode.id)}/quick-record`,
            { method: 'POST', body: { feeling: pick, idempotencyKey: key.current }, ...personal },
          );
        } catch (e) {
          // 刚在别的页面标过已看：改为给这一话补一条观感
          if (!isApiCode(e, 'EPISODE_ALREADY_WATCHED')) throw e;
          await note();
        }
      choose(null);
      logoMood('nod');
      onSaved();
    } catch (e) {
      setError((e as Error).message);
      logoMood('bad');
      shake(row.current);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="curve-record" ref={row}>
      <strong className="curve-record-ep">第 {episode.sort} 话</strong>
      <div className="curve-record-tray" role="group" aria-label={`第 ${episode.sort} 话的观感`}>
        {[...feelings].reverse().map((f) => {
          const index = feelings.indexOf(f);
          return (
            <button
              type="button"
              key={f.value}
              className={pick === f.value ? `feel-${index}` : undefined}
              aria-pressed={pick === f.value}
              disabled={busy}
              onClick={(e) => {
                const next = pick === f.value ? null : f.value;
                choose(next);
                if (next) feelMood(e.currentTarget, index);
              }}
            >
              <FeelFace value={f.value} size={32} />
              <span>{f.label}</span>
            </button>
          );
        })}
      </div>
      <div className="curve-record-actions">
        <Button className="small" disabled={!pick || busy} onClick={() => void save()}>
          <Check size={15} />
          {busy ? '保存中…' : error ? '重试' : rated ? '再记一次' : '记下'}
        </Button>
        <Button variant="ghost" onClick={() => onMore(pick)}>
          <PenLine size={15} />
          写长一点
        </Button>
      </div>
      <p className="curve-record-hint" role={error ? 'alert' : undefined}>
        {error ||
          (seen ? '记下后保存为仅自己可见的笔记。' : '记下后标为已看，保存为仅自己可见的笔记。')}
      </p>
    </div>
  );
}
