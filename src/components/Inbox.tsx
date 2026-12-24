import { useEffect, useId, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeSanitize from 'rehype-sanitize';
import { Bell, ChevronRight, MessageCircle, MessageSquareText, Sparkles, X } from 'lucide-react';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
} from './ui/dialog';
import { Button } from './ui/button';
import { DangoLogo } from './Brand';
import { api, ApiError, formatDate, useRemote } from '../lib/api';
import { APP_VERSION } from '../lib/version';
import {
  FEEDBACK_KINDS,
  announcementDate,
  currentPage,
  feedbackPayload,
  feedbackKindLabel,
  type Announcement,
  type Feedback,
  type FeedbackKind,
  type ReportTarget,
} from '../lib/messages';
import { useAccount, usePersonalScope } from './Account';
import '../inbox.css';

export function AnnouncementBody({ body }: { body: string }) {
  return (
    <div className="announcement-body">
      <Markdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeSanitize]} skipHtml>
        {body}
      </Markdown>
    </div>
  );
}

const versionLabel = (a: Pick<Announcement, 'version' | 'kind'>) =>
  a.version ? `v${a.version}` : a.kind === 'release' ? '版本更新' : '站内公告';

/**
 * 更新说明弹窗。打开即记为「已弹出」（每个账号只弹一次）；只有「我已知晓」才记为已读，
 * 右上角关闭、Esc 或点遮罩只是收起，消息继续留在铃铛里。
 */
export function AnnouncementDialog({
  items,
  onAcknowledge,
  onDismiss,
  onFeedback,
}: {
  items: Announcement[];
  onAcknowledge: (ids: string[]) => void;
  onDismiss: () => void;
  onFeedback: () => void;
}) {
  const unread = items.filter((a) => !a.read);
  const first = items[0];
  const single = items.length === 1;
  return (
    <Dialog open onOpenChange={(open) => !open && onDismiss()}>
      <DialogPortal>
        <DialogOverlay className="dialog-overlay" />
        <DialogContent className="welcome-dialog announcement-dialog" aria-describedby={undefined}>
          <header className="welcome-head">
            <DangoLogo size={44} />
            <div className="welcome-head-text">
              <span className="welcome-kicker">
                {single
                  ? `${versionLabel(first)} · ${announcementDate(first.publishedAt)}`
                  : `有 ${items.length} 条更新说明`}
              </span>
              <DialogTitle className="welcome-title font-display">
                {single ? first.title : '团子手记更新了'}
              </DialogTitle>
            </div>
            <DialogClose asChild>
              <button type="button" className="icon-button" aria-label="稍后再看">
                <X size={20} />
              </button>
            </DialogClose>
          </header>
          <div className="welcome-body announcement-scroll">
            {single ? (
              <AnnouncementBody body={first.body} />
            ) : (
              items.map((a) => (
                <section key={a.id} className="announcement-section">
                  <h3>
                    <span className="announcement-version">{versionLabel(a)}</span>
                    {a.title}
                  </h3>
                  <AnnouncementBody body={a.body} />
                </section>
              ))
            )}
          </div>
          <footer className="welcome-foot">
            <button type="button" className="link-button" onClick={onFeedback}>
              有问题？反馈给我们
            </button>
            <span className="filter-spacer" />
            {unread.length > 0 ? (
              <Button
                type="button"
                className="button-blue"
                onClick={() => onAcknowledge(unread.map((a) => a.id))}
              >
                我已知晓
              </Button>
            ) : (
              <Button type="button" variant="outline" onClick={onDismiss}>
                关闭
              </Button>
            )}
          </footer>
        </DialogContent>
      </DialogPortal>
    </Dialog>
  );
}

/** 右上角铃铛与下拉面板：更新公告、互动消息入口和反馈入口。 */
export function BellMenu({
  announcements,
  announcementUnread,
  community,
  communityUnread,
  active,
  onOpenAnnouncement,
  onReadAll,
  onFeedback,
  navigate,
}: {
  announcements: Announcement[];
  announcementUnread: number;
  community: boolean;
  communityUnread: number;
  active: boolean;
  onOpenAnnouncement: (a: Announcement) => void;
  onReadAll: () => void;
  onFeedback: () => void;
  navigate: (url: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const total = announcementUnread + communityUnread;
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        button.current?.focus();
      }
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', key);
    };
  }, [open]);
  const go = (fn: () => void) => () => {
    setOpen(false);
    fn();
  };
  const shown = announcements.slice(0, 5);
  return (
    <div className="bell-menu" ref={root}>
      <button
        ref={button}
        type="button"
        className="icon-button bell-button"
        aria-label={total ? `通知，${total} 条未读` : '通知'}
        aria-expanded={open}
        aria-controls={panelId}
        aria-current={active ? 'page' : undefined}
        onClick={() => setOpen((v) => !v)}
      >
        <Bell size={20} />
        {total > 0 && (
          <span className="bell-badge" aria-hidden="true">
            {total > 99 ? '99+' : total}
          </span>
        )}
      </button>
      {open && (
        <div className="bell-panel drop-in" id={panelId} role="region" aria-label="通知">
          <div className="bell-panel-head">
            <strong>通知</strong>
            {announcementUnread > 0 && (
              <button type="button" className="link-button" onClick={onReadAll}>
                公告全部已读
              </button>
            )}
          </div>
          <div className="bell-panel-label">
            <Sparkles size={14} aria-hidden="true" />
            更新公告
          </div>
          {shown.length ? (
            <ul className="bell-list">
              {shown.map((a) => (
                <li key={a.id} className={a.read ? '' : 'is-unread'}>
                  <button type="button" onClick={go(() => onOpenAnnouncement(a))}>
                    <span className="bell-item-text">
                      <span className="bell-item-title">
                        {a.title}
                        {!a.read && <span className="sr-only">（未读）</span>}
                      </span>
                      <span className="side-sub">
                        {versionLabel(a)} · {announcementDate(a.publishedAt)}
                      </span>
                    </span>
                    {!a.read && <span className="unread-dot" aria-hidden="true" />}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="bell-empty">还没有更新公告</p>
          )}
          {community && (
            <button
              type="button"
              className="bell-row"
              onClick={go(() => navigate('/notifications?tab=community'))}
            >
              <MessageCircle size={16} aria-hidden="true" />
              <span>互动消息</span>
              {communityUnread > 0 && <span className="bell-count">{communityUnread}</span>}
              <ChevronRight size={16} aria-hidden="true" />
            </button>
          )}
          <div className="bell-panel-foot">
            <Button type="button" variant="outline" className="small" onClick={go(onFeedback)}>
              <MessageSquareText size={16} aria-hidden="true" />
              反馈问题
            </Button>
            <button
              type="button"
              className="link-button"
              onClick={go(() => navigate('/notifications'))}
            >
              查看全部
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** 低成本反馈：选类型、写几句，默认附带页面和版本，直接进管理员后台。 */
export function FeedbackDialog({
  onClose,
  target,
}: {
  onClose: () => void;
  target?: ReportTarget;
}) {
  const account = useAccount();
  const [kind, setKind] = useState<FeedbackKind>('bug'),
    [body, setBody] = useState(''),
    [context, setContext] = useState(true),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [sent, setSent] = useState(false),
    [history, setHistory] = useState(false);
  const page = useRef(currentPage()).current;
  const reportAttempt = useRef<{ intent: string; key: string } | null>(null);
  const mine = useRemote<{ items: Feedback[] }>(
    `my-feedback:${sent}`,
    (signal, ctx) => api('/api/me/feedback', { signal, accountId: ctx.accountId }),
    { ...usePersonalScope(), enabled: history },
  );
  const textId = useId();
  async function submit() {
    if (busy || sent) return;
    if (!body.trim()) {
      setError('写一两句就好');
      return;
    }
    setBusy(true);
    setError('');
    try {
      let idempotencyKey: string | undefined;
      if (target) {
        const intent = JSON.stringify([account.accountId, target, body.trim()]);
        if (reportAttempt.current?.intent !== intent) {
          const key = Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
            n.toString(16).padStart(2, '0'),
          ).join('');
          reportAttempt.current = { intent, key };
        }
        idempotencyKey = reportAttempt.current.key;
      }
      await api('/api/me/feedback', {
        method: 'POST',
        accountId: account.accountId,
        body: target
          ? { kind: 'report', body, target, idempotencyKey }
          : feedbackPayload(kind, body, context, page, APP_VERSION),
      });
      reportAttempt.current = null;
      setSent(true);
      setBody('');
    } catch (e) {
      const uncertain =
        !(e instanceof ApiError) || !e.status || e.status >= 500 || e.code === 'BAD_RESPONSE';
      setError(
        target && uncertain
          ? '未能确认举报是否送达。可以在这里原样重试，或查看「我的反馈」。'
          : (e as Error).message,
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPortal>
        <DialogOverlay className="dialog-overlay" />
        <DialogContent className="welcome-dialog feedback-dialog" aria-describedby="feedback-lead">
          <header className="welcome-head">
            <span className="feedback-icon" aria-hidden="true">
              <MessageSquareText size={22} />
            </span>
            <div className="welcome-head-text">
              <span className="welcome-kicker">
                {account.mode === 'local' ? '本机模式' : '直接送到管理员后台'}
              </span>
              <DialogTitle className="welcome-title font-display">
                {target ? (target.replyId ? '举报回复' : '举报感想') : '反馈问题'}
              </DialogTitle>
            </div>
            <DialogClose asChild>
              <button type="button" className="icon-button" aria-label="关闭">
                <X size={20} />
              </button>
            </DialogClose>
          </header>
          <div className="welcome-body">
            {account.mode === 'local' ? (
              <DialogDescription id="feedback-lead" className="welcome-lead">
                本机模式无法向管理员发送反馈。请前往
                <a href="https://dangonote.com/" target="_blank" rel="noopener noreferrer">
                  团子手记正式站
                </a>
                ，登录后点击页脚的「反馈」。
              </DialogDescription>
            ) : !account.canPersonal ? (
              <DialogDescription id="feedback-lead" className="welcome-lead">
                登录后才能反馈，方便我们回复你。{' '}
                <a href="#/login" onClick={onClose}>
                  去登录
                </a>
              </DialogDescription>
            ) : sent ? (
              <div className="feedback-sent" role="status">
                <DangoLogo size={56} />
                <DialogDescription id="feedback-lead" className="welcome-lead">
                  收到了，谢谢！处理后会在「我的反馈」里看到状态和回复。
                </DialogDescription>
                <div className="welcome-actions-inline">
                  {!target && (
                    <Button type="button" variant="outline" onClick={() => setSent(false)}>
                      再写一条
                    </Button>
                  )}
                  <button type="button" className="link-button" onClick={() => setHistory(true)}>
                    查看我的反馈
                  </button>
                </div>
              </div>
            ) : (
              <>
                <DialogDescription
                  id="feedback-lead"
                  className={target ? 'welcome-lead' : 'sr-only'}
                >
                  {target
                    ? '请说明这条内容有什么问题。管理员会看到你的账号、理由和仍公开的对应内容。举报不会公开。'
                    : '选择类型，写下遇到的问题或想法后发送。'}
                </DialogDescription>
                {!target && (
                  <div className="choice-row feedback-kinds" role="group" aria-label="反馈类型">
                    {FEEDBACK_KINDS.map((k) => (
                      <button
                        key={k.value}
                        type="button"
                        aria-pressed={kind === k.value}
                        onClick={() => setKind(k.value)}
                      >
                        {k.label}
                      </button>
                    ))}
                  </div>
                )}
                <label htmlFor={textId} className="sr-only">
                  {target ? '举报理由' : '反馈内容'}
                </label>
                <textarea
                  id={textId}
                  className="feedback-text"
                  readOnly={!!target && busy}
                  rows={5}
                  maxLength={2000}
                  autoFocus
                  value={body}
                  aria-invalid={!!error || undefined}
                  placeholder={
                    target
                      ? '例如，泄露个人信息、骚扰或广告'
                      : kind === 'bug'
                        ? '在哪个页面、做了什么、看到了什么？'
                        : kind === 'idea'
                          ? '希望团子手记多做点什么？'
                          : '想说的都可以写在这里'
                  }
                  onChange={(e) => setBody(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void submit();
                  }}
                />
                {!target && (
                  <label className="feedback-context">
                    <input
                      type="checkbox"
                      checked={context}
                      onChange={(e) => setContext(e.target.checked)}
                    />
                    <span>
                      附带当前页面、版本和浏览器信息
                      <small>
                        {page}
                        {APP_VERSION && ` · ${APP_VERSION}`}
                      </small>
                    </span>
                  </label>
                )}
                {error && (
                  <p className="filter-error" role="alert">
                    {error}
                  </p>
                )}
              </>
            )}
            {account.mode !== 'local' && account.canPersonal && (
              <details
                className="feedback-history"
                open={history}
                onToggle={(e) => setHistory((e.target as HTMLDetailsElement).open)}
              >
                <summary>我的反馈</summary>
                {mine.loading ? (
                  <p className="side-sub">正在读取…</p>
                ) : mine.error ? (
                  <p className="side-sub">{mine.error}</p>
                ) : !mine.data?.items.length ? (
                  <p className="side-sub">还没有提交过反馈</p>
                ) : (
                  <ul>
                    {mine.data.items.map((f) => (
                      <li key={f.id}>
                        <div className="feedback-meta">
                          <span className={`feedback-status is-${f.status}`}>
                            {f.status === 'done' ? '已处理' : '待处理'}
                          </span>
                          {feedbackKindLabel(f.kind)} · {formatDate(f.createdAt)}
                        </div>
                        <p>{f.body}</p>
                        {f.reply && (
                          <p className="feedback-reply">
                            <strong>回复</strong>
                            {f.reply}
                          </p>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </details>
            )}
          </div>
          {account.canPersonal && !sent && (
            <footer className="welcome-foot">
              <span className="side-sub">{body.length} / 2000</span>
              <span className="filter-spacer" />
              <Button type="button" variant="outline" onClick={onClose}>
                取消
              </Button>
              <Button
                type="button"
                className="button-blue"
                disabled={busy}
                onClick={() => void submit()}
              >
                {busy ? '发送中…' : target ? '提交举报' : '发送'}
              </Button>
            </footer>
          )}
        </DialogContent>
      </DialogPortal>
    </Dialog>
  );
}
