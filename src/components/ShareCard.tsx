import { useEffect, useRef, useState } from 'react';
import { Download, Share2, X } from 'lucide-react';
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
import { ErrorNotice } from './common';
import { useAccount } from './Account';
import {
  cardBlob,
  fetchShareCard,
  loadPoster,
  renderShareCard,
  shareFileName,
  type ShareCardData,
  type ShareRequest,
} from '../lib/shareCard';

export type ShareTarget =
  | { kind: 'curve'; subjectId: string }
  | { kind: 'episode'; noteId: string }
  | { kind: 'year'; year: number };

const TITLES = { curve: '分享观感曲线', episode: '分享这一话', year: '分享年度观感' };

/**
 * 分享卡片：先在浏览器里画出竖图预览，用户确认后再保存或交给系统分享。
 * 不建立公开链接，也不改变笔记的可见性。单集手记默认只放观感，正文由用户勾选后才加入；
 * 可能含剧透的正文还要再确认一次。
 */
export function ShareCardDialog({ target, onClose }: { target: ShareTarget; onClose: () => void }) {
  const account = useAccount();
  const accountRef = useRef(account.accountId);
  const urlRef = useRef('');
  const canvasHost = useRef<HTMLDivElement>(null);
  const [includeText, setIncludeText] = useState(false),
    [spoilerOk, setSpoilerOk] = useState(false),
    [data, setData] = useState<ShareCardData | null>(null),
    [blob, setBlob] = useState<Blob | null>(null),
    [url, setUrl] = useState(''),
    [canvas, setCanvas] = useState<HTMLCanvasElement | null>(null),
    [error, setError] = useState(''),
    [loading, setLoading] = useState(true),
    [nonce, setNonce] = useState(0),
    [hint, setHint] = useState('');

  // 切换账号时关闭，避免把上一个账号的预览留在屏幕上。
  useEffect(() => {
    if (account.accountId !== accountRef.current) onClose();
  }, [account.accountId, onClose]);

  const episode = data?.kind === 'episode' ? data : null;
  const needsSpoilerOk = !!episode && (episode.spoiler || episode.spoilerUnknown);
  const request: ShareRequest =
    target.kind === 'episode'
      ? {
          ...target,
          ...(includeText ? { includeText: true } : {}),
          ...(includeText && spoilerOk ? { includePotentialSpoilers: true } : {}),
        }
      : target;
  const requestKey = JSON.stringify(request);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setBlob(null);
    setError('');
    setHint('');
    (async () => {
      const card = await fetchShareCard(
        account.accountId,
        JSON.parse(requestKey),
        controller.signal,
      );
      const image =
        card.kind === 'year' ? null : await loadPoster(card.subject.posterPath, controller.signal);
      const canvas = await renderShareCard(card, image);
      if (controller.signal.aborted) return;
      // 先把画布当预览放上去，再在后台编码 PNG；编码好后换成 <img>，手机可以长按保存。
      setData(card);
      setCanvas(canvas);
      setLoading(false);
      const png = await cardBlob(canvas);
      if (controller.signal.aborted) return;
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = URL.createObjectURL(png);
      setBlob(png);
      setUrl(urlRef.current);
      setCanvas(null);
    })()
      .catch((e) => {
        if (!controller.signal.aborted) setError((e as Error).message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [requestKey, account.accountId, nonce]);
  useEffect(
    () => () => {
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    },
    [],
  );

  useEffect(() => {
    const host = canvasHost.current;
    if (!host || !canvas) return;
    host.replaceChildren(canvas);
    return () => host.replaceChildren();
  }, [canvas]);

  const file = blob && data ? new File([blob], shareFileName(data), { type: 'image/png' }) : null;
  // 用空图片探测系统能否分享文件，按钮不会在图片编码前后忽隐忽现。
  const [canShareFile] = useState(() => {
    try {
      return (
        typeof navigator.canShare === 'function' &&
        navigator.canShare({ files: [new File([''], 'card.png', { type: 'image/png' })] })
      );
    } catch {
      return false;
    }
  });

  function save() {
    if (!blob || !url || !data) return;
    const a = document.createElement('a');
    a.href = url;
    a.download = shareFileName(data);
    document.body.append(a);
    a.click();
    a.remove();
    setHint('图片已开始下载。手机上也可以长按预览图保存到相册。');
  }
  async function share() {
    if (!file) return;
    try {
      await navigator.share({ files: [file], title: data?.siteName });
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setHint('系统分享没有成功，可以改用「保存图片」。');
    }
  }

  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogPortal>
        <DialogOverlay className="dialog-overlay" />
        <DialogContent className="share-dialog">
          <header className="share-dialog-head">
            <div>
              <DialogTitle className="drawer-title">{TITLES[target.kind]}</DialogTitle>
              <DialogDescription className="drawer-sub">
                图片在本机生成，不会公开笔记，也不会产生分享链接。
              </DialogDescription>
            </div>
            <DialogClose asChild>
              <button type="button" className="icon-button" aria-label="关闭分享">
                <X size={20} />
              </button>
            </DialogClose>
          </header>
          <div className="share-dialog-body">
            <div className={`share-preview${loading ? ' is-loading' : ''}`}>
              {canvas ? (
                <div
                  ref={canvasHost}
                  className="share-canvas"
                  role="img"
                  aria-label={`${TITLES[target.kind]}预览图`}
                />
              ) : url ? (
                <img src={url} alt={`${TITLES[target.kind]}预览图`} width={1080} height={1440} />
              ) : (
                !error && <span className="share-preview-wait">正在画卡片……</span>
              )}
            </div>
            <div className="share-side">
              {episode?.hasText && (
                <fieldset className="share-options" disabled={loading}>
                  <legend>卡片内容</legend>
                  <label className="check-line">
                    <input
                      type="checkbox"
                      checked={includeText}
                      onChange={(e) => {
                        setIncludeText(e.target.checked);
                        if (!e.target.checked) setSpoilerOk(false);
                      }}
                    />
                    附上这条手记的正文
                  </label>
                  {includeText && needsSpoilerOk && (
                    <div className="share-spoiler drop-in" role="group" aria-label="剧透确认">
                      <p>
                        {episode.spoiler
                          ? '这条手记标记了含剧透。'
                          : '这条手记还没有标注是否含剧透。'}
                        确认后正文才会出现在图片里。
                      </p>
                      <label className="check-line">
                        <input
                          type="checkbox"
                          checked={spoilerOk}
                          onChange={(e) => setSpoilerOk(e.target.checked)}
                        />
                        我知道可能剧透，仍然附上
                      </label>
                    </div>
                  )}
                </fieldset>
              )}
              {episode && !episode.hasText && (
                <p className="side-sub">这条手记没有正文，卡片只放观感。</p>
              )}
              {error && <ErrorNotice message={error} retry={() => setNonce((n) => n + 1)} />}
              <div className="share-actions">
                {canShareFile && (
                  <Button disabled={loading || !blob} onClick={() => void share()}>
                    <Share2 size={16} />
                    分享 / 存到相册
                  </Button>
                )}
                <Button
                  variant={canShareFile ? 'outline' : 'default'}
                  disabled={loading || !blob}
                  onClick={save}
                >
                  <Download size={16} />
                  {!loading && !blob && !error ? '正在准备图片……' : '保存图片'}
                </Button>
              </div>
              {hint && (
                <p className="side-sub" role="status">
                  {hint}
                </p>
              )}
            </div>
          </div>
        </DialogContent>
      </DialogPortal>
    </Dialog>
  );
}
