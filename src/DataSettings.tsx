import { RestoreReview, type Plan } from './RestoreReview';
import {
  prepareRestoreFile,
  restoreFileLimit,
  RestoreTransfer,
  type RestoreFile,
} from './lib/restoreFile';
import { ExportButton, ExportResult, useBackupExport } from './backup/BackupExport';
import { ScopedRestorePanel, Steps } from './backup/ScopedRestorePanel';
import { useScopedRestore } from './backup/useScopedRestore';
import { autoBackupLists, isPart, originOf, readScoped, type AutoBackup } from './backup/model';
import { useWatchlists } from './watchlists/context';
import { Avatar, AvatarSettings } from './Avatar';
import { SettingsRow, SettingsSection, SwitchRow } from './components/SettingsSection';
import { RecordTiles, SettingsStatus } from './components/SettingsOverview';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Upload,
  Check,
  LogOut,
  KeyRound,
  UserX,
  ExternalLink,
  Share2,
  Mail,
  BarChart3,
  UserRound,
  SlidersHorizontal,
  Link2,
  Database,
  Sun,
  Moon,
  X,
} from 'lucide-react';
import {
  api,
  useRemote,
  download,
  formatDate,
  logout,
  changePassword,
  newPasswordProblem,
  rateLimitMessage,
  isApiCode,
  getAccountEmail,
  requestEmailBinding,
  EMAIL_SENT_HINT,
} from './lib/api';
import { legacyBackup, readLegacyBrowser, validateLegacyFile } from './lib/legacy';
import type { Page, Subject } from './types';
import {
  deleteAccount,
  isCommunityDisabled,
  profileUrl,
  setFollowing,
  visibilityOptions,
  type FollowedUser,
  type Preferences,
  type Visibility,
  type YearStats,
} from './lib/community';
import { liftOff } from './motion/core';
import { usePlaceholder, useReflow } from './motion/hooks';
import { logoMood } from './motion/moods';
import { Dropdown } from './components/Dropdown';
import { ShareCardFeature, shareCardsEnabled } from './components/ShareCardFeature';
import { Button } from './components/ui/button';
import { ErrorNotice, Empty } from './components/common';
import { DangoLogo } from './components/Brand';
import { YearFeelings } from './components/YearFeelings';
import { BangumiSettings } from './components/BangumiImport';
import { readAuthReturn } from './lib/bangumi';
import { useAccount, usePersonalScope } from './components/Account';
import { useStatsYear } from './lib/useNow';

interface Trash {
  id: string;
  subjectId: string;
  subjectTitle: string;
  episodeSort: number | null;
  preview: string;
  scope: string;
  episodeId: string | null;
  deletedAt: string;
  version: number;
}

export type SettingsTab = 'overview' | 'account' | 'preferences' | 'bangumi' | 'data';

const TABS: { key: SettingsTab; label: string; icon: typeof Database }[] = [
  { key: 'overview', label: '数据概览', icon: BarChart3 },
  { key: 'account', label: '账号与隐私', icon: UserRound },
  { key: 'preferences', label: '网页设置', icon: SlidersHorizontal },
  { key: 'bangumi', label: 'Bangumi', icon: Link2 },
  { key: 'data', label: '数据管理', icon: Database },
];

/** 由地址得到数据页的二级页。旧地址 ?section=bangumi-import 和授权回跳 ?bangumi= 进入 Bangumi。 */
export function settingsTab(path: string, query: string): SettingsTab {
  const sub = path.slice('/settings/'.length);
  if (TABS.some((t) => t.key === sub)) return sub as SettingsTab;
  const params = new URLSearchParams(query);
  if (params.get('section')?.startsWith('bangumi') || params.has('bangumi')) return 'bangumi';
  return 'overview';
}

export const settingsUrl = (tab: SettingsTab) =>
  tab === 'overview' ? '/settings' : `/settings/${tab}`;

/** 分两份的备份：只恢复了一份时明说还差哪份，不当成全部完成。 */
function Halves({
  halves: { personal, watchlists },
  onClose,
}: {
  halves: { personal: boolean; watchlists: boolean };
  onClose: () => void;
}) {
  const both = personal && watchlists;
  return (
    <div className={`backup-status${both ? ' is-ok' : ''}`} role="status">
      <span className="backup-icon" aria-hidden="true">
        {both ? <Check size={18} strokeWidth={3} /> : '1/2'}
      </span>
      <span>
        <strong>{both ? '两份备份都已恢复' : '这是两份备份中的一份，还没有全部恢复'}</strong>
        <span>
          个人记录：{personal ? '已恢复' : '还没恢复'}　片单：{watchlists ? '已恢复' : '还没恢复'}
        </span>
        {!both && <span>请接着上传另一份文件。</span>}
      </span>
      <button type="button" className="rs-close" aria-label="关闭提示" onClick={onClose}>
        <X size={16} aria-hidden="true" />
      </button>
    </div>
  );
}

export default function DataSettings({
  tab,
  revision,
  onChanged,
  navigate,
  dark,
  setDark,
  openWelcome,
}: {
  tab: SettingsTab;
  revision: number;
  onChanged: () => void;
  navigate: (url: string) => void;
  dark: boolean;
  setDark: (dark: boolean) => void;
  openWelcome: () => void;
}) {
  const account = useAccount();
  const scope = usePersonalScope();
  const local = account.mode === 'local';
  const [page, setPage] = useState(1),
    [pickedYear, setPickedYear] = useState<number | null>(null),
    [backup, setBackup] = useState<RestoreFile | null>(null),
    [plan, setPlan] = useState<Plan | null>(null),
    [message, setMessage] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [filename, setFilename] = useState(''),
    [sharingYear, setSharingYear] = useState<number | null>(null);
  const thisYear = useStatsYear();
  // 没翻过年份时跟着今年走，页面开着跨年也会换。
  const statsYear = pickedYear ?? thisYear;
  const transfer = useRef<RestoreTransfer | null>(null);
  // 分成两份的备份各自恢复，这里记住同一次导出的哪一份已经完成。
  const [halves, setHalves] = useState<{
    origin: string;
    personal: boolean;
    watchlists: boolean;
  } | null>(null);
  const finishHalf = (origin: string, half: 'personal' | 'watchlists', part: boolean) =>
    setHalves((old) =>
      old?.origin === origin || part
        ? {
            ...(old?.origin === origin ? old : { origin, personal: false, watchlists: false }),
            [half]: true,
          }
        : old,
    );
  const { phase: listPhase } = useWatchlists();
  const hasLists = listPhase === 'enabled' || listPhase === 'readOnly';
  const exporting = useBackupExport();
  const scoped = useScopedRestore((file, result) => {
    if (result.scope !== 'watchlists') {
      onChanged();
      trash.reload();
    } else if (!file.personal) finishHalf(originOf(file.archive), 'watchlists', isPart(file.name));
  });
  const scopedBusy =
    scoped.stage.at === 'saving' || (scoped.stage.at === 'unknown' && scoped.stage.working);
  const cancelRestore = () => {
    transfer.current?.cancel();
    transfer.current = null;
    setBackup(null);
    setPlan(null);
    setMessage('');
    setError('');
    scoped.open(null);
  };
  useEffect(() => () => transfer.current?.cancel(), [account.accountId]);
  // 切换二级页时清掉上一页的提示。
  useEffect(() => {
    setMessage('');
    setError('');
  }, [tab]);
  // 从新手引导进入时（#/settings?section=bangumi-import）滚到对应模块。
  const [section, setSection] = useState(() =>
    new URLSearchParams(location.hash.split('?')[1] || '').get('section'),
  );
  useEffect(() => {
    if (!section) return;
    const timer = setTimeout(() => {
      const target = document.getElementById(section);
      target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      // 导入区要等绑定状态回来，才知道该停在哪个操作上，由它自己处理焦点。
      if (section !== 'bangumi-import')
        target?.querySelector<HTMLElement>('input, button')?.focus({ preventScroll: true });
    }, 120);
    return () => clearTimeout(timer);
  }, []);
  // Bangumi 授权回跳的结果只提示一次：读出后马上从地址里去掉，刷新或后退都不会再出现。
  const [returned, setReturned] = useState(() => readAuthReturn(location.hash)),
    [arrivals, setArrivals] = useState(0);
  useEffect(() => {
    const consume = () => {
      const next = readAuthReturn(location.hash);
      if (!next) return null;
      history.replaceState(history.state, '', `#${settingsUrl('bangumi')}`);
      return next;
    };
    // 页面没有重新加载就收到回跳时，之前查到的绑定状态已经过时，整块重建后再查。
    const onHash = () => {
      const next = consume();
      if (!next) return;
      setReturned(next);
      setArrivals((n) => n + 1);
    };
    consume();
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  useEffect(() => {
    if (tab === 'bangumi') return;
    setReturned(null);
    setSection(null);
  }, [tab]);
  const health = useRemote<{
    catalogCount: number;
    searchableCount: number;
    schemaVersion: number;
  }>(String(revision), (signal) => api('/api/health', { signal }));
  const trash = useRemote<Page<Trash>>(
    `${revision}:${page}`,
    (signal, ctx) => api(`/api/me/trash?page=${page}`, { signal, accountId: ctx.accountId }),
    scope,
  );
  const trashBox = useRef<HTMLDivElement>(null);
  useReflow(
    trashBox,
    trash.data?.items.map((row) => row.id) ?? [],
    !usePlaceholder(String(page), trash),
  );
  const stats = useRemote<YearStats>(
    `${revision}:${statsYear}`,
    (signal, ctx) => api(`/api/me/stats?year=${statsYear}`, { signal, accountId: ctx.accountId }),
    scope,
  );
  // 自动备份状态只在本机模式提供；邀请制返回 FEATURE_DISABLED，不请求。
  const { data: automaticBackup, reload: reloadAutomaticBackup } = useRemote<
    AutoBackup & {
      enabled: boolean;
      file: string | null;
      lastSuccess: string | null;
      error: string | null;
    }
  >(
    String(revision),
    (signal, ctx) => api('/api/me/backup/status', { signal, accountId: ctx.accountId }),
    { ...scope, enabled: local && account.canPersonal },
  );
  useEffect(() => {
    if (!local) return;
    const timer = setInterval(reloadAutomaticBackup, 30000);
    return () => clearInterval(timer);
  }, [reloadAutomaticBackup, local]);
  let hasLegacy = false;
  try {
    hasLegacy = local && readLegacyBrowser().hasData;
  } catch {}
  const personal = { accountId: account.accountId };

  async function action(work: () => Promise<void>) {
    setBusy(true);
    setMessage('');
    setError('');
    try {
      await work();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function prepare(value: unknown, name: string, size: number) {
    const header = value as { format?: string; version?: number; data?: unknown } | null;
    const withLists = readScoped(value, name);
    if (withLists) {
      scoped.open(withLists);
      return;
    }
    let selected = value;
    if (header?.format === 'paper-screen-personal') {
      if (
        (header.version !== 1 && header.version !== 2) ||
        !header.data ||
        typeof header.data !== 'object' ||
        Array.isArray(header.data)
      )
        throw new Error('本站备份的版本或数据格式无效。');
    } else {
      if (!local || size > 16 * 1024 * 1024) throw new Error('请上传本站下载的 JSON 个人备份。');
      const old = validateLegacyFile(value);
      const result = await api<{ item: Subject }>('/api/integrations/bangumi/subjects/400602', {
        method: 'POST',
        body: {},
        ...personal,
      });
      selected = await legacyBackup(old, result.item, old.legacyDrafts);
    }
    setBackup(prepareRestoreFile(selected, size));
    setFilename(name);
    setPlan(null);
    setMessage('文件已读取。先预检，确认后再恢复；恢复内容默认为私密。');
  }
  const restore = async (dryRun: boolean, choices = '') => {
    if (!backup) return;
    if (dryRun) transfer.current = new RestoreTransfer(account.accountId);
    const current = transfer.current;
    if (!current || (!dryRun && (!plan?.localOnly || plan.sync.length))) return;
    let result: Plan;
    try {
      result = dryRun
        ? await current.preview<Plan>(backup, setMessage)
        : await current.confirm<Plan>(backup, choices, plan!.token);
    } catch (e) {
      if (current !== transfer.current) return;
      current.cancel();
      transfer.current = null;
      setMessage('');
      setPlan(null);
      throw e;
    }
    if (current !== transfer.current) return;
    if (dryRun) {
      setMessage('');
      setPlan(result);
    } else {
      transfer.current = null;
      if (filename === '当前浏览器旧版手账')
        try {
          localStorage.setItem('paper-screen:legacy-migrated-at', new Date().toISOString());
        } catch {}
      setMessage(result.message);
      finishHalf(
        originOf(backup.backup as { owner?: unknown; exportedAt?: unknown }),
        'personal',
        isPart(filename),
      );
      setPlan(null);
      setBackup(null);
      onChanged();
      trash.reload();
    }
  };
  const step = !backup ? 1 : !plan ? 2 : 3;
  const total = stats.data?.total || 0;

  return (
    <section className="data-page settings-page">
      <div className="pass">
        <h1 className="page-title">设置</h1>
      </div>
      <div className="settings-book">
        <nav className="settings-tabs" aria-label="设置分区">
          {TABS.map((t) => (
            <a
              key={t.key}
              href={`#${settingsUrl(t.key)}`}
              aria-current={tab === t.key ? 'page' : undefined}
              onClick={(e) => {
                e.preventDefault();
                navigate(settingsUrl(t.key));
              }}
            >
              <t.icon size={18} aria-hidden="true" />
              <span>{t.label}</span>
            </a>
          ))}
        </nav>
        <div className="settings-sheet" key={tab}>
          {error && <ErrorNotice message={error} />}
          {message && (
            <p className="inline-notice" role="status">
              {message}
            </p>
          )}
          {!account.canPersonal && tab !== 'preferences' && (
            <Empty
              title={returned ? '还没有确认绑定结果' : '登录后管理自己的记录'}
              description={
                returned ? '这个浏览器没有登录团子手记。登录后就能查看，或重新绑定。' : undefined
              }
            >
              <Button asChild>
                <a href={tab === 'bangumi' ? '#/login?next=bangumi' : '#/login'}>去登录</a>
              </Button>
            </Empty>
          )}

          {tab === 'preferences' && (
            <WebPreferences dark={dark} setDark={setDark} openWelcome={openWelcome} />
          )}

          {tab === 'account' && account.canPersonal && (
            <SettingsSection title="个人资料" hint="头像会公开显示。">
              <AvatarSettings key={account.generation}>
                {account.user && (
                  <>
                    <strong className="set-name">{account.user.displayName}</strong>
                    <span className="side-sub">
                      @{account.user.username}
                      {account.user.role === 'admin' ? ' · 管理员' : ''}
                    </span>
                  </>
                )}
              </AvatarSettings>
            </SettingsSection>
          )}
          {tab === 'account' && account.mode === 'invite' && account.user && (
            <SettingsSection title="登录与安全">
              <ChangePassword accountId={account.accountId} />
              <RecoveryEmail />
              {account.user.role === 'admin' && (
                <SettingsRow title="管理后台">
                  <Button variant="outline" className="small" asChild>
                    <a href="#/admin">打开</a>
                  </Button>
                </SettingsRow>
              )}
              <SettingsRow title="当前登录">
                <Button
                  variant="outline"
                  className="small"
                  disabled={busy}
                  onClick={() =>
                    void action(async () => {
                      account.apply(await logout(account.accountId));
                    })
                  }
                >
                  <LogOut size={15} />
                  退出登录
                </Button>
              </SettingsRow>
            </SettingsSection>
          )}
          {tab === 'account' && account.mode === 'invite' && account.user && <CommunitySettings />}
          {tab === 'account' && account.mode === 'invite' && account.user && (
            <SettingsSection title="注销账号">
              <DeleteAccount />
            </SettingsSection>
          )}

          {tab === 'overview' && account.canPersonal && (
            <>
              <RecordTiles
                revision={revision}
                year={statsYear}
                feelings={stats.data?.total ?? null}
              />
              <section className="set-year">
                <div className="section-top">
                  <h2>{statsYear} 年观感</h2>
                  <span className="set-actions">
                    {shareCardsEnabled && !!total && (
                      <Button
                        variant="ghost"
                        className="small"
                        onClick={() => setSharingYear(statsYear)}
                      >
                        <Share2 size={15} />
                        分享年度卡片
                      </Button>
                    )}
                    <span className="stepper small">
                      <button
                        type="button"
                        aria-label="上一年"
                        onClick={() => setPickedYear(statsYear - 1)}
                      >
                        −
                      </button>
                      <span>{statsYear}</span>
                      <button
                        type="button"
                        aria-label="下一年"
                        disabled={statsYear >= thisYear}
                        onClick={() =>
                          setPickedYear(statsYear + 1 < thisYear ? statsYear + 1 : null)
                        }
                      >
                        +
                      </button>
                    </span>
                  </span>
                </div>
                {stats.error ? (
                  <ErrorNotice message={stats.error} retry={stats.reload} />
                ) : !stats.data ? (
                  <p className="muted-line">正在读取……</p>
                ) : !total ? (
                  <div className="set-year-empty">
                    <DangoLogo size={72} />
                    <span className="pref-text">
                      <strong>这一年还没有标过观感</strong>
                      <span className="side-sub">
                        看完一集，在记录里选一档观感，这里会长出分布图和神回榜。
                      </span>
                    </span>
                    <Button variant="outline" className="small" asChild>
                      <a href="#/library">去书架选一集</a>
                    </Button>
                  </div>
                ) : (
                  <YearFeelings stats={stats.data} />
                )}
              </section>
              <SettingsStatus navigate={navigate} />
              {sharingYear !== null && (
                <ShareCardFeature
                  target={{ kind: 'year', year: sharingYear }}
                  onClose={() => setSharingYear(null)}
                />
              )}
            </>
          )}

          {tab === 'bangumi' && account.canPersonal && (
            <BangumiSettings
              key={`${scope.generation}:${arrivals}`}
              returned={returned}
              onReturnSeen={() => setReturned(null)}
              focusImport={section === 'bangumi-import'}
              onChanged={onChanged}
            />
          )}

          {tab === 'data' && account.canPersonal && (
            <SettingsSection
              title="备份与恢复"
              hint={`含私密正文、草稿、发布历史${hasLists ? '和片单' : ''}，请妥善保管。恢复前会先核对，有冲突时由你选择。恢复的笔记都是私密的。`}
            >
              {local && automaticBackup && (
                <div
                  className={`backup-status${automaticBackup.enabled && !automaticBackup.error ? ' is-ok' : ''}`}
                >
                  <span className="backup-icon" aria-hidden="true">
                    {automaticBackup.enabled && !automaticBackup.error ? (
                      <Check size={18} strokeWidth={3} />
                    ) : (
                      '!'
                    )}
                  </span>
                  <span>
                    {automaticBackup.enabled ? (
                      <>
                        <strong>自动备份已开启 · 每 24 小时更新</strong>
                        {automaticBackup.file && (
                          <span className="break-all">{automaticBackup.file}</span>
                        )}
                        <span className="side-sub">
                          上次成功：
                          {automaticBackup.lastSuccess
                            ? formatDate(automaticBackup.lastSuccess)
                            : '尚未成功'}
                        </span>
                        {hasLists && automaticBackup.lastSuccess && (
                          <span className="side-sub">{autoBackupLists(automaticBackup)}</span>
                        )}
                      </>
                    ) : (
                      <>
                        <strong>自动备份未启用</strong>
                        <span className="side-sub">
                          在 .env 中把 PERSONAL_BACKUP_DIR 设为另一块硬盘上的目录，然后重启服务。
                        </span>
                      </>
                    )}
                  </span>
                </div>
              )}
              {local && automaticBackup?.error && <ErrorNotice message={automaticBackup.error} />}
              <div className="data-actions">
                <ExportButton backup={exporting} disabled={busy || scopedBusy} />
                {account.canPersonal && (
                  <label className="button button-outline file-button">
                    <Upload size={16} />
                    上传个人备份
                    <input
                      aria-label="选择备份文件"
                      type="file"
                      accept=".json,application/json"
                      disabled={busy || scopedBusy}
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = '';
                        if (!file) return;
                        cancelRestore();
                        exporting.close();
                        {
                          void action(async () => {
                            if (file.size > restoreFileLimit)
                              throw new Error('网页恢复最多 128 MiB。请保留原文件，不要公开分享。');
                            const text = await file.text();
                            let value: unknown;
                            try {
                              value = JSON.parse(text);
                            } catch {
                              throw new Error('无法读取备份，请选择完整的 JSON 备份文件。');
                            }
                            await prepare(value, file.name, file.size);
                          });
                        }
                      }}
                    />
                  </label>
                )}
              </div>
              <ExportResult backup={exporting} />
              {halves && <Halves halves={halves} onClose={() => setHalves(null)} />}
              <ScopedRestorePanel
                key={scoped.file ? originOf(scoped.file.archive) + scoped.file.name : ''}
                restore={scoped}
                onClose={cancelRestore}
              />
              {error && backup !== null && <ErrorNotice message={error} />}
              {backup !== null && (
                <div className="restore-plan drop-in">
                  <Steps labels={['选择文件', '预检', '写入']} step={step} />
                  <p>待恢复：{filename}</p>
                  {hasLists && <p>这份文件不含片单，你现有的片单不会改变。</p>}
                  {backup.groups.length > 0 && (
                    <p>截图将分批上传，预检后请在 15 分钟内确认。超时可重新预检。</p>
                  )}
                  {plan && (
                    <p className="plan-result">备份含 {plan.notes} 条笔记，预检通过，尚未写入。</p>
                  )}
                  <div className="data-actions">
                    {!plan ? (
                      <Button
                        variant="outline"
                        disabled={busy}
                        onClick={() => void action(() => restore(true))}
                      >
                        预检恢复
                      </Button>
                    ) : (
                      <RestoreReview
                        key={plan.token}
                        plan={plan}
                        busy={busy}
                        confirm={(choices) => void action(() => restore(false, choices))}
                      />
                    )}
                    <Button
                      variant="ghost"
                      disabled={busy && (!!plan || !transfer.current)}
                      onClick={cancelRestore}
                    >
                      取消
                    </Button>
                  </div>
                </div>
              )}
            </SettingsSection>
          )}

          {tab === 'data' && hasLegacy && (
            <SettingsSection title="旧版手账" hint="在这个浏览器里检测到旧版记录。">
              <p className="side-sub">
                旧版演示记录对应《葬送的芙莉莲》。迁移会按真实正篇集数匹配，保留原始浏览器数据，且不会自动公开；演示放送表的虚构“已看”状态不会迁移。
              </p>
              <div className="data-actions">
                <Button
                  disabled={busy}
                  onClick={() =>
                    void action(async () => {
                      const legacy = readLegacyBrowser();
                      const result = await api<{ item: Subject }>(
                        '/api/integrations/bangumi/subjects/400602',
                        { method: 'POST', body: {}, ...personal },
                      );
                      const converted = await legacyBackup(
                        legacy.library,
                        result.item,
                        legacy.drafts,
                      );
                      cancelRestore();
                      setBackup({ backup: converted, groups: [] });
                      setFilename('当前浏览器旧版手账');
                      setPlan(null);
                      setMessage('已生成迁移方案，请在上方预检后确认恢复。');
                    })
                  }
                >
                  准备迁移旧记录
                </Button>
                <Button
                  variant="outline"
                  onClick={() =>
                    download('旧版手账原始备份.json', {
                      ...readLegacyBrowser().library,
                      legacyDrafts: readLegacyBrowser().drafts,
                    })
                  }
                >
                  导出旧版原始数据
                </Button>
              </div>
            </SettingsSection>
          )}

          {tab === 'data' && account.canPersonal && (
            <SettingsSection title="回收站" hint="恢复后为私密状态，不会重新公开。">
              {trash.error ? (
                <ErrorNotice message={trash.error} retry={trash.reload} />
              ) : trash.data?.items.length ? (
                <div className="trash-list" ref={trashBox}>
                  {trash.data.items.map((row) => (
                    <div className="trash-row" key={row.id}>
                      <span className="sticker sticker-square">
                        {row.scope === 'overall' ? '总评' : `第 ${row.episodeSort ?? '?'} 话`}
                      </span>
                      <span className="trash-text">
                        <a href={`#/subject/${row.subjectId}`}>{row.subjectTitle}</a>
                        {row.preview && (
                          <span className="side-sub line-clamp-1">{row.preview}</span>
                        )}
                      </span>
                      <span className="side-sub">删除于 {formatDate(row.deletedAt)}</span>
                      <Button
                        variant="outline"
                        className="small"
                        disabled={busy}
                        onClick={(e) => {
                          const line = e.currentTarget.closest('.trash-row');
                          void action(async () => {
                            await api(`/api/me/notes/${row.id}/restore`, {
                              method: 'POST',
                              body: { expectedVersion: row.version },
                              ...personal,
                            });
                            liftOff(line);
                            logoMood('nod');
                            setMessage('记录已恢复为私密。');
                            onChanged();
                          });
                        }}
                      >
                        恢复
                      </Button>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="muted-line">回收站空空的。</p>
              )}
              {(trash.data?.total || 0) > 20 && (
                <div className="pagination">
                  <Button
                    variant="ghost"
                    disabled={page <= 1}
                    onClick={() => setPage((n) => n - 1)}
                  >
                    上一页
                  </Button>
                  <span>{trash.data?.total || 0} 条</span>
                  <Button
                    variant="ghost"
                    disabled={page * 20 >= (trash.data?.total || 0)}
                    onClick={() => setPage((n) => n + 1)}
                  >
                    下一页
                  </Button>
                </div>
              )}
            </SettingsSection>
          )}

          {tab === 'data' && (
            <SettingsSection title="站点资料">
              {health.error ? (
                <ErrorNotice message={health.error} retry={health.reload} />
              ) : (
                <dl className="set-facts">
                  <div>
                    <dt>已收录动画</dt>
                    <dd>{health.data?.catalogCount.toLocaleString() ?? '…'}</dd>
                  </div>
                  <div>
                    <dt>可检索作品（不含 R18）</dt>
                    <dd>{health.data?.searchableCount.toLocaleString() ?? '…'}</dd>
                  </div>
                  <div>
                    <dt>数据库结构</dt>
                    <dd>v{health.data?.schemaVersion ?? '…'}</dd>
                  </div>
                </dl>
              )}
              {local && <p className="side-sub">个人记录保存在本机 SQLite。</p>}
            </SettingsSection>
          )}
        </div>
      </div>
    </section>
  );
}

/** 找回邮箱：未绑定时用当前密码发起绑定，邮件链接回到 #/auth/email 完成。邮箱只显示给本人。 */
function RecoveryEmail() {
  const account = useAccount();
  const scope = usePersonalScope();
  const current = useRemote(
    'account-email',
    (signal, ctx) => getAccountEmail(ctx.accountId, signal),
    scope,
  );
  const [open, setOpen] = useState(false),
    [email, setEmail] = useState(''),
    [password, setPassword] = useState(''),
    [passwordError, setPasswordError] = useState(''),
    [error, setError] = useState(''),
    [sentTo, setSentTo] = useState(''),
    [busy, setBusy] = useState(false);

  if (current.error) return <ErrorNotice message="无法读取找回邮箱。" retry={current.reload} />;
  if (!current.data?.emailEnabled) return null;
  const bound = current.data.email;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setPasswordError('');
    setError('');
    setBusy(true);
    try {
      await requestEmailBinding(account.accountId, { email: email.trim(), password });
      setSentTo(email.trim());
      setPassword('');
      setOpen(false);
    } catch (err) {
      if (isApiCode(err, 'INVALID_CREDENTIALS')) setPasswordError('密码不正确。');
      else if (isApiCode(err, 'EMAIL_ALREADY_BOUND')) {
        setError('这个账号已经绑定了找回邮箱。');
        current.reload();
      } else if (isApiCode(err, 'RATE_LIMITED')) setError(rateLimitMessage(err));
      else if (isApiCode(err, 'VALIDATION_ERROR')) setError('请输入有效的邮箱地址。');
      else setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (bound)
    return <SettingsRow title="找回邮箱" hint={<span className="break-all">{bound}</span>} />;
  if (!open)
    return (
      <SettingsRow
        title="找回邮箱"
        hint={
          sentTo ? (
            <span role="status">
              验证邮件已发往 {sentTo}，30 分钟内打开邮件里的链接完成绑定。{EMAIL_SENT_HINT}
            </span>
          ) : (
            '未绑定。忘记密码时用它重设。'
          )
        }
      >
        <Button
          variant="outline"
          className="small"
          aria-label={sentTo ? '重新发送绑定邮件' : '绑定找回邮箱'}
          onClick={() => setOpen(true)}
        >
          <Mail size={15} />
          {sentTo ? '重新发送' : '绑定邮箱'}
        </Button>
      </SettingsRow>
    );
  return (
    <form className="password-form" onSubmit={submit}>
      <label className="login-field">
        找回邮箱
        <input
          required
          type="email"
          inputMode="email"
          autoComplete="email"
          maxLength={320}
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
            setError('');
          }}
        />
      </label>
      <label className="login-field">
        当前密码
        <input
          required
          type="password"
          autoComplete="current-password"
          aria-invalid={!!passwordError}
          aria-describedby={passwordError ? 'recovery-password-error' : undefined}
          value={password}
          onChange={(e) => {
            setPassword(e.target.value);
            setPasswordError('');
          }}
        />
        {passwordError && (
          <span id="recovery-password-error" className="filter-error" role="alert">
            {passwordError}
          </span>
        )}
      </label>
      <p className="side-sub">绑定后暂时不能自行更换。</p>
      {error && (
        <p className="filter-error" role="alert">
          {error}
        </p>
      )}
      <div className="password-actions">
        <Button type="submit" disabled={busy}>
          {busy ? '请稍候…' : '发送验证邮件'}
        </Button>
        <Button
          type="button"
          variant="ghost"
          onClick={() => {
            setOpen(false);
            setPassword('');
            setPasswordError('');
            setError('');
          }}
        >
          收起
        </Button>
      </div>
    </form>
  );
}

/** 邀请制账号修改密码。成功后服务端为当前浏览器续签会话，其他设备需要重新登录。 */
function ChangePassword({ accountId }: { accountId: string | null }) {
  const [open, setOpen] = useState(false),
    [oldPassword, setOldPassword] = useState(''),
    [newPassword, setNewPassword] = useState(''),
    [confirmNewPassword, setConfirmNewPassword] = useState(''),
    [fieldError, setFieldError] = useState<{
      field: 'old' | 'new' | 'confirm';
      text: string;
    } | null>(null),
    [error, setError] = useState(''),
    [done, setDone] = useState(false),
    [busy, setBusy] = useState(false);
  const errorFor = (field: 'old' | 'new' | 'confirm') =>
    fieldError?.field === field ? (
      <span id={`password-${field}-error`} className="filter-error" role="alert">
        {fieldError.text}
      </span>
    ) : null;
  const clear = () => {
    setFieldError(null);
    setError('');
    setDone(false);
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    clear();
    const problem = newPasswordProblem(newPassword);
    if (problem) return setFieldError({ field: 'new', text: problem });
    if (newPassword !== confirmNewPassword)
      return setFieldError({ field: 'confirm', text: '两次输入的新密码不一致。' });
    setBusy(true);
    try {
      await changePassword(accountId, { oldPassword, newPassword, confirmNewPassword });
      setOldPassword('');
      setNewPassword('');
      setConfirmNewPassword('');
      setDone(true);
    } catch (err) {
      if (isApiCode(err, 'INVALID_OLD_PASSWORD'))
        setFieldError({ field: 'old', text: '旧密码不正确。' });
      else if (isApiCode(err, 'PASSWORD_MISMATCH'))
        setFieldError({ field: 'confirm', text: '两次输入的新密码不一致。' });
      else if (isApiCode(err, 'RATE_LIMITED')) setError(rateLimitMessage(err));
      else if (isApiCode(err, 'VALIDATION_ERROR')) setError(`输入有误：${(err as Error).message}`);
      else setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!open)
    return (
      <SettingsRow title="登录密码" hint={done && <span role="status">密码已修改</span>}>
        <Button variant="outline" className="small" onClick={() => setOpen(true)}>
          <KeyRound size={15} />
          修改密码
        </Button>
      </SettingsRow>
    );
  return (
    <form className="password-form" onSubmit={submit}>
      <label className="login-field">
        旧密码
        <input
          required
          type="password"
          autoComplete="current-password"
          aria-invalid={fieldError?.field === 'old'}
          aria-describedby={fieldError?.field === 'old' ? 'password-old-error' : undefined}
          value={oldPassword}
          onChange={(e) => {
            setOldPassword(e.target.value);
            clear();
          }}
        />
        {errorFor('old')}
      </label>
      <label className="login-field">
        新密码<span className="side-sub">至少 8 个字符</span>
        <input
          required
          type="password"
          autoComplete="new-password"
          aria-invalid={fieldError?.field === 'new'}
          aria-describedby={fieldError?.field === 'new' ? 'password-new-error' : undefined}
          value={newPassword}
          onChange={(e) => {
            setNewPassword(e.target.value);
            clear();
          }}
        />
        {errorFor('new')}
      </label>
      <label className="login-field">
        确认新密码
        <input
          required
          type="password"
          autoComplete="new-password"
          aria-invalid={fieldError?.field === 'confirm'}
          aria-describedby={fieldError?.field === 'confirm' ? 'password-confirm-error' : undefined}
          value={confirmNewPassword}
          onChange={(e) => {
            setConfirmNewPassword(e.target.value);
            clear();
          }}
        />
        {errorFor('confirm')}
      </label>
      {error && (
        <p className="filter-error" role="alert">
          {error}
        </p>
      )}
      {done && (
        <p className="side-sub" role="status">
          密码已修改。其他设备需要用新密码重新登录。
        </p>
      )}
      <div className="password-actions">
        <Button type="submit" disabled={busy}>
          {busy ? '请稍候…' : '保存新密码'}
        </Button>
        <Button
          type="button"
          variant="ghost"
          onClick={() => {
            setOpen(false);
            setOldPassword('');
            setNewPassword('');
            setConfirmNewPassword('');
            setFieldError(null);
            setError('');
          }}
        >
          收起
        </Button>
      </div>
    </form>
  );
}

/** 注销邀请制账号：重新输入密码确认，成功后服务端清除会话并删除个人记录。 */
function DeleteAccount() {
  const account = useAccount();
  const [open, setOpen] = useState(false),
    [password, setPassword] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await deleteAccount(account.accountId, password);
      setPassword('');
      account.apply({ mode: 'invite', user: null });
      location.hash = '/catalog';
    } catch (err) {
      setError(
        isApiCode(err, 'INVALID_CREDENTIALS')
          ? '密码不正确。'
          : isApiCode(err, 'RATE_LIMITED')
            ? rateLimitMessage(err)
            : (err as Error).message,
      );
    } finally {
      setBusy(false);
    }
  }

  if (!open)
    return (
      <SettingsRow title="永久删除账号和全部记录" hint="删除后无法恢复，需要输入密码确认。">
        <Button variant="ghost" className="small danger-link" onClick={() => setOpen(true)}>
          <UserX size={15} />
          注销账号
        </Button>
      </SettingsRow>
    );
  return (
    <form className="password-form danger-form" onSubmit={submit}>
      <p className="danger-note" role="note">
        注销后会删除这个账号的追番书架、观看进度、评分、笔记和草稿，已公开的感想及其互动也会一并消失，无法恢复。需要留存的话，请先在「数据管理」里下载个人备份。
      </p>
      <label className="login-field">
        输入当前密码确认
        <input
          required
          type="password"
          autoComplete="current-password"
          aria-invalid={!!error}
          aria-describedby={error ? 'delete-account-error' : undefined}
          value={password}
          onChange={(e) => {
            setPassword(e.target.value);
            setError('');
          }}
        />
        {error && (
          <span id="delete-account-error" className="filter-error" role="alert">
            {error}
          </span>
        )}
      </label>
      <div className="password-actions">
        <Button type="submit" className="button-danger" disabled={busy || !password}>
          {busy ? '请稍候…' : '永久注销账号'}
        </Button>
        <Button
          type="button"
          variant="ghost"
          onClick={() => {
            setOpen(false);
            setPassword('');
            setError('');
          }}
        >
          取消
        </Button>
      </div>
    </form>
  );
}

const PREFERENCE_SWITCHES: [Exclude<keyof Preferences, 'defaultVisibility'>, string, string][] = [
  ['allowFollowers', '允许别人关注我', '关闭后已有的关注会保留。'],
  ['publicProfile', '公开个人主页', '展示在追书架、公开总评和年度观感。'],
  ['shareRatings', '把我的评分计入站内评分', '不足 5 人时作品页不显示站内评分。'],
];

/** 社区设置与我关注的人。社区关闭（403 FEATURE_DISABLED）时整块不显示。 */
function CommunitySettings() {
  const account = useAccount();
  const scope = usePersonalScope();
  const prefs = useRemote<Preferences | null>(
    'community-preferences',
    (signal, ctx) =>
      api<Preferences>('/api/me/preferences', { signal, accountId: ctx.accountId }).catch((e) => {
        if (isCommunityDisabled(e)) return null;
        throw e;
      }),
    scope,
  );
  const enabled = !!prefs.data;
  const following = useRemote<{ items: FollowedUser[] }>(
    'community-following',
    (signal, ctx) => api('/api/me/following', { signal, accountId: ctx.accountId }),
    { ...scope, enabled: scope.enabled && enabled },
  );
  const [saved, setSaved] = useState<Preferences | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [unfollowed, setUnfollowed] = useState<string[]>([]);
  const current = saved ?? prefs.data;

  async function update(patch: Partial<Preferences>) {
    if (!current) return;
    const previous = current;
    setSaved({ ...current, ...patch });
    setBusy(true);
    setError('');
    try {
      setSaved(
        await api<Preferences>('/api/me/preferences', {
          method: 'PUT',
          body: patch,
          accountId: account.accountId,
        }),
      );
    } catch (e) {
      setSaved(previous);
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function unfollow(user: FollowedUser) {
    setError('');
    try {
      await setFollowing(account.accountId, user.id, false);
      setUnfollowed((list) => [...list, user.id]);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  if (prefs.error) return <ErrorNotice message={prefs.error} retry={prefs.reload} />;
  if (!current) return null;
  const people = following.data?.items.filter((u) => !unfollowed.includes(u.id)) ?? [];
  return (
    <>
      <SettingsSection
        title="社区与隐私"
        action={
          current.publicProfile &&
          account.user && (
            <a className="link-button pref-link" href={profileUrl(account.user.id)}>
              <ExternalLink size={15} aria-hidden="true" />
              查看我的公开主页
            </a>
          )
        }
      >
        <SettingsRow title="新笔记默认可见范围">
          <Dropdown<Visibility>
            label="新笔记默认可见范围"
            align="right"
            value={current.defaultVisibility}
            disabled={busy}
            options={visibilityOptions}
            onChange={(v) => void update({ defaultVisibility: v })}
          />
        </SettingsRow>
        {PREFERENCE_SWITCHES.map(([key, title, hint]) => (
          <SwitchRow
            key={key}
            id={`pref-${key}`}
            title={title}
            hint={hint}
            checked={current[key]}
            disabled={busy}
            onChange={(value) => void update({ [key]: value })}
          />
        ))}
        {error && (
          <p className="filter-error" role="alert">
            {error}
          </p>
        )}
      </SettingsSection>
      <SettingsSection title="我关注的人">
        {following.error ? (
          <ErrorNotice message={following.error} retry={following.reload} />
        ) : following.loading && !following.data ? (
          <p className="muted-line">正在读取……</p>
        ) : people.length ? (
          <ul className="set-people">
            {people.map((u) => (
              <li key={u.id}>
                <span className="avatar small" aria-hidden="true">
                  <Avatar id={u.id} name={u.displayName} />
                </span>
                <a href={profileUrl(u.id)}>{u.displayName}</a>
                <Button variant="ghost" className="small" onClick={() => void unfollow(u)}>
                  取消关注
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted-line">
            还没有关注任何人。在作品感想区点作者名字，可以进入对方主页关注。
          </p>
        )}
      </SettingsSection>
    </>
  );
}

const RECENT_SEARCH_KEY = 'paper-screen:recent-searches';

/** 网页设置：只影响这个浏览器，不随账号同步。 */
function WebPreferences({
  dark,
  setDark,
  openWelcome,
}: {
  dark: boolean;
  setDark: (dark: boolean) => void;
  openWelcome: () => void;
}) {
  const [cleared, setCleared] = useState(false);
  return (
    <>
      <SettingsSection title="外观" hint="只对这个浏览器生效。">
        <div className="set-themes" role="radiogroup" aria-label="外观">
          {([false, true] as const).map((value) => (
            <button
              key={String(value)}
              type="button"
              role="radio"
              aria-checked={dark === value}
              onClick={() => setDark(value)}
            >
              <span className={`theme-mini${value ? ' is-dark' : ''}`} aria-hidden="true">
                <i />
                <i />
                <i />
                <i />
              </span>
              <span className="theme-name">
                {value ? (
                  <Moon size={16} aria-hidden="true" />
                ) : (
                  <Sun size={16} aria-hidden="true" />
                )}
                {value ? '深色' : '浅色'}
              </span>
            </button>
          ))}
        </div>
      </SettingsSection>
      <SettingsSection title="使用习惯">
        <SettingsRow title="使用引导" hint="找番、写笔记和团子陪看的三步介绍。">
          <Button variant="outline" className="small" onClick={openWelcome}>
            重新查看
          </Button>
        </SettingsRow>
        <SettingsRow title="找番的最近搜索" hint="保存在这个浏览器里。">
          <Button
            variant="outline"
            className="small"
            disabled={cleared}
            onClick={() => {
              try {
                localStorage.removeItem(RECENT_SEARCH_KEY);
              } catch {}
              setCleared(true);
            }}
          >
            {cleared ? '已清除' : '清除'}
          </Button>
        </SettingsRow>
      </SettingsSection>
    </>
  );
}
