import {Avatar} from '../Avatar';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Trash2 } from 'lucide-react';
import { api, formatDate, isApiCode } from '../lib/api';
import { Button } from './ui/button';
import { useAccount } from './Account';
import { profileUrl } from '../lib/community';

export interface Reply {
  id: string;
  body: string;
  authorId: string;
  author: string;
  createdAt: string;
}
interface ReplyPage {
  page: number;
  hidden: boolean;
  items: Reply[];
}

export const REPLY_PAGE_SIZE = 20;
export const REPLY_MAX_LENGTH = 2000;

/** 回复列表地址。只有读者主动展开剧透后才带 includeSpoilers。 */
export function repliesUrl(noteId: string, page: number, includeSpoilers: boolean) {
  const params = new URLSearchParams({ page: String(page) });
  if (includeSpoilers) params.set('includeSpoilers', 'true');
  return `/api/impressions/${encodeURIComponent(noteId)}/replies?${params}`;
}

/** 回复字数按 Unicode 字符计（与后端一致），返回去掉首尾空白后的长度。 */
export function replyLength(text: string) {
  return [...text.trim()].length;
}

/** 回复者本人或这条感想的作者可以删除回复。 */
export function canDeleteReply(
  reply: Pick<Reply, 'authorId'>,
  viewerId: string | null,
  noteAuthorId?: string,
) {
  return !!viewerId && (reply.authorId === viewerId || noteAuthorId === viewerId);
}

/** 这些错误表示感想已撤回、无权访问或社区已关闭：收起回复并清掉旧内容。 */
export function isUnavailable(error: unknown) {
  return ['NOT_FOUND', 'FEATURE_DISABLED', 'FORBIDDEN'].some((code) => isApiCode(error, code));
}

/**
 * 感想下的平铺回复。展开后才请求；访客可读公开回复，发言入口引导登录。
 * 账号切换时应用整体按账号重新挂载，这里另外丢弃旧账号的迟到响应。
 */
export function ImpressionReplies({
  noteId,
  noteAuthorId,
  onReport,
  includeSpoilers,
  onChanged,
  onUnavailable,
}: {
  noteId: string;
  noteAuthorId?: string;
  onReport?: (replyId:string)=>void;
  /** 读者已主动展开这条剧透感想。 */
  includeSpoilers: boolean;
  /** 发表或删除成功后刷新卡片上的回复数。 */
  onChanged: () => void;
  /** 感想不可见或社区关闭：父组件收起回复区。 */
  onUnavailable: (message: string) => void;
}) {
  const account = useAccount();
  const viewerId = account.user?.id ?? null;
  const [items, setItems] = useState<Reply[]>([]),
    [hidden, setHidden] = useState(false),
    [hasMore, setHasMore] = useState(false),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(''),
    [draft, setDraft] = useState(''),
    [busy, setBusy] = useState(false),
    [deleting, setDeleting] = useState<string | null>(null);
  const loaded = useRef(0);
  const ticket = useRef(0);
  const accountRef = useRef(account.accountId);
  accountRef.current = account.accountId;
  // 父组件每次渲染都会传入新函数；用 ref 读取最新回调，避免它们触发重新请求。
  const callbacks = useRef({ onChanged, onUnavailable });
  callbacks.current = { onChanged, onUnavailable };
  const unavailable = (message: string) => callbacks.current.onUnavailable(message);

  /** 从第 1 页起重新读取，直到读满 pages 页或遇到不满一页。 */
  const reload = useCallback(
    async (pages = 1) => {
      const mine = ++ticket.current;
      const owner = account.accountId;
      setLoading(true);
      setError('');
      try {
        const all: Reply[] = [];
        let isHidden = false;
        let page = 1;
        let full = false;
        for (; page <= pages; page++) {
          const result = await api<ReplyPage>(repliesUrl(noteId, page, includeSpoilers), {
            accountId: owner,
          });
          if (result.hidden) {
            isHidden = true;
            break;
          }
          all.push(...result.items);
          full = result.items.length >= REPLY_PAGE_SIZE;
          if (!full) break;
        }
        if (mine !== ticket.current || owner !== accountRef.current) return;
        loaded.current = Math.min(page, pages);
        setItems(isHidden ? [] : all);
        setHidden(isHidden);
        setHasMore(!isHidden && full);
      } catch (e) {
        if (mine !== ticket.current || owner !== accountRef.current) return;
        if (isUnavailable(e)) {
          setItems([]);
          setDraft('');
          callbacks.current.onUnavailable((e as Error).message);
          return;
        }
        setError((e as Error).message);
      } finally {
        if (mine === ticket.current) setLoading(false);
      }
    },
    [noteId, includeSpoilers, account.accountId],
  );

  useEffect(() => {
    void reload(1);
    return () => {
      ticket.current++;
    };
  }, [reload]);

  async function more() {
    const next = loaded.current + 1;
    const mine = ++ticket.current;
    const owner = account.accountId;
    setLoading(true);
    try {
      const result = await api<ReplyPage>(repliesUrl(noteId, next, includeSpoilers), {
        accountId: owner,
      });
      if (mine !== ticket.current || owner !== accountRef.current) return;
      loaded.current = next;
      setItems((list) => [
        ...list,
        ...result.items.filter((r) => !list.some((x) => x.id === r.id)),
      ]);
      setHasMore(result.items.length >= REPLY_PAGE_SIZE);
    } catch (e) {
      if (mine !== ticket.current) return;
      if (isUnavailable(e)) unavailable((e as Error).message);
      else setError((e as Error).message);
    } finally {
      if (mine === ticket.current) setLoading(false);
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    const length = replyLength(draft);
    if (!length || length > REPLY_MAX_LENGTH || busy) return;
    setBusy(true);
    setError('');
    try {
      const owner = account.accountId;
      const created = await api<Omit<Reply, 'author'>>(
        `/api/me/impressions/${encodeURIComponent(noteId)}/replies`,
        { method: 'POST', body: { body: draft.trim() }, accountId: owner },
      );
      if (owner !== accountRef.current) return;
      setDraft('');
      // 直接用接口返回的新回复更新列表，不再从第一页逐页重读。
      // 还有未加载的更早回复时也先追加到末尾，之后「加载更多」会按 id 去重。
      setItems((list) =>
        list.some((r) => r.id === created.id)
          ? list
          : [...list, { ...created, author: account.user?.displayName ?? '我' }],
      );
      callbacks.current.onChanged();
    } catch (err) {
      if (isUnavailable(err)) {
        setDraft('');
        unavailable((err as Error).message);
      } else setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function remove(reply: Reply) {
    setDeleting(reply.id);
    setError('');
    try {
      await api(
        `/api/me/impressions/${encodeURIComponent(noteId)}/replies/${encodeURIComponent(reply.id)}`,
        { method: 'DELETE', body: {}, accountId: account.accountId },
      );
      await reload(Math.max(1, loaded.current));
      callbacks.current.onChanged();
    } catch (err) {
      if (isUnavailable(err)) unavailable((err as Error).message);
      else setError((err as Error).message);
    } finally {
      setDeleting(null);
    }
  }

  const length = replyLength(draft);
  const tooLong = length > REPLY_MAX_LENGTH;
  return (
    <div className="reply-thread drop-in" id={`replies-${noteId}`}>
      {hidden ? (
        <p className="reply-hint">回复可能涉及剧透，先展开上面的感想再查看。</p>
      ) : (
        <>
          {items.length > 0 && (
            <ol className="reply-list" aria-label="回复">
              {items.map((reply) => (
                <li key={reply.id} className="reply">
                  <span className="avatar tiny" aria-hidden="true">
                    <Avatar id={reply.authorId} name={reply.author} />
                  </span>
                  <div className="reply-main">
                    <p className="reply-meta">
                      <a className="impression-author" href={profileUrl(reply.authorId)}>
                        {reply.author}
                      </a>
                      {reply.authorId === noteAuthorId && <span className="reply-op">作者</span>}
                      <time dateTime={reply.createdAt}>{formatDate(reply.createdAt)}</time>
                      {viewerId&&onReport&&viewerId!==reply.authorId&&
                        <button type="button" className="link-button" aria-label="举报回复" onClick={()=>onReport(reply.id)}>举报</button>}
                    </p>
                    <p className="reply-body">{reply.body}</p>
                  </div>
                  {canDeleteReply(reply, viewerId, noteAuthorId) && (
                    <button
                      type="button"
                      className="reply-delete"
                      aria-label={`删除 ${reply.author} 的回复`}
                      disabled={deleting === reply.id}
                      onClick={() => void remove(reply)}
                    >
                      <Trash2 size={15} aria-hidden="true" />
                    </button>
                  )}
                </li>
              ))}
            </ol>
          )}
          {!loading && !items.length && !error && <p className="reply-hint">还没有回复。</p>}
          {hasMore && (
            <Button
              variant="ghost"
              className="small"
              disabled={loading}
              onClick={() => void more()}
            >
              加载更多回复
            </Button>
          )}
          {loading && !items.length && <p className="reply-hint">正在读取回复……</p>}
        </>
      )}
      {error && (
        <p className="filter-error" role="alert">
          {error}
        </p>
      )}
      {!hidden &&
        (account.user ? (
          <form className="reply-form" onSubmit={(e) => void submit(e)}>
            <label className="sr-only" htmlFor={`reply-input-${noteId}`}>
              回复这条感想
            </label>
            <textarea
              id={`reply-input-${noteId}`}
              value={draft}
              rows={2}
              placeholder="写下你的回复（纯文本）"
              disabled={busy}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') void submit(e);
              }}
            />
            <div className="reply-form-row">
              <span className={`reply-count${tooLong ? ' is-over' : ''}`} aria-live="polite">
                {length} / {REPLY_MAX_LENGTH}
              </span>
              <Button type="submit" className="small" disabled={busy || !length || tooLong}>
                {busy ? '发送中…' : '回复'}
              </Button>
            </div>
          </form>
        ) : (
          <p className="reply-hint">
            <a href="#/login">登录</a>后可以回复。
          </p>
        ))}
    </div>
  );
}
