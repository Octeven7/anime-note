import { useState } from 'react';
import { Heart, MessageCircle, MessageSquareText } from 'lucide-react';
import { api, useRemote, formatDate } from './lib/api';
import { Button } from './components/ui/button';
import { Empty, ErrorNotice, Skeleton } from './components/common';
import { useAccount, usePersonalScope } from './components/Account';
import {
  isCommunityDisabled,
  notificationText,
  profileUrl,
  type NotificationPage,
} from './lib/community';
import { announcementDate, type AnnouncementList } from './lib/messages';
import { AnnouncementBody } from './components/Inbox';
import './inbox.css';

type Remote<T> = { data: T | null; loading: boolean; error: string; reload: () => void };

/** 通知页：更新公告和互动消息两栏。社区关闭或本机模式时只有更新公告。 */
export default function NotificationsPage({
  query,
  community,
  communityUnread,
  announcements,
  onRead,
  onAcknowledge,
}: {
  query: string;
  community: boolean;
  communityUnread: number;
  announcements: Remote<AnnouncementList>;
  onRead: () => void;
  onAcknowledge: (ids: string[] | 'all') => void;
}) {
  const account = useAccount();
  const tab =
    community && new URLSearchParams(query).get('tab') === 'community' ? 'community' : 'updates';
  if (account.mode === 'invite' && !account.user)
    return (
      <Empty title="登录后查看通知">
        <a href="#/login">去登录</a>
      </Empty>
    );
  const data = announcements.data;
  return (
    <section className="notifications-page">
      <div className="section-top pass">
        <h1 className="page-title">通知</h1>
        {tab === 'updates' && !!data?.unreadCount && (
          <Button variant="outline" onClick={() => onAcknowledge('all')}>
            全部标为已读
          </Button>
        )}
      </div>
      {community && (
        <nav className="segmented notifications-tabs" aria-label="通知类型">
          <a href="#/notifications" aria-current={tab === 'updates' ? 'page' : undefined}>
            更新公告{data?.unreadCount ? ` · ${data.unreadCount}` : ''}
          </a>
          <a
            href="#/notifications?tab=community"
            aria-current={tab === 'community' ? 'page' : undefined}
          >
            互动消息{communityUnread ? ` · ${communityUnread}` : ''}
          </a>
        </nav>
      )}
      {tab === 'community' ? (
        <CommunityNotifications onRead={onRead} />
      ) : announcements.error ? (
        <ErrorNotice message={announcements.error} retry={announcements.reload} />
      ) : announcements.loading && !data ? (
        <Skeleton />
      ) : !data?.items.length ? (
        <Empty title="还没有更新公告" description="版本更新后，更新说明会显示在这里。" />
      ) : (
        <ul className="announcement-list">
          {data.items.map((a) => (
            <li key={a.id} className={`card announcement-card${a.read ? '' : ' is-unread'}`}>
              <header>
                <span className="announcement-version">
                  {a.version ? `v${a.version}` : a.kind === 'release' ? '版本更新' : '站内公告'}
                </span>
                <h2>{a.title}</h2>
                <span className="side-sub">{announcementDate(a.publishedAt)}</span>
                {!a.read && <span className="unread-dot" aria-label="未读" />}
              </header>
              <AnnouncementBody body={a.body} />
              {!a.read && (
                <footer>
                  <Button variant="outline" onClick={() => onAcknowledge([a.id])}>
                    我已知晓
                  </Button>
                </footer>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="side-sub notifications-feedback">
        <MessageSquareText size={14} aria-hidden="true" />{' '}
        遇到问题或有想法，点右上角铃铛里的「反馈问题」，或页面底部的「反馈」。
      </p>
    </section>
  );
}

/** 点赞与回复通知。社区关闭时提示功能未开启。 */
function CommunityNotifications({ onRead }: { onRead: () => void }) {
  const account = useAccount();
  const [page, setPage] = useState(1),
    [readIds, setReadIds] = useState<string[]>([]),
    [allRead, setAllRead] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const remote = useRemote<NotificationPage | null>(
    `notifications:${page}`,
    (signal, ctx) =>
      api<NotificationPage>(`/api/me/notifications?page=${page}`, {
        signal,
        accountId: ctx.accountId,
      }).catch((e) => {
        if (isCommunityDisabled(e)) return null;
        throw e;
      }),
    usePersonalScope(),
  );

  const isRead = (id: string, readAt: string | null) => allRead || !!readAt || readIds.includes(id);

  async function open(id: string, subjectId: string, read: boolean) {
    if (!read) {
      setReadIds((ids) => [...ids, id]);
      try {
        await api(`/api/me/notifications/${encodeURIComponent(id)}`, {
          method: 'PUT',
          body: {},
          accountId: account.accountId,
        });
        onRead();
      } catch {
        // 标记已读失败不影响跳转，下次打开时仍显示为未读。
      }
    }
    location.hash = `/subject/${subjectId}`;
  }
  async function readAll() {
    setBusy(true);
    setError('');
    try {
      await api('/api/me/notifications/read-all', {
        method: 'PUT',
        body: {},
        accountId: account.accountId,
      });
      setAllRead(true);
      onRead();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const data = remote.data;
  const unread = data
    ? Math.max(
        0,
        allRead
          ? 0
          : data.unreadCount - data.items.filter((n) => !n.readAt && readIds.includes(n.id)).length,
      )
    : 0;
  return (
    <>
      {data && unread > 0 && (
        <Button
          variant="outline"
          className="notifications-readall"
          disabled={busy}
          onClick={() => void readAll()}
        >
          互动消息全部已读
        </Button>
      )}
      {error && <ErrorNotice message={error} />}
      {remote.error ? (
        <ErrorNotice message={remote.error} retry={remote.reload} />
      ) : remote.loading && !data ? (
        <Skeleton />
      ) : data === null ? (
        <Empty
          title="社区功能暂未开启"
          description="开启后，别人赞了或回复了你的感想会显示在这里。"
        />
      ) : !data?.items.length ? (
        <Empty title="还没有通知" description="公开发布感想后，别人点赞或回复会显示在这里。" />
      ) : (
        <>
          <ul className="notification-list card">
            {data.items.map((n) => {
              const read = isRead(n.id, n.readAt);
              return (
                <li key={n.id} className={read ? '' : 'is-unread'}>
                  <span className={`notification-icon kind-${n.kind}`} aria-hidden="true">
                    {n.kind === 'like' ? <Heart size={16} /> : <MessageCircle size={16} />}
                  </span>
                  <span className="notification-text">
                    <button
                      type="button"
                      className="notification-open"
                      onClick={() => void open(n.id, n.subjectId, read)}
                    >
                      {notificationText(n)}
                      {!read && <span className="sr-only">（未读）</span>}
                    </button>
                    <span className="side-sub">
                      {formatDate(n.createdAt)} ·{' '}
                      <a href={profileUrl(n.actorId)}>查看 {n.actor} 的主页</a>
                    </span>
                  </span>
                  {!read && <span className="unread-dot" aria-hidden="true" />}
                </li>
              );
            })}
          </ul>
          {data.total > data.limit && (
            <div className="pagination">
              <Button variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                上一页
              </Button>
              <span>
                第 {page} / {Math.ceil(data.total / data.limit)} 页
              </span>
              <Button
                variant="outline"
                disabled={page * data.limit >= data.total}
                onClick={() => setPage(page + 1)}
              >
                下一页
              </Button>
            </div>
          )}
        </>
      )}
    </>
  );
}
