import { useState, type FormEvent } from 'react';
import { useAccount, usePersonalScope } from './components/Account';
import { Button } from './components/ui/button';
import { ErrorNotice } from './components/common';
import { AnnouncementBody } from './components/Inbox';
import { api, formatDate, useRemote } from './lib/api';
import { APP_VERSION } from './lib/version';
import {
  feedbackKindLabel,
  type AdminAnnouncement,
  type AdminFeedback,
  type AdminFeedbackPage,
} from './lib/messages';
import './dashboard.css';
import './inbox.css';

const CLIENTS = { web: '网页', companion: '浏览器插件', desktop: '桌面客户端' } as const;
type Status = 'open' | 'done' | 'all';

/** 管理后台 · 用户反馈与站内公告。 */
export function AdminMessages() {
  const account = useAccount();
  const allowed = account.mode === 'invite' && account.user?.role === 'admin';
  const [tab, setTab] = useState<'feedback' | 'announcements'>('feedback');
  if (!allowed) return <p>仅管理员可访问</p>;
  return (
    <section className="ops admin-messages">
      <header className="ops-bar">
        <h1 className="page-title">反馈与公告</h1>
        <a href="#/admin">← 返回管理后台</a>
      </header>
      <div className="segmented" role="group" aria-label="内容">
        <button type="button" aria-pressed={tab === 'feedback'} onClick={() => setTab('feedback')}>
          用户反馈
        </button>
        <button
          type="button"
          aria-pressed={tab === 'announcements'}
          onClick={() => setTab('announcements')}
        >
          站内公告
        </button>
      </div>
      {tab === 'feedback' ? <FeedbackInbox /> : <Announcements />}
    </section>
  );
}

function FeedbackInbox() {
  const account = useAccount();
  const scope = usePersonalScope();
  const [status, setStatus] = useState<Status>('open'),
    [page, setPage] = useState(1),
    [nonce, setNonce] = useState(0),
    [error, setError] = useState('');
  const list = useRemote<AdminFeedbackPage>(
    `admin-feedback:${status}:${page}:${nonce}`,
    (signal, ctx) =>
      api(`/api/me/admin/feedback?status=${status}&page=${page}`, {
        signal,
        accountId: ctx.accountId,
      }),
    scope,
  );
  async function update(item: AdminFeedback, body: { status?: 'open' | 'done'; reply?: string }) {
    setError('');
    try {
      await api(`/api/me/admin/feedback/${item.id}`, {
        method: 'PUT',
        accountId: account.accountId,
        body: { ...body, expectedReviewVersion: item.reviewVersion },
      });
      setNonce((n) => n + 1);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  const data = list.data;
  return (
    <article className="card">
      <div className="ops-bar">
        <h2>用户反馈{data ? ` · 待处理 ${data.open}` : ''}</h2>
        <div className="choice-row" role="group" aria-label="状态筛选">
          {(
            [
              ['open', '待处理'],
              ['done', '已处理'],
              ['all', '全部'],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={status === value}
              onClick={() => {
                setStatus(value);
                setPage(1);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      {error && <ErrorNotice message={error} />}
      {list.error ? (
        <ErrorNotice message={list.error} retry={list.reload} />
      ) : !data ? (
        <p role="status">正在读取…</p>
      ) : !data.items.length ? (
        <p>{status === 'open' ? '没有待处理的反馈' : '暂无反馈'}</p>
      ) : (
        data.items.map((item) => (
          <FeedbackItem key={item.id + item.status} item={item} onUpdate={(b) => update(item, b)} />
        ))
      )}
      {data && data.total > data.limit && (
        <div className="ops-bar">
          <Button variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            上一页
          </Button>
          第 {page} / {Math.ceil(data.total / data.limit)} 页
          <Button
            variant="outline"
            disabled={page * data.limit >= data.total}
            onClick={() => setPage(page + 1)}
          >
            下一页
          </Button>
        </div>
      )}
    </article>
  );
}

function FeedbackItem({
  item,
  onUpdate,
}: {
  item: AdminFeedback;
  onUpdate: (body: { status?: 'open' | 'done'; reply?: string }) => Promise<void>;
}) {
  const [reply, setReply] = useState(item.reply ?? ''),
    [busy, setBusy] = useState(false);
  const { accountId } = useAccount();
  const [hidden, setHidden] = useState(false);
  const [moderationError, setModerationError] = useState('');
  async function hide() {
    if (!item.target || busy) return;
    const { kind, id, actor } = item.target;
    if (
      !window.confirm(kind === '评论' ? '确认隐藏这条公开评论？' : '确认将这篇公开笔记转为私密？')
    )
      return;
    setBusy(true);
    setModerationError('');
    try {
      await api('/api/me/admin/dashboard', {
        method: 'POST',
        accountId,
        body: { kind, id, actor },
      });
      setHidden(true);
    } catch (e) {
      setModerationError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const run = async (body: { status?: 'open' | 'done'; reply?: string }) => {
    setBusy(true);
    await onUpdate(body);
    setBusy(false);
  };
  const changed = reply.trim() !== (item.reply ?? '');
  return (
    <div className="ops-post admin-feedback">
      <div className="feedback-meta">
        <span className={`feedback-status is-${item.status}`}>
          {item.status === 'done' ? '已处理' : '待处理'}
        </span>
        <b>{feedbackKindLabel(item.kind)}</b>
        <span>
          {item.user.displayName}
          {item.user.username && ` @${item.user.username}`}
        </span>
        <span>{formatDate(item.createdAt)}</span>
        <span>{CLIENTS[item.client]}</span>
        {item.appVersion && <span>{item.appVersion}</span>}
      </div>
      <p>{item.body}</p>
      {item.kind === 'report' &&
        (item.target && !hidden ? (
          <div>
            <b>被举报的公开{item.target.kind}</b>
            {item.target.title && <p>{item.target.title}</p>}
            <p>{item.target.body}</p>
            {item.target.scenes?.map((scene, i) => (
              <p key={i}>
                {scene.time} {scene.text}
              </p>
            ))}
            <Button variant="outline" disabled={busy} onClick={() => void hide()}>
              {item.target.kind === '评论' ? '隐藏这条评论' : '将这篇笔记转为私密'}
            </Button>
            {moderationError && <p role="alert">{moderationError}</p>}
          </div>
        ) : (
          <p role="status">
            {hidden ? '已隐藏，可以回复举报人。' : '原内容已不可见或版本已变更。'}
          </p>
        ))}
      {(item.page || item.userAgent) && (
        <small>
          {item.page && (
            <>
              页面 <code>{item.page}</code>
            </>
          )}
          {item.userAgent && <> · {item.userAgent}</>}
        </small>
      )}
      <label className="admin-feedback-reply">
        <span>回复（用户在「我的反馈」里可见）</span>
        <textarea
          rows={2}
          maxLength={1000}
          value={reply}
          onChange={(e) => setReply(e.target.value)}
        />
      </label>
      <div className="ops-bar admin-feedback-actions">
        {item.status === 'open' ? (
          <Button disabled={busy} onClick={() => void run({ status: 'done', reply })}>
            {reply.trim() ? '回复并标为已处理' : '标为已处理'}
          </Button>
        ) : (
          <Button variant="outline" disabled={busy} onClick={() => void run({ status: 'open' })}>
            重新打开
          </Button>
        )}
        {changed && (
          <Button variant="outline" disabled={busy} onClick={() => void run({ reply })}>
            只保存回复
          </Button>
        )}
        {item.handledAt && <small>处理于 {formatDate(item.handledAt)}</small>}
      </div>
    </div>
  );
}

type Draft = {
  id?: string;
  kind: 'release' | 'notice';
  version: string;
  title: string;
  body: string;
  popup: boolean;
  published: boolean;
};
const emptyDraft = (): Draft => ({
  kind: 'release',
  version: APP_VERSION.replace(/^v/, ''),
  title: '',
  body: '',
  popup: true,
  published: false,
});

function Announcements() {
  const account = useAccount();
  const scope = usePersonalScope();
  const [nonce, setNonce] = useState(0),
    [draft, setDraft] = useState<Draft | null>(null),
    [preview, setPreview] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  const list = useRemote<{ items: AdminAnnouncement[] }>(
    `admin-announcements:${nonce}`,
    (signal, ctx) => api('/api/me/admin/announcements', { signal, accountId: ctx.accountId }),
    scope,
  );
  async function run(work: () => Promise<unknown>, done: string) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await work();
      setNotice(done);
      setNonce((n) => n + 1);
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }
  function save(e: FormEvent<HTMLFormElement>, publish: boolean) {
    e.preventDefault();
    if (!draft) return;
    if (
      publish &&
      !draft.published &&
      !window.confirm('发布后，所有已有账号下次打开网站都会看到这条公告。确认发布？')
    )
      return;
    const body = {
      kind: draft.kind,
      version: draft.version.trim() || null,
      title: draft.title,
      body: draft.body,
      popup: draft.popup,
      publish,
    };
    void run(
      () =>
        draft.id
          ? api(`/api/me/admin/announcements/${draft.id}`, {
              method: 'PUT',
              accountId: account.accountId,
              body,
            })
          : api('/api/me/admin/announcements', {
              method: 'POST',
              accountId: account.accountId,
              body,
            }),
      publish ? '已发布' : draft.published ? '已撤回为草稿' : '草稿已保存',
    ).then((ok) => ok && setDraft(null));
  }
  function remove(a: AdminAnnouncement) {
    if (!window.confirm(`删除「${a.title}」？已读记录会一起删除，无法恢复。`)) return;
    void run(
      () =>
        api(`/api/me/admin/announcements/${a.id}`, {
          method: 'DELETE',
          accountId: account.accountId,
          body: {},
        }),
      '已删除',
    );
  }
  return (
    <>
      {error && <ErrorNotice message={error} />}
      <p role="status" className="side-sub">
        {notice}
      </p>
      {draft ? (
        <form className="card admin-announcement-form" onSubmit={(e) => save(e, true)}>
          <h2>{draft.id ? '编辑公告' : '新建公告'}</h2>
          <div className="admin-announcement-row">
            <label>
              类型
              <select
                value={draft.kind}
                onChange={(e) => setDraft({ ...draft, kind: e.target.value as Draft['kind'] })}
              >
                <option value="release">版本更新</option>
                <option value="notice">站内公告</option>
              </select>
            </label>
            <label>
              版本号（可空）
              <input
                value={draft.version}
                placeholder="0.3.7"
                onChange={(e) => setDraft({ ...draft, version: e.target.value })}
              />
            </label>
            <label className="admin-check">
              <input
                type="checkbox"
                checked={draft.popup}
                onChange={(e) => setDraft({ ...draft, popup: e.target.checked })}
              />
              登录后弹窗
            </label>
          </div>
          <label>
            标题
            <input
              required
              maxLength={80}
              value={draft.title}
              onChange={(e) => setDraft({ ...draft, title: e.target.value })}
            />
          </label>
          <label>
            正文（Markdown，建议用「- 」列表写每条更新）
            <textarea
              required
              rows={8}
              maxLength={6000}
              value={draft.body}
              onChange={(e) => setDraft({ ...draft, body: e.target.value })}
            />
          </label>
          <details
            open={preview}
            onToggle={(e) => setPreview((e.target as HTMLDetailsElement).open)}
          >
            <summary>预览</summary>
            <AnnouncementBody body={draft.body || '（空）'} />
          </details>
          <div className="ops-bar">
            <Button type="submit" disabled={busy}>
              {draft.published ? '保存并保持发布' : '发布'}
            </Button>
            {draft.published ? (
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={(e) => save(e as unknown as FormEvent<HTMLFormElement>, false)}
              >
                撤回为草稿
              </Button>
            ) : (
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={(e) => save(e as unknown as FormEvent<HTMLFormElement>, false)}
              >
                保存草稿
              </Button>
            )}
            <Button type="button" variant="ghost" onClick={() => setDraft(null)}>
              取消
            </Button>
          </div>
          <small>
            每个账号只会自动弹出一次；用户点「我已知晓」前，公告留在铃铛里显示未读。发布时间之后注册的账号不会收到。
          </small>
        </form>
      ) : (
        <div className="ops-bar">
          <Button onClick={() => setDraft(emptyDraft())}>新建公告</Button>
          <small>版本公告也可写进 server/release-notes.json，随版本发布时自动发布一次。</small>
        </div>
      )}
      <article className="card">
        <h2>全部公告</h2>
        {list.error ? (
          <ErrorNotice message={list.error} retry={list.reload} />
        ) : !list.data ? (
          <p role="status">正在读取…</p>
        ) : !list.data.items.length ? (
          <p>还没有公告</p>
        ) : (
          list.data.items.map((a) => (
            <div key={a.id} className="ops-post">
              <div className="ops-bar">
                <div className="feedback-meta">
                  <span className={`feedback-status is-${a.publishedAt ? 'done' : 'open'}`}>
                    {a.publishedAt ? '已发布' : '草稿'}
                  </span>
                  <b>{a.title}</b>
                  {a.version && <span>v{a.version}</span>}
                  {!a.popup && <span>不弹窗</span>}
                  <span>
                    {a.publishedAt
                      ? formatDate(a.publishedAt)
                      : `更新于 ${formatDate(a.updatedAt)}`}
                  </span>
                  {a.publishedAt && (
                    <span>
                      已知晓 {a.reads} / 已弹出 {a.shown} / 可见账号 {a.audience}
                    </span>
                  )}
                </div>
                <div className="ops-bar">
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      setDraft({
                        id: a.id,
                        kind: a.kind,
                        version: a.version ?? '',
                        title: a.title,
                        body: a.body,
                        popup: a.popup,
                        published: !!a.publishedAt,
                      })
                    }
                  >
                    编辑
                  </Button>
                  <Button variant="ghost" disabled={busy} onClick={() => remove(a)}>
                    删除
                  </Button>
                </div>
              </div>
              <details>
                <summary>查看正文</summary>
                <AnnouncementBody body={a.body} />
              </details>
            </div>
          ))
        )}
      </article>
    </>
  );
}
