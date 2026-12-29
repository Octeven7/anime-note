import { Avatar } from './Avatar';
import { Component, useEffect, useState, type ReactNode } from 'react';
import {
  BookOpen,
  CalendarDays,
  Sun,
  Moon,
  Search,
  Settings,
  MonitorPlay,
  CircleHelp,
} from 'lucide-react';
import Catalog from './Catalog';
import Detail from './Detail';
import NotesPage from './NotesPage';
import Schedule from './Schedule';
import DataSettings, { settingsTab } from './DataSettings';
import { Dashboard } from './Dashboard';
import { AdminInvites } from './AdminInvites';
import { AdminMessages } from './AdminMessages';
import { AdminSeries } from './AdminSeries';
import { AdminHandbooks } from './AdminHandbooks';
import { AdminSearchTerms } from './AdminSearchTerms';
import { AnnouncementDialog, BellMenu, FeedbackDialog } from './components/Inbox';
import { markAnnouncements, type Announcement, type AnnouncementList } from './lib/messages';
import Recorder from './Recorder';
import { api, getSession, useRemote } from './lib/api';
import { downloadPersonalBackup } from './lib/restoreFile';
import DesktopConnect from './DesktopConnect';
import Companion, { CompanionImport, CompanionReturn, companionReturnPath } from './Companion';
import { readLegacyBrowser } from './lib/legacy';
import { ErrorNotice } from './components/common';
import { Bubbles, LiveLogo } from './components/Brand';
import { useAccount, usePersonalScope } from './components/Account';
import LoginPage from './LoginPage';
import Privacy from './Privacy';
import EmailConfirm from './EmailConfirm';
import { readPendingLink, useEmailStatus } from './lib/account-email';
import { Welcome, welcomeSeen } from './components/Welcome';
import NotificationsPage from './NotificationsPage';
import ProfilePage from './ProfilePage';
import { isCommunityDisabled, type NotificationPage } from './lib/community';
import { isNoiseTag } from './components/tags';
import { APP_VERSION } from './lib/version';
import { restoreScroll, routeChanged, startScrollMemory } from './lib/scroll-memory';
import { lastPress, trackPress } from './motion/core';
import { changePage, finishTrip } from './motion/page';
import { startDialogMotion } from './motion/dialogs';
import { startSliders } from './motion/slider';
import { switchTheme } from './motion/extras';
import { logoMood } from './motion/moods';
import WatchlistsPage from './watchlists/WatchlistsPage';
import { WatchlistDialogs } from './watchlists/dialogs';
import { Notices } from './watchlists/parts';
import type { Subject, Episode, Feeling, Note, Progress, Page } from './types';

const NAV = [
  { url: '/catalog', label: '找番', icon: Search },
  { url: '/library', label: '追番', icon: BookOpen },
  { url: '/schedule', label: '放送表', icon: CalendarDays },
  { url: '/settings', label: '设置', icon: Settings },
];
interface Editor {
  subject: Subject;
  episode?: Episode;
  note?: Note;
  /** 在曲线下面选好、带进笔记页的观感 */
  feeling?: Feeling;
  key: string;
}
/** 页面崩溃时的备份下载。账号状态可能已随页面丢失，所以点击时重新读取会话。 */
function RescueBackup() {
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState('');
  async function save() {
    setBusy(true);
    setMessage('');
    try {
      const session = await getSession();
      if (session.mode === 'invite' && !session.user)
        throw new Error('登录已失效，请重新加载页面并登录后再下载。');
      const accountId = session.mode === 'invite' ? session.user?.id : null;
      setMessage(await downloadPersonalBackup(accountId ?? null));
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button className="button button-outline" disabled={busy} onClick={() => void save()}>
        {busy ? '正在生成备份…' : '下载个人备份'}
      </button>
      {message && <p role="status">{message}</p>}
    </>
  );
}
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: string }> {
  state = { error: '' };
  static getDerivedStateFromError(error: Error) {
    return { error: error.message };
  }
  render() {
    return this.state.error ? (
      <div className="page-shell">
        <div className="empty">
          <h1>页面遇到了问题</h1>
          <p>{this.state.error}</p>
          <button className="button button-primary" onClick={() => location.reload()}>
            重新加载
          </button>
          <RescueBackup />
        </div>
      </div>
    ) : (
      this.props.children
    );
  }
}
function route() {
  return (location.hash.slice(1) || '/catalog').split('?');
}
export default function App() {
  const [[path, query = ''], setRoute] = useState(route),
    [revision, setRevision] = useState(0),
    [editor, setEditor] = useState<Editor | null>(null),
    [error, setError] = useState('');
  const [dark, setDark] = useState(() => {
    try {
      return localStorage.getItem('paper-screen:theme') === 'dark';
    } catch {
      return false;
    }
  });
  const reload = () => setRevision((n) => n + 1);
  const navigate = (url: string) => {
    location.hash = url;
  };
  useEffect(() => {
    const stopMemory = startScrollMemory();
    let from = route()[0];
    const changed = () => {
      // 后退或前进回到之前的条目时恢复滚动位置，新跳转回到顶部。
      const target = routeChanged();
      const next = route();
      logoMood('calm');
      changePage(
        from,
        next[0],
        () => {
          setRoute(next);
          setError('');
        },
        () => window.scrollTo(0, target),
      );
      from = next[0];
      requestAnimationFrame(() => restoreScroll(target));
    };
    window.addEventListener('hashchange', changed);
    return () => {
      stopMemory();
      finishTrip();
      window.removeEventListener('hashchange', changed);
    };
  }, []);
  useEffect(() => {
    const stops = [trackPress(), startDialogMotion(), startSliders()];
    return () => stops.forEach((off) => off());
  }, []);
  /** 主题要在同一拍里改好，昼夜转场才能拍到新的颜色。 */
  const changeTheme = (value: boolean) => {
    if (value === dark) return;
    switchTheme(lastPress()?.el ?? document.activeElement, () => {
      document.documentElement.dataset.theme = value ? 'dark' : 'light';
      setDark(value);
    });
  };
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    try {
      localStorage.setItem('paper-screen:theme', dark ? 'dark' : 'light');
    } catch {}
  }, [dark]);
  function openEditor(subject: Subject, episode?: Episode, note?: Note, feeling?: Feeling) {
    setEditor({
      subject,
      episode,
      note,
      feeling,
      key: `${note?.id || episode?.id || subject.id}:${crypto.randomUUID()}`,
    });
  }
  async function editNote(note: Note) {
    try {
      const subject = await api<Subject>(`/api/catalog/${note.subjectId}`);
      const episode = note.episodeId
        ? subject.episodes?.find((e) => e.id === note.episodeId)
        : undefined;
      if (note.episodeId && !episode)
        throw new Error('章节资料暂不可用，请打开作品刷新资料后重试。');
      openEditor(subject, episode, note);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  const subjectId = path.startsWith('/subject/') ? path.slice(9) : null;
  const subjectQuery = new URLSearchParams(query);
  const watchBatch = subjectQuery.get('watchBatch');
  const linkedNote = subjectQuery.get('note');
  let profileId: string | null = null;
  if (path.startsWith('/user/')) {
    try {
      profileId = decodeURIComponent(path.slice(6));
    } catch {
      // A malformed bookmark falls through to the regular missing-page message.
    }
  }
  const isActive = (url: string) =>
    path === url ||
    (url === '/settings' && path.startsWith('/settings/')) ||
    (url === '/library' && (path.startsWith('/library/') || path === '/notes')) ||
    (url === '/catalog' && !!subjectId);
  // 气泡里的标签取自自己追番作品的标签；读取失败或数量不够时使用默认标签。
  const account = useAccount();
  const sessionReady = account.status === 'ready';
  const personalScope = usePersonalScope();
  const collectionTags = useRemote<Page<Subject>>(
    'bubble-tags',
    (signal, ctx) =>
      api('/api/me/collections?page=1&limit=24', { signal, accountId: ctx.accountId }),
    personalScope,
  );
  const bubbleTags = (() => {
    const counts = new Map<string, number>();
    for (const item of collectionTags.data?.items || [])
      for (const tag of item.tags || [])
        if (!isNoiseTag(tag)) counts.set(tag, (counts.get(tag) || 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1]).map(([tag]) => tag);
  })();
  const bubbleCount = path === '/catalog' ? 8 : subjectId ? 4 : 6;
  // 社区通知角标：邀请制登录后读取未读数，切换页面时刷新；社区关闭时不显示铃铛。
  const [noticeNonce, setNoticeNonce] = useState(0);
  const notices = useRemote<NotificationPage | null>(
    `notices:${path}:${noticeNonce}`,
    (signal, ctx) =>
      api<NotificationPage>('/api/me/notifications?page=1', {
        signal,
        accountId: ctx.accountId,
      }).catch((e) => {
        if (isCommunityDisabled(e)) return null;
        throw e;
      }),
    { ...personalScope, enabled: personalScope.enabled && account.mode === 'invite' },
  );
  const unread = notices.data?.unreadCount ?? 0;
  const emailStatus = useEmailStatus();
  // 首登引导：账号就绪且本机未记过完成或跳过时主动打开一次；帮助按钮和页脚可随时重开。
  const [welcome, setWelcome] = useState(false);
  const welcomeAccount = account.canPersonal ? account.accountId : undefined;
  useEffect(() => {
    if (path === '/desktop' || path === '/privacy' || (subjectId && (linkedNote || watchBatch))) {
      setWelcome(false);
      return;
    }
    if (welcomeAccount === undefined || path === '/login' || path === '/auth/email') return;
    if (!welcomeSeen(welcomeAccount)) setWelcome(true);
  }, [welcomeAccount, path, subjectId, linkedNote, watchBatch]);
  // 站内公告：版本更新后首次登录弹出一次；「我已知晓」才算已读，否则留在铃铛里。
  const [announcementNonce, setAnnouncementNonce] = useState(0);
  const announcements = useRemote<AnnouncementList>(
    `announcements:${announcementNonce}`,
    (signal, ctx) => api('/api/me/announcements', { signal, accountId: ctx.accountId }),
    { ...personalScope, enabled: personalScope.enabled && account.canPersonal },
  );
  const [reading, setReading] = useState<{ items: Announcement[]; popup: boolean } | null>(null);
  const [feedback, setFeedback] = useState(false);
  const [popupHandled, setPopupHandled] = useState(() => new Set<string>());
  const pendingPopup = (announcements.data?.items ?? []).filter(
    (a) => a.popup && !a.read && !a.shownAt && !popupHandled.has(a.id),
  );
  const popupBlocked =
    path === '/privacy' ||
    path === '/desktop' ||
    !!(subjectId && (linkedNote || watchBatch)) ||
    welcome ||
    !!editor ||
    feedback ||
    !!reading ||
    path === '/login' ||
    path === '/auth/email';
  useEffect(() => {
    if (popupBlocked || !pendingPopup.length) return;
    const ids = pendingPopup.map((a) => a.id);
    setPopupHandled((set) => new Set([...set, ...ids]));
    setReading({ items: pendingPopup, popup: true });
    // 记录「已弹出」，之后不再自动弹出；失败时下次加载仍会再弹。
    void markAnnouncements(account.accountId, 'shown', ids).catch(() => {});
  }, [popupBlocked, pendingPopup.map((a) => a.id).join(',')]);
  async function acknowledge(ids: string[] | 'all') {
    setReading(null);
    try {
      await markAnnouncements(account.accountId, 'read', ids);
    } catch {
      // 标记失败时消息仍留在铃铛里，下次可以再点。
    }
    setAnnouncementNonce((n) => n + 1);
  }
  const announcementUnread = announcements.data?.unreadCount ?? 0;
  const openFeedback = () => {
    setReading(null);
    if (account.mode === 'invite' && !account.user) navigate('/login');
    else setFeedback(true);
  };
  let legacyNotice = false;
  try {
    legacyNotice =
      sessionReady &&
      account.mode === 'local' &&
      readLegacyBrowser().hasData &&
      !localStorage.getItem('paper-screen:legacy-migrated-at');
  } catch {}
  return (
    <ErrorBoundary>
      <a
        className="skip-link"
        href="#main"
        onClick={(e) => {
          e.preventDefault();
          document.getElementById('main')?.focus();
        }}
      >
        跳到主要内容
      </a>
      <header className="site-header">
        <div className="header-inner">
          <button
            className="wordmark"
            onClick={() => navigate('/catalog')}
            aria-label="团子手记首页"
          >
            <LiveLogo />
            <span>团子手记</span>
          </button>
          <nav className="main-nav" aria-label="主导航">
            {NAV.slice(0, -1).map((n) => (
              <button
                key={n.url}
                aria-current={isActive(n.url) ? 'page' : undefined}
                onClick={() => navigate(n.url)}
              >
                <n.icon size={17} aria-hidden="true" />
                <span>{n.label}</span>
              </button>
            ))}
            <button
              type="button"
              className="companion-download"
              aria-current={path.startsWith('/companion') ? 'page' : undefined}
              aria-label="团子陪看"
              onClick={() => navigate('/companion')}
            >
              <MonitorPlay size={17} aria-hidden="true" />
              <span>团子陪看</span>
            </button>
            {NAV.slice(-1).map((n) => (
              <button
                key={n.url}
                aria-current={isActive(n.url) ? 'page' : undefined}
                onClick={() => navigate(n.url)}
              >
                <n.icon size={17} aria-hidden="true" />
                <span>{n.label}</span>
              </button>
            ))}
          </nav>
          <div className="header-tools">
            <button
              type="button"
              className="icon-button header-help"
              aria-label="使用引导"
              onClick={() => setWelcome(true)}
            >
              <CircleHelp size={20} />
            </button>
            <button
              className="icon-button"
              aria-label={dark ? '切换亮色模式' : '切换暗色模式'}
              onClick={() => changeTheme(!dark)}
            >
              {dark ? <Sun size={20} /> : <Moon size={20} />}
            </button>
            {account.canPersonal && (
              <BellMenu
                announcements={announcements.data?.items ?? []}
                announcementUnread={announcementUnread}
                community={!!notices.data}
                communityUnread={unread}
                active={path === '/notifications'}
                onOpenAnnouncement={(a) => setReading({ items: [a], popup: false })}
                onReadAll={() => void acknowledge('all')}
                onFeedback={openFeedback}
                navigate={navigate}
              />
            )}
            {!sessionReady ? null : account.mode === 'local' ? (
              <span className="avatar">
                <Avatar id="local-user" name="我" />
              </span>
            ) : account.user ? (
              <a
                className="avatar"
                href="#/settings/account"
                aria-label={`${account.user.displayName} · 账号与隐私`}
              >
                <Avatar id={account.user.id} name={account.user.displayName} />
              </a>
            ) : (
              <button
                type="button"
                className="button button-outline small"
                onClick={() => navigate('/login')}
              >
                登录
              </button>
            )}
          </div>
        </div>
      </header>
      <Bubbles tags={bubbleTags} count={bubbleCount} />
      <main id="main" tabIndex={-1} className="page-shell">
        {error && <ErrorNotice message={error} />}
        {legacyNotice && (
          <p className="inline-notice">
            检测到旧版浏览器记录。
            <a href="#/settings/data" className="underline">
              前往设置页预检迁移
            </a>
            ，原始数据会保留。
          </p>
        )}
        {subjectId && watchBatch && /^[a-f0-9-]{36}$/i.test(watchBatch) && (
          <CompanionImport
            key={watchBatch + account.generation}
            subjectId={subjectId}
            id={watchBatch}
            onEdit={(n) => void editNote(n)}
          />
        )}
        {subjectId && linkedNote && /^note_[a-f0-9-]+$/.test(linkedNote) && (
          <CompanionReturn
            key={linkedNote + account.generation}
            subjectId={subjectId}
            id={linkedNote}
            onEdit={(n) => void editNote(n)}
          />
        )}
        {!sessionReady &&
        [
          '/login',
          '/settings',
          '/settings/account',
          '/settings/preferences',
          '/settings/bangumi',
          '/settings/data',
          '/notifications',
          '/admin',
          '/admin/invites',
          '/admin/messages',
          '/admin/series',
          '/admin/handbooks',
          '/admin/search-terms',
        ].includes(path) ? (
          account.status === 'error' ? (
            <ErrorNotice message={account.error} retry={account.refresh} />
          ) : (
            <p role="status">正在确认登录状态…</p>
          )
        ) : subjectId ? (
          <Detail
            key={subjectId}
            id={subjectId}
            revision={revision}
            onChanged={reload}
            onRecord={openEditor}
            onEdit={(n) => void editNote(n)}
          />
        ) : /^\/companion\/note_[a-f0-9-]+$/.test(path) ? (
          <CompanionReturn
            key={path + account.generation}
            id={path.slice(11)}
            onEdit={(n) => void editNote(n)}
          />
        ) : path === '/desktop' ? (
          <DesktopConnect key={query + account.generation} query={query} />
        ) : path === '/companion' ? (
          <Companion
            key={query + account.generation}
            id={query.startsWith('client=') ? '' : query}
            onEdit={(n) => void editNote(n)}
          />
        ) : path === '/catalog' ? (
          <Catalog key={query} query={query} navigate={navigate} />
        ) : path === '/library/watchlists' || path.startsWith('/library/watchlists/') ? (
          <WatchlistsPage
            key={path}
            id={path.slice('/library/watchlists/'.length)}
            fallback={
              <NotesPage
                mode="library"
                revision={revision}
                onChanged={reload}
                onEdit={(n) => void editNote(n)}
              />
            }
          />
        ) : path === '/library' || path.startsWith('/library/') || path === '/notes' ? (
          <NotesPage
            key={path}
            query={query}
            mode={path.endsWith('/reviews') ? 'reviews' : path === '/library' ? 'library' : 'notes'}
            revision={revision}
            onChanged={reload}
            onEdit={(n) => void editNote(n)}
          />
        ) : path === '/schedule' ? (
          <Schedule revision={revision} onChanged={reload} />
        ) : path === '/privacy' ? (
          <Privacy />
        ) : path === '/login' ? (
          <LoginPage
            key={query}
            query={query}
            email={emailStatus}
            onDone={() =>
              navigate(
                // 绑定邮箱的链接要求先登录，登录后回到确认页继续。
                new URLSearchParams(query).get('next') === 'email' && readPendingLink('bind')
                  ? '/auth/email?intent=bind'
                  : new URLSearchParams(query).get('next') === 'bangumi'
                    ? '/settings/bangumi'
                    : (companionReturnPath(query) ?? '/library'),
              )
            }
          />
        ) : path === '/auth/email' ? (
          <EmailConfirm key={query} query={query} navigate={navigate} status={emailStatus} />
        ) : path === '/notifications' ? (
          <NotificationsPage
            key={query}
            query={query}
            community={!!notices.data}
            communityUnread={unread}
            announcements={announcements}
            onRead={() => setNoticeNonce((n) => n + 1)}
            onAcknowledge={(ids) => void acknowledge(ids)}
          />
        ) : profileId ? (
          <ProfilePage key={profileId} userId={profileId} />
        ) : path === '/admin' ? (
          <Dashboard key={account.generation} />
        ) : path === '/admin/invites' ? (
          <AdminInvites key={account.generation} />
        ) : path === '/admin/handbooks' ? (
          <AdminHandbooks key={account.generation} />
        ) : path === '/admin/series' ? (
          <AdminSeries key={account.generation} />
        ) : path === '/admin/search-terms' ? (
          <AdminSearchTerms key={account.generation} />
        ) : path === '/admin/messages' ? (
          <AdminMessages key={account.generation} />
        ) : path === '/settings' || path.startsWith('/settings/') ? (
          <DataSettings
            key={account.generation}
            tab={settingsTab(path, query)}
            revision={revision}
            onChanged={reload}
            navigate={navigate}
            dark={dark}
            setDark={changeTheme}
            openWelcome={() => setWelcome(true)}
          />
        ) : (
          <ErrorNotice message="页面不存在，请从上方导航重新进入。" />
        )}
        <footer className="site-footer">
          <span>
            <button type="button" className="link-button" onClick={() => setWelcome(true)}>
              使用引导
            </button>
            {' · '}
            <a href="#/privacy">隐私说明</a>
            {account.canPersonal && (
              <>
                {' '}
                ·{' '}
                <button type="button" className="link-button" onClick={openFeedback}>
                  反馈
                </button>
              </>
            )}{' '}
            · 团子手记 / 把看过的故事，留在纸上。
            {APP_VERSION && <span className="site-version">{APP_VERSION}</span>}
          </span>
          <span>
            {sessionReady && !emailStatus.loading && !emailStatus.error && (
              <>
                {account.mode === 'local'
                  ? '个人本机版'
                  : emailStatus.publicRegistrationEnabled
                    ? '公开测试'
                    : '邀请制内测'}{' '}
                ·{' '}
              </>
            )}
            资料来自{' '}
            <a href="https://bgm.tv" target="_blank" rel="noreferrer">
              Bangumi
            </a>
            {sessionReady &&
              (account.mode === 'local' ? ' · 记录保存在本机数据库' : ' · 记录跟随账号保存')}
          </span>
        </footer>
      </main>
      <nav className="tab-bar" aria-label="主导航（手机）">
        {NAV.map((n) => (
          <button
            key={n.url}
            aria-current={isActive(n.url) ? 'page' : undefined}
            onClick={() => navigate(n.url)}
          >
            <n.icon size={22} aria-hidden="true" />
            {n.label}
          </button>
        ))}
      </nav>
      {welcome && (
        <Welcome
          key={welcomeAccount ?? 'guest'}
          accountId={welcomeAccount}
          name={account.mode === 'invite' ? account.user?.displayName : undefined}
          onClose={() => setWelcome(false)}
        />
      )}
      {reading && (
        <AnnouncementDialog
          items={reading.items}
          onAcknowledge={(ids) => void acknowledge(ids)}
          onDismiss={() => {
            setReading(null);
            setAnnouncementNonce((n) => n + 1);
          }}
          onFeedback={openFeedback}
        />
      )}
      {feedback && <FeedbackDialog onClose={() => setFeedback(false)} />}
      <WatchlistDialogs />
      <Notices />
      {editor && (
        <EditorSurface
          key={editor.key}
          editor={editor}
          revision={revision}
          onClose={() => setEditor(null)}
          onSaved={reload}
          onEdit={(n) => void editNote(n)}
        />
      )}
    </ErrorBoundary>
  );
}
function EditorSurface({
  editor,
  revision,
  onClose,
  onSaved,
  onEdit,
}: {
  editor: Editor;
  revision: number;
  onClose: () => void;
  onSaved: () => void;
  onEdit: (n: Note) => void;
}) {
  const account = useAccount();
  const state = useRemote<Progress>(
    `${editor.subject.id}:${revision}`,
    (signal, ctx) =>
      api(`/api/me/subjects/${editor.subject.id}/progress`, { signal, accountId: ctx.accountId }),
    usePersonalScope(),
  );
  const watched = !!state.data?.episodes.find((e) => e.episode_id === editor.episode?.id)?.watched;
  return (
    <Recorder
      subjectId={editor.subject.id}
      subjectTitle={editor.subject.name_cn || editor.subject.name}
      episode={editor.episode}
      note={editor.note}
      feeling={editor.feeling}
      watched={watched}
      onWatched={
        editor.episode
          ? async () => {
              if (state.error) throw new Error(state.error);
              const saved = await api<Progress>(
                `/api/me/subjects/${editor.subject.id}/episodes/${editor.episode!.id}`,
                {
                  method: 'PUT',
                  body: { watched: !watched },
                  accountId: account.accountId,
                },
              );
              onSaved();
              return saved.bangumiSync?.message;
            }
          : undefined
      }
      onClose={onClose}
      onSaved={onSaved}
      onEditHistory={onEdit}
    />
  );
}
