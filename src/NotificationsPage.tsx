import { useState } from 'react';
import { Heart, MessageCircle } from 'lucide-react';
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

/** 点赞与回复通知。社区关闭时提示功能未开启；未登录时引导登录。 */
export default function NotificationsPage({ onRead }: { onRead: () => void }) {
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

  if (account.mode === 'local')
    return <Empty title="本机模式没有社区通知" description="通知只在邀请制站点开启社区后提供。" />;
  if (!account.user)
    return (
      <Empty title="登录后查看通知">
        <a href="#/login">去登录</a>
      </Empty>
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
    <section className="notifications-page">
      <div className="section-top pass">
        <h1 className="page-title">通知</h1>
        {data && unread > 0 && (
          <Button variant="outline" disabled={busy} onClick={() => void readAll()}>
            全部标为已读
          </Button>
        )}
      </div>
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
    </section>
  );
}
