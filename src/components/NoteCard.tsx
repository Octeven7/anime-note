import { useMemo, useRef, useState } from 'react';
import { Pencil, Trash2, History, Download, EyeOff, Share2 } from 'lucide-react';
import { Button } from './ui/button';
import { Feel } from './common';
import { NoteBody } from '../Markdown';
import { api, download, formatDate } from '../lib/api';
import type { Note } from '../types';
import { liftOff } from '../motion/core';
import { logoMood } from '../motion/moods';
import { noteTitle } from '../lib/noteTitle';
import { useAccount } from './Account';
import { BangumiReviewSync } from './BangumiReviewSync';
import { ShareCardFeature, shareCardsEnabled } from './ShareCardFeature';
import {
  arrangeShots,
  SceneImagesError,
  SceneLightbox,
  SceneThumbs,
  useSceneImages,
} from './SceneImages';
export function meaningful(n: Note) {
  return !!(
    n.draft.title?.trim() ||
    n.draft.body.trim() ||
    n.draft.feeling ||
    n.draft.scenes.some((scene) => scene.text.trim()) ||
    n.published
  );
}
export function NoteCard({
  note,
  onEdit,
  onChanged,
  onDeleted,
  hideTitle = false,
  sceneImages = false,
}: {
  note: Note;
  onEdit: (n: Note) => void;
  onChanged: () => void;
  onDeleted?: () => void;
  hideTitle?: boolean;
  /** 展开详情时读取本人的名场面截图；列表页不读取。 */
  sceneImages?: boolean;
}) {
  const account = useAccount();
  const card = useRef<HTMLElement>(null);
  const images = useSceneImages(note, sceneImages);
  const shots = useMemo(
    () => arrangeShots(note.draft.scenes, images.data?.items ?? []),
    [note.draft.scenes, images.data],
  );
  const [viewing, setViewing] = useState<number | null>(null);
  const [confirming, setConfirming] = useState(false),
    [sharing, setSharing] = useState(false);
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [history, setHistory] = useState<
      | {
          body: string;
          version: number;
          state?: 'draft' | 'published';
          createdAt: string;
          isPublic: boolean;
          spoiler: boolean | null;
          score?: number | null;
        }[]
      | null
    >(null);
  const action = async (name: string) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (name === 'delete') {
        await api(`/api/me/notes/${note.id}`, {
          method: 'DELETE',
          body: { expectedVersion: note.version },
          accountId: account.accountId,
        });
        liftOff(card.current?.closest('.note-index-row') ?? card.current);
        onDeleted?.();
      } else if (name === 'unpublish')
        await api(`/api/me/notes/${note.id}/unpublish`, {
          method: 'POST',
          body: { expectedVersion: note.version },
          accountId: account.accountId,
        });
      else {
        const result = await api<{ items: NonNullable<typeof history> }>(
          `/api/me/notes/${note.id}/history`,
          { accountId: account.accountId },
        );
        setHistory(result.items);
        return;
      }
      onChanged();
    } catch (e) {
      setError((e as Error).message);
      logoMood('bad');
    } finally {
      setBusy(false);
    }
  };
  const dirty =
    note.published &&
    ((note.draft.title ?? '') !== (note.published.title ?? '') ||
      note.draft.body !== note.published.body ||
      note.draft.feeling !== note.published.feeling ||
      JSON.stringify(note.draft.scenes) !== JSON.stringify(note.published.scenes) ||
      note.draft.isPublic !== note.published.isPublic);
  const audience =
    note.published?.visibility ??
    (note.published?.isPublic ? 'public' : note.published ? 'private' : null);
  const state = !note.published
    ? { key: 'draft', label: '草稿' }
    : audience === 'public'
      ? { key: 'public', label: '已公开' }
      : audience === 'followers'
        ? { key: 'followers', label: '仅关注者可见' }
        : { key: 'private', label: '仅自己可见' };
  return (
    <article className="history-item note-card" ref={card}>
      {!hideTitle && <h3 className="note-card-title">{noteTitle(note)}</h3>}
      <div className="note-metadata">
        <a href={`#/subject/${note.subjectId}`} className="note-subject">
          {note.subjectTitle}
        </a>
        <span className="note-scope">
          {note.scope === 'overall' ? '整体感想' : `第 ${note.episode?.sort ?? '?'} 话`}
        </span>
        <Feel value={note.draft.feeling} />
        {note.published?.score !== null && note.published?.score !== undefined && (
          <span>
            整体评分 <strong>{note.published.score} / 10</strong>
          </span>
        )}
        <span className={`note-state state-${state.key}`}>{state.label}</span>
        {dirty && <span className="note-state state-dirty">有未发布修改</span>}
        <time>{formatDate(note.updatedAt)}</time>
      </div>
      {(note.draft.body.trim() || !note.draft.feeling) && (
        <NoteBody
          body={
            note.draft.body ||
            (note.scope === 'overall' && note.published ? '本次未填写文字感想。' : '尚未填写正文。')
          }
        />
      )}
      {note.draft.scenes.length > 0 && (
        <section className="note-scenes" aria-label="名场面">
          <h4 className="note-scenes-title">名场面</h4>
          {note.draft.scenes.map((s, i) => {
            const offset = shots.findIndex((shot) => shot.sceneId === s.sceneId);
            const own = offset < 0 ? [] : shots.filter((shot) => shot.sceneId === s.sceneId);
            return (
              <div key={s.sceneId ?? i} className={`scene-entry${own.length ? ' has-shots' : ''}`}>
                <SceneThumbs shots={own} offset={offset} onOpen={setViewing} />
                <p className="scene-line">
                  <span className="timestamp">{s.time || '--:--'}</span>
                  {s.text}
                </p>
              </div>
            );
          })}
        </section>
      )}
      {images.wanted && images.error && <SceneImagesError onRetry={images.reload} />}
      {viewing !== null && (
        <SceneLightbox
          shots={shots}
          index={Math.min(viewing, shots.length - 1)}
          onIndex={setViewing}
          onClose={() => setViewing(null)}
        />
      )}
      <div className="note-actions">
        <Button variant="ghost" onClick={() => onEdit(note)}>
          <Pencil size={14} />
          编辑 / 可见性
        </Button>
        <Button variant="ghost" disabled={busy} onClick={() => void action('history')}>
          <History size={14} />
          历史
        </Button>
        {(audience === 'public' || audience === 'followers') && (
          <Button variant="ghost" disabled={busy} onClick={() => void action('unpublish')}>
            <EyeOff size={14} />
            撤回公开
          </Button>
        )}
        <Button
          variant="ghost"
          onClick={() =>
            download(
              `${note.subjectTitle}-${note.scope === 'overall' ? '总评' : note.episode?.sort}.md`,
              `# ${noteTitle(note)}\n\n${note.subjectTitle} · ${note.scope === 'overall' ? '整体感想' : `第 ${note.episode?.sort} 话`}\n\n${note.draft.body}\n\n${note.draft.scenes.map((s) => `- ${s.time} ${s.text}`).join('\n')}`,
            )
          }
        >
          <Download size={14} />
          导出
        </Button>
        {shareCardsEnabled && note.scope === 'episode' && (
          <Button variant="ghost" onClick={() => setSharing(true)}>
            <Share2 size={14} />
            分享卡片
          </Button>
        )}
        <Button variant="ghost" disabled={busy} onClick={() => setConfirming(true)}>
          <Trash2 size={14} />
          删除
        </Button>
      </div>
      {sharing && (
        <ShareCardFeature
          target={{ kind: 'episode', noteId: note.id }}
          onClose={() => setSharing(false)}
        />
      )}
      {confirming && (
        <div className="inline-notice" role="alert">
          <p>将这条记录移入回收站？之后可以恢复。</p>
          <div className="flex gap-2 mt-2">
            <Button disabled={busy} onClick={() => void action('delete')}>
              确认移入回收站
            </Button>
            <Button variant="ghost" onClick={() => setConfirming(false)}>
              取消
            </Button>
          </div>
        </div>
      )}
      {history && (
        <details className="revision-list" open>
          <summary onClick={() => setHistory(null)}>版本历史（{history.length}）· 收起</summary>
          {history.map((r) => (
            <div key={r.version}>
              <p className="text-sm text-muted">
                版本 {r.version} · {formatDate(r.createdAt)} ·{' '}
                {r.state === 'draft' ? '覆盖前的草稿' : r.isPublic ? '当时公开' : '当时私密'}
                {r.score !== null && r.score !== undefined && ` · ${r.score} / 10`}
              </p>
              {r.spoiler ? (
                <details className="spoiler-block">
                  <summary>历史内容含剧透 · 展开</summary>
                  <NoteBody body={r.body} />
                </details>
              ) : (
                <NoteBody body={r.body} />
              )}
            </div>
          ))}
        </details>
      )}
      {account.mode === 'invite' && note.scope === 'overall' && !!note.published?.body.trim() && (
        <BangumiReviewSync key={`${note.id}:${note.version}`} noteId={note.id} />
      )}
      {error && (
        <p className="error text-sm" role="alert">
          {error}
        </p>
      )}
    </article>
  );
}
