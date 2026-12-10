import { useEffect, useState, type FormEvent } from 'react';
import {
  Download,
  Upload,
  RotateCcw,
  Check,
  LogOut,
  KeyRound,
  UserX,
  ExternalLink,
  Share2,
  Mail,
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
import { useEmailStatus } from './lib/account-email';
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
import { Dropdown } from './components/Dropdown';
import { ShareCardFeature, shareCardsEnabled } from './components/ShareCardFeature';
import { Button } from './components/ui/button';
import { ErrorNotice, Empty } from './components/common';
import { YearFeelings } from './components/YearFeelings';
import { BangumiImport } from './components/BangumiImport';
import { BangumiConnection } from './components/BangumiConnection';
import { useAccount, usePersonalScope } from './components/Account';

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

export default function DataSettings({
  revision,
  onChanged,
}: {
  revision: number;
  onChanged: () => void;
}) {
  const account = useAccount();
  const scope = usePersonalScope();
  const local = account.mode === 'local';
  const [page, setPage] = useState(1),
    [statsYear, setStatsYear] = useState(new Date().getFullYear()),
    [backup, setBackup] = useState<unknown>(null),
    [plan, setPlan] = useState<{
      message: string;
      notes: number;
      inserted: Record<string, number>;
    } | null>(null),
    [message, setMessage] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [filename, setFilename] = useState(''),
    [sharingYear, setSharingYear] = useState<number | null>(null);
  // 从新手引导进入时（#/settings?section=bangumi-import）滚到对应模块。
  useEffect(() => {
    const section = new URLSearchParams(location.hash.split('?')[1] || '').get('section');
    if (!section) return;
    const timer = setTimeout(() => {
      const target = document.getElementById(section);
      target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      target?.querySelector<HTMLElement>('input, button')?.focus({ preventScroll: true });
    }, 120);
    return () => clearTimeout(timer);
  }, []);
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
  const stats = useRemote<YearStats>(
    `${revision}:${statsYear}`,
    (signal, ctx) => api(`/api/me/stats?year=${statsYear}`, { signal, accountId: ctx.accountId }),
    scope,
  );
  // 自动备份状态只在本机模式提供；邀请制返回 FEATURE_DISABLED，不请求。
  const { data: automaticBackup, reload: reloadAutomaticBackup } = useRemote<{
    enabled: boolean;
    file: string | null;
    lastSuccess: string | null;
    error: string | null;
  }>(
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
  async function prepare(value: unknown, name: string) {
    const header = value as { format?: string; version?: number; data?: unknown } | null;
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
      const old = validateLegacyFile(value);
      const result = await api<{ item: Subject }>('/api/integrations/bangumi/subjects/400602', {
        method: 'POST',
        body: {},
        ...personal,
      });
      selected = await legacyBackup(old, result.item, old.legacyDrafts);
    }
    setBackup(selected);
    setFilename(name);
    setPlan(null);
    setMessage('文件已读取。先预检，确认后再恢复；恢复内容默认为私密。');
  }
  const restore = async (dryRun: boolean) => {
    const result = await api<{ message: string; notes: number; inserted: Record<string, number> }>(
      '/api/me/backup/restore',
      { method: 'POST', body: { backup, dryRun }, ...personal },
    );
    if (dryRun) setPlan(result);
    else {
      if (filename === '当前浏览器旧版手账')
        try {
          localStorage.setItem('paper-screen:legacy-migrated-at', new Date().toISOString());
        } catch {}
      setMessage(result.message);
      setPlan(null);
      setBackup(null);
      onChanged();
      trash.reload();
    }
  };
  const step = !backup ? 1 : !plan ? 2 : 3;
  const total = stats.data?.total || 0;

  return (
    <section className="data-page">
      <div className="pass">
        <h1 className="page-title">把手账好好留下</h1>
        <p className="page-lead">资料库状态、观看统计、备份与恢复和回收站，都在这里。</p>
      </div>
      {error && <ErrorNotice message={error} />}
      {message && (
        <p className="inline-notice" role="status">
          {message}
        </p>
      )}

      <div className="stat-tiles">
        <div className="card card-shadow stat-tile">
          <span className="side-label">已收录动画</span>
          <strong>{health.data?.catalogCount.toLocaleString() ?? '…'}</strong>
          <span className="side-sub">资料来自 Bangumi 归档与接口</span>
        </div>
        <div className="card card-shadow stat-tile">
          <span className="side-label">可检索作品</span>
          <strong>{health.data?.searchableCount.toLocaleString() ?? '…'}</strong>
          <span className="side-sub">不含 R18 条目</span>
        </div>
        <div className="card card-shadow stat-tile tile-yellow">
          <span className="side-label">数据库结构</span>
          <strong>v{health.data?.schemaVersion ?? '…'}</strong>
          <span className="side-sub">{local ? '个人记录保存在本机 SQLite' : '邀请制站点'}</span>
        </div>
      </div>
      {health.error && <ErrorNotice message={health.error} retry={health.reload} />}

      {account.mode === 'invite' && account.user && (
        <section className="card data-section account-card">
          <span className="avatar">{account.user.displayName[0]}</span>
          <span className="account-text">
            <strong>{account.user.displayName}</strong>
            <span className="side-sub">
              @{account.user.username}
              {account.user.role === 'admin' ? ' · 管理员' : ''}
            </span>
          </span>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() =>
              void action(async () => {
                account.apply(await logout(account.accountId));
              })
            }
          >
            <LogOut size={16} />
            退出登录
          </Button>
          <ChangePassword accountId={account.accountId} />
          <RecoveryEmail />
          <DeleteAccount />
          {account.user.role === 'admin' && (
            <Button variant="outline" asChild>
              <a href="#/admin/invites">管理邀请码</a>
            </Button>
          )}
        </section>
      )}
      {account.mode === 'invite' && account.user && <CommunitySettings />}

      {account.canPersonal && (
        <section className="card data-section">
          <div className="section-top">
            <h2 className="section-heading">{statsYear} 年观感</h2>
            {shareCardsEnabled && !!total && (
              <Button variant="ghost" onClick={() => setSharingYear(statsYear)}>
                <Share2 size={15} />
                分享年度卡片
              </Button>
            )}
            <span className="stepper small">
              <button type="button" aria-label="上一年" onClick={() => setStatsYear((y) => y - 1)}>
                −
              </button>
              <span>{statsYear}</span>
              <button
                type="button"
                aria-label="下一年"
                disabled={statsYear >= new Date().getFullYear()}
                onClick={() => setStatsYear((y) => y + 1)}
              >
                +
              </button>
            </span>
          </div>
          {stats.error ? (
            <ErrorNotice message={stats.error} retry={stats.reload} />
          ) : !total ? (
            <p className="muted-line">这一年还没有标过观感的单集。</p>
          ) : (
            <YearFeelings stats={stats.data!} />
          )}
          {sharingYear !== null && (
            <ShareCardFeature
              target={{ kind: 'year', year: sharingYear }}
              onClose={() => setSharingYear(null)}
            />
          )}
        </section>
      )}

      {account.canPersonal && (
        <section className="card data-section bangumi-panel" aria-labelledby="bangumi-title">
          <div>
            <h2 id="bangumi-title" className="section-heading">
              Bangumi
            </h2>
            <p className="side-sub">
              绑定账号后可以同步已看和评分，也可以把 Bangumi 上的收藏导入进来。
            </p>
          </div>
          <BangumiConnection key={`connection-${scope.generation}`} />
          <BangumiImport
            key={`import-${scope.generation}`}
            accountId={account.accountId}
            onChanged={onChanged}
          />
        </section>
      )}

      {account.canPersonal && (
        <section className="card data-section">
          <h2 className="section-heading">备份与恢复</h2>
          <p className="side-sub">
            JSON
            备份包含私密正文、草稿和发布历史，不包含账号令牌或整套番剧资料。恢复不会覆盖已有的不同内容。
          </p>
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
            <Button
              className="button-blue"
              disabled={busy}
              onClick={() =>
                void action(async () => {
                  download(
                    `团子手记-个人备份-${new Date().toISOString().slice(0, 10)}.json`,
                    await api('/api/me/backup', personal),
                  );
                  setMessage('备份已生成，请妥善保管下载文件。');
                })
              }
            >
              <Download size={16} />
              下载个人备份
            </Button>
            {local && (
              <label className="button button-outline file-button">
                <Upload size={16} />
                选择备份文件恢复
                <input
                  aria-label="选择备份文件"
                  type="file"
                  accept=".json,application/json"
                  disabled={busy}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    setBackup(null);
                    setPlan(null);
                    if (file)
                      void action(async () => {
                        if (file.size > 16 * 1024 * 1024)
                          throw new Error('网页恢复最多16MiB，更大的文件请使用命令行。');
                        await prepare(JSON.parse(await file.text()), file.name);
                      });
                  }}
                />
              </label>
            )}
          </div>
          {!local && <p className="side-sub">邀请制站点不提供网页恢复，旧记录由维护者导入。</p>}
          {backup !== null && (
            <div className="restore-plan drop-in">
              <ol className="steps">
                {['选择文件', '预检', '写入'].map((label, i) => (
                  <li
                    key={label}
                    className={step > i ? 'is-done' : step === i + 1 ? 'is-current' : ''}
                  >
                    <span>{step > i + 1 ? '✓' : i + 1}</span>
                    {label}
                  </li>
                ))}
              </ol>
              <p>待恢复：{filename}</p>
              {plan && (
                <p className="plan-result">
                  预检通过：{plan.notes} 条笔记；新增记录{' '}
                  {Object.values(plan.inserted).reduce((a, b) => a + b, 0)} 条。尚未写入。
                </p>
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
                  <Button disabled={busy} onClick={() => void action(() => restore(false))}>
                    确认恢复为私密记录
                  </Button>
                )}
                <Button variant="ghost" onClick={() => setBackup(null)}>
                  取消
                </Button>
              </div>
            </div>
          )}
        </section>
      )}

      {hasLegacy && (
        <section className="card data-section paper">
          <h2 className="section-heading">检测到这个浏览器的旧版手账</h2>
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
                  const converted = await legacyBackup(legacy.library, result.item, legacy.drafts);
                  setBackup(converted);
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
        </section>
      )}

      {account.canPersonal && (
        <section className="card data-section">
          <div className="section-top">
            <h2 className="section-heading">
              <RotateCcw size={20} aria-hidden="true" /> 回收站
            </h2>
            <span className="side-sub">恢复后为私密状态，不会重新公开</span>
          </div>
          {trash.error ? (
            <ErrorNotice message={trash.error} retry={trash.reload} />
          ) : trash.data?.items.length ? (
            <div className="trash-list">
              {trash.data.items.map((row) => (
                <div className="trash-row" key={row.id}>
                  <span className="sticker sticker-square">
                    {row.scope === 'overall' ? '总评' : `第 ${row.episodeSort ?? '?'} 话`}
                  </span>
                  <span className="trash-text">
                    <a href={`#/subject/${row.subjectId}`}>{row.subjectTitle}</a>
                    {row.preview && <span className="side-sub line-clamp-1">{row.preview}</span>}
                  </span>
                  <span className="side-sub">删除于 {formatDate(row.deletedAt)}</span>
                  <Button
                    variant="outline"
                    className="small"
                    disabled={busy}
                    onClick={() =>
                      void action(async () => {
                        await api(`/api/me/notes/${row.id}/restore`, {
                          method: 'POST',
                          body: { expectedVersion: row.version },
                          ...personal,
                        });
                        setMessage('记录已恢复为私密。');
                        onChanged();
                      })
                    }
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
              <Button variant="ghost" disabled={page <= 1} onClick={() => setPage((n) => n - 1)}>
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
        </section>
      )}

      {!account.canPersonal && (
        <Empty title="登录后管理自己的记录" description="统计、备份和回收站都跟随账号。" />
      )}
    </section>
  );
}

/** 找回邮箱：未绑定时用当前密码发起绑定，邮件链接回到 #/auth/email 完成。邮箱只显示给本人。 */
function RecoveryEmail() {
  const account = useAccount();
  const status = useEmailStatus();
  const scope = usePersonalScope();
  const current = useRemote(
    'account-email',
    (signal, ctx) => getAccountEmail(ctx.accountId, signal),
    { ...scope, enabled: scope.enabled && status.emailEnabled },
  );
  const [open, setOpen] = useState(false),
    [email, setEmail] = useState(''),
    [password, setPassword] = useState(''),
    [passwordError, setPasswordError] = useState(''),
    [error, setError] = useState(''),
    [sentTo, setSentTo] = useState(''),
    [busy, setBusy] = useState(false);

  if (!status.emailEnabled || !current.data?.emailEnabled) return null;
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
    return (
      <div className="password-toggle recovery-email">
        <Mail size={16} aria-hidden="true" />
        <span>
          找回邮箱 <strong>{bound}</strong>
        </span>
        <span className="side-sub">忘记密码时可在登录页用它找回。</span>
      </div>
    );
  if (!open)
    return (
      <div className="password-toggle recovery-email">
        <Button variant="outline" onClick={() => setOpen(true)}>
          <Mail size={16} />
          {sentTo ? '重新发送绑定邮件' : '绑定找回邮箱'}
        </Button>
        {sentTo ? (
          <span className="side-sub" role="status">
            验证邮件已发往 {sentTo}，30 分钟内打开邮件里的链接完成绑定。{EMAIL_SENT_HINT}
          </span>
        ) : (
          <span className="side-sub">还没有找回邮箱。绑定后，忘记密码时可以自己重置。</span>
        )}
      </div>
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
      <p className="side-sub">邮箱只显示给你自己。绑定后暂时不能自行更换。</p>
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
      <div className="password-toggle">
        <Button variant="outline" onClick={() => setOpen(true)}>
          <KeyRound size={16} />
          修改密码
        </Button>
        {done && (
          <span className="side-sub" role="status">
            密码已修改
          </span>
        )}
      </div>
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
      <div className="danger-toggle">
        <Button variant="ghost" className="danger-link" onClick={() => setOpen(true)}>
          <UserX size={16} />
          注销账号
        </Button>
      </div>
    );
  return (
    <form className="password-form danger-form" onSubmit={submit}>
      <p className="danger-note" role="note">
        注销后会删除这个账号的追番书架、观看进度、评分、笔记和草稿，已公开的感想及其互动也会一并消失，无法恢复。需要留存的话，请先在下方「备份与恢复」导出个人备份。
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
  ['allowFollowers', '允许别人关注我', '关闭后不能被新的人关注，已有的关注保留。'],
  ['publicProfile', '公开个人主页', '主页展示在追书架、公开总评和年度观感，只统计公开发布的内容。'],
  [
    'shareRatings',
    '把我的评分计入站内评分',
    '作品页的站内评分只汇总开启此项的用户，人数不足 5 人时不显示分数。',
  ],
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
    <section className="card data-section">
      <h2 className="section-heading">社区与隐私</h2>
      <div className="pref-row">
        <span className="pref-text">
          <strong>新笔记默认可见范围</strong>
          <span className="side-sub">写笔记时仍可单独修改。</span>
        </span>
        <Dropdown<Visibility>
          label="新笔记默认可见范围"
          align="right"
          value={current.defaultVisibility}
          disabled={busy}
          options={visibilityOptions}
          onChange={(v) => void update({ defaultVisibility: v })}
        />
      </div>
      {PREFERENCE_SWITCHES.map(([key, title, hint]) => (
        <div className="pref-row" key={key}>
          <span className="pref-text">
            <strong id={`pref-${key}`}>{title}</strong>
            <span className="side-sub">{hint}</span>
          </span>
          <button
            type="button"
            role="switch"
            className="switch"
            aria-checked={current[key]}
            aria-labelledby={`pref-${key}`}
            disabled={busy}
            onClick={() => void update({ [key]: !current[key] })}
          >
            <span className="switch-thumb" />
          </button>
        </div>
      ))}
      {current.publicProfile && account.user && (
        <a className="link-button pref-link" href={profileUrl(account.user.id)}>
          <ExternalLink size={15} aria-hidden="true" />
          查看我的公开主页
        </a>
      )}
      {error && (
        <p className="filter-error" role="alert">
          {error}
        </p>
      )}
      <div className="following-list">
        <h3>我关注的人</h3>
        {following.error ? (
          <ErrorNotice message={following.error} retry={following.reload} />
        ) : following.loading && !following.data ? (
          <p className="muted-line">正在读取……</p>
        ) : people.length ? (
          <ul>
            {people.map((u) => (
              <li key={u.id}>
                <span className="avatar small" aria-hidden="true">
                  {u.displayName[0]}
                </span>
                <a href={profileUrl(u.id)}>{u.displayName}</a>
                <Button variant="ghost" onClick={() => void unfollow(u)}>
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
      </div>
    </section>
  );
}
