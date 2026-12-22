import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Lock, X } from 'lucide-react';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
} from './ui/dialog';
import { api, useRemote } from '../lib/api';
import { usePersonalScope } from './Account';
import { recallImages } from '../Companion';
import type { Note, Scene } from '../types';

export interface SceneImage {
  sceneId: string;
  time: string;
  image: string;
}

/**
 * 本人笔记的名场面截图，按需读取：只有详情标记为陪看记录且有名场面时才请求。
 * 键里带笔记 ID 和版本，保存或改时间后重新读取；切换账号由 usePersonalScope 隔离。
 */
export function useSceneImages(note: Note, enabled: boolean) {
  const scope = usePersonalScope();
  const wanted = enabled && !!note.companion && note.draft.scenes.some((s) => s.sceneId);
  // 本页刚导入或看过的截图直接复用；arrangeShots 只挑仍在草稿里的名场面。
  const recent = wanted && scope.enabled ? recallImages(scope.accountId, note.id) : undefined;
  const result = useRemote<{ items: SceneImage[] }>(
    `note-images:${note.id}:${note.version}`,
    (signal, ctx) => api(`/api/me/notes/${note.id}/images`, { signal, accountId: ctx.accountId }),
    { ...scope, enabled: scope.enabled && wanted && !recent },
  );
  if (recent) {
    const items = recent.flatMap((c) => (c.sceneId ? [{ ...c, sceneId: c.sceneId }] : []));
    return { ...result, data: { items }, loading: false, error: '', wanted };
  }
  return { ...result, wanted };
}

/** 按草稿里名场面的顺序排好截图，显示时间用名场面上已编辑的时间。 */
export function arrangeShots(scenes: Scene[], items: SceneImage[]) {
  const shots: { sceneId: string; time: string; text: string; image: string }[] = [];
  for (const scene of scenes) {
    if (!scene.sceneId) continue;
    for (const item of items)
      if (item.sceneId === scene.sceneId)
        shots.push({
          sceneId: scene.sceneId,
          time: scene.time || item.time,
          text: scene.text,
          image: item.image,
        });
  }
  return shots;
}

export type Shot = ReturnType<typeof arrangeShots>[number];

/** 名场面下方的缩略图，点开进入放大预览。 */
export function SceneThumbs({
  shots,
  offset,
  onOpen,
}: {
  shots: Shot[];
  offset: number;
  onOpen: (index: number) => void;
}) {
  if (!shots.length) return null;
  return (
    <div className="scene-thumbs">
      {shots.map((shot, i) => (
        <button
          key={offset + i}
          type="button"
          className="scene-thumb"
          aria-label={`放大查看 ${shot.time || '名场面'} 的截图`}
          onClick={() => onOpen(offset + i)}
        >
          <img src={shot.image} alt="" loading="lazy" decoding="async" />
          <span className="scene-shot-badge">
            <Lock size={11} aria-hidden="true" />
            仅自己
          </span>
        </button>
      ))}
    </div>
  );
}

/** 放大预览：Esc、遮罩或关闭按钮退出，多张时可用左右键切换。 */
export function SceneLightbox({
  shots,
  index,
  onIndex,
  onClose,
}: {
  shots: Shot[];
  index: number;
  onIndex: (index: number) => void;
  onClose: () => void;
}) {
  const shot = shots[index];
  const many = shots.length > 1;
  // 缩略图不是 Radix 的 Trigger，关闭后手动把焦点还给打开它的按钮。
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  useEffect(() => {
    if (!many) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'ArrowLeft') onIndex((index - 1 + shots.length) % shots.length);
      if (event.key === 'ArrowRight') onIndex((index + 1) % shots.length);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [many, index, shots.length, onIndex]);
  if (!shot) return null;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPortal>
        <DialogOverlay className="dialog-overlay" />
        <DialogContent
          className="scene-lightbox"
          aria-describedby="scene-lightbox-text"
          onCloseAutoFocus={(event) => {
            if (opener?.isConnected) {
              event.preventDefault();
              opener.focus();
            }
          }}
        >
          <header className="scene-lightbox-head">
            <DialogTitle className="scene-lightbox-title">
              <span className="timestamp">{shot.time || '--:--'}</span>
              名场面截图
              {many && (
                <span className="scene-lightbox-count">
                  {index + 1} / {shots.length}
                </span>
              )}
            </DialogTitle>
            <DialogClose asChild>
              <button type="button" className="icon-button" aria-label="关闭预览">
                <X size={20} />
              </button>
            </DialogClose>
          </header>
          <div className="scene-lightbox-stage">
            <img src={shot.image} alt={`名场面 ${shot.time} 的私密截图`} />
            {many && (
              <>
                <button
                  type="button"
                  className="icon-button scene-lightbox-nav is-prev"
                  aria-label="上一张"
                  onClick={() => onIndex((index - 1 + shots.length) % shots.length)}
                >
                  <ChevronLeft size={20} />
                </button>
                <button
                  type="button"
                  className="icon-button scene-lightbox-nav is-next"
                  aria-label="下一张"
                  onClick={() => onIndex((index + 1) % shots.length)}
                >
                  <ChevronRight size={20} />
                </button>
              </>
            )}
          </div>
          <DialogDescription id="scene-lightbox-text" className="scene-lightbox-text">
            {shot.text.trim() || '这个名场面没有写描述。'}
          </DialogDescription>
        </DialogContent>
      </DialogPortal>
    </Dialog>
  );
}

/** 读取失败时的轻量提示，不影响时间和文字的显示。 */
export function SceneImagesError({ onRetry }: { onRetry: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <p className="scene-images-error" role="alert">
      名场面截图没有加载出来。
      <button
        type="button"
        className="link-button"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          onRetry();
        }}
      >
        重试
      </button>
    </p>
  );
}
