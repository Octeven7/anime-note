import { useEffect, useState, type FormEvent } from 'react';
import { MailCheck } from 'lucide-react';
import {
  login,
  redeemInvite,
  isApiCode,
  newPasswordProblem,
  rateLimitMessage,
  requestPasswordReset,
  requestRegistration,
  EMAIL_SENT_HINT,
} from './lib/api';
import type { EmailStatusState } from './lib/account-email';
import { Button } from './components/ui/button';
import { DangoLogo } from './components/Brand';
import { useAccount } from './components/Account';
import { ErrorNotice } from './components/common';

type Mode = 'login' | 'register' | 'redeem' | 'forgot';

/**
 * 邀请部署的登录页：已有账号登录、邮箱注册（公开注册开启时）、邀请码注册和忘记密码。
 * 地址可带 mode=register|redeem|forgot 和 username（重置密码后预填）。本机模式不会进入这里。
 */
export default function LoginPage({
  query = '',
  email,
  onDone,
}: {
  query?: string;
  email: EmailStatusState;
  onDone: () => void;
}) {
  const account = useAccount();
  const params = new URLSearchParams(query);
  const [mode, setMode] = useState<Mode>(() => {
      const m = params.get('mode');
      return m === 'register' || m === 'redeem' || m === 'forgot' ? m : 'login';
    }),
    [username, setUsername] = useState(params.get('username') || ''),
    [password, setPassword] = useState(''),
    [confirmPassword, setConfirmPassword] = useState(''),
    [confirmError, setConfirmError] = useState(''),
    [displayName, setDisplayName] = useState(''),
    [inviteCode, setInviteCode] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');

  // 开关读到后，把不可用的入口退回登录。
  useEffect(() => {
    if (email.loading || email.error) return;
    if (
      (mode === 'register' && !email.publicRegistrationEnabled) ||
      (mode === 'forgot' && !email.emailEnabled)
    )
      setMode('login');
  }, [email.loading, email.error, email.publicRegistrationEnabled, email.emailEnabled, mode]);

  function switchMode(next: Mode) {
    setMode(next);
    setError('');
    setConfirmError('');
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setConfirmError('');
    if (mode === 'register' || mode === 'forgot') return;
    if (mode === 'redeem') {
      const problem = newPasswordProblem(password);
      if (problem) return setError(problem);
      if (password !== confirmPassword) return setConfirmError('两次输入的密码不一致。');
    }
    setBusy(true);
    try {
      const session =
        mode === 'login'
          ? await login({ username: username.trim(), password })
          : await redeemInvite({
              inviteCode: inviteCode.trim(),
              username: username.trim(),
              displayName: displayName.trim(),
              password,
              confirmPassword,
            });
      account.apply(session);
      onDone();
    } catch (err) {
      if (isApiCode(err, 'PASSWORD_MISMATCH')) {
        setConfirmError('两次输入的密码不一致。');
        return;
      }
      setError(
        isApiCode(err, 'RATE_LIMITED')
          ? rateLimitMessage(err)
          : isApiCode(err, 'VALIDATION_ERROR')
            ? `输入有误：${(err as Error).message}`
            : isApiCode(err, 'INVALID_CREDENTIALS')
              ? '用户名或密码不对。'
              : isApiCode(err, 'INVALID_INVITE')
                ? '邀请码无效、已过期或已被使用，请联系维护者。'
                : isApiCode(err, 'USERNAME_TAKEN')
                  ? '这个用户名已经有人用了，换一个吧。'
                  : (err as Error).message,
      );
    } finally {
      setBusy(false);
    }
  }

  if (account.mode === 'local')
    return (
      <div className="empty">
        <DangoLogo size={56} />
        <h3>本机模式不需要登录</h3>
        <a href="#/catalog">回到找番</a>
      </div>
    );
  if (account.user)
    return (
      <div className="empty">
        <DangoLogo size={56} />
        <h3>已登录为 {account.user.displayName}</h3>
        <a href="#/library">去看我的追番</a>
      </div>
    );

  const open = email.publicRegistrationEnabled;
  const brand = (
    <div className="login-brand">
      <DangoLogo size={64} />
      <h1 className="font-display">团子手记</h1>
      <p className="side-sub">
        {!email.loading && !email.error && (open ? '公开测试 · ' : '邀请制内测 · ')}
        番剧资料可以直接浏览，个人记录需要登录
      </p>
      <a className="link-button" href="#/privacy" target="_blank" rel="noopener noreferrer">隐私说明</a>
      {email.error && <ErrorNotice message="无法读取邮箱服务状态。" retry={email.retry} />}
    </div>
  );
  const tabs = (
    <nav className="segmented login-switch" aria-label="登录方式">
      <button type="button" aria-pressed={mode === 'login'} onClick={() => switchMode('login')}>
        登录
      </button>
      {email.loading ? null : open ? (
        <button
          type="button"
          aria-pressed={mode === 'register'}
          onClick={() => switchMode('register')}
        >
          注册
        </button>
      ) : (
        <button type="button" aria-pressed={mode === 'redeem'} onClick={() => switchMode('redeem')}>
          用邀请码注册
        </button>
      )}
    </nav>
  );

  if (email.loading && (mode === 'register' || mode === 'forgot'))
    return <p role="status">正在读取邮箱服务状态…</p>;
  if (email.error && (mode === 'register' || mode === 'forgot'))
    return <ErrorNotice message="无法读取邮箱服务状态。" retry={email.retry} />;
  if (mode === 'register' || mode === 'forgot')
    return (
      <section className="login-page">
        <div className="card login-card">
          {brand}
          {mode === 'register' && tabs}
          <EmailRequest
            key={mode}
            kind={mode}
            onBack={() => switchMode('login')}
            onInvite={() => switchMode('redeem')}
          />
        </div>
      </section>
    );

  return (
    <section className="login-page">
      <form className="card login-card" onSubmit={submit}>
        {brand}
        {tabs}
        {mode === 'login' && params.get('reset') === '1' && (
          <p className="inline-notice" role="status">
            密码已重置，这个账号在所有设备上的登录都已退出。请用新密码登录。
          </p>
        )}
        {open && mode === 'redeem' && (
          <p className="side-sub login-note">用维护者发的邀请码创建账号，不需要邮箱。</p>
        )}
        {mode === 'redeem' && (
          <label className="login-field drop-in">
            邀请码
            <input
              required
              autoComplete="off"
              value={inviteCode}
              onChange={(e) => setInviteCode(e.target.value)}
            />
          </label>
        )}
        <label className="login-field">
          <span>
            用户名
            {mode === 'redeem' && <span className="side-sub">　3–32 位字母、数字或下划线</span>}
          </span>
          <input
            required
            autoComplete="username"
            pattern="[A-Za-z0-9_]{3,32}"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
          />
        </label>
        {mode === 'redeem' && (
          <label className="login-field drop-in">
            显示名
            <input
              required
              maxLength={40}
              autoComplete="nickname"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
            />
          </label>
        )}
        <label className="login-field">
          密码{mode === 'redeem' && <span className="side-sub">至少 8 个字符</span>}
          <input
            required
            type="password"
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        {mode === 'redeem' && (
          <label className="login-field drop-in">
            确认密码
            <input
              required
              type="password"
              autoComplete="new-password"
              aria-invalid={!!confirmError}
              aria-describedby={confirmError ? 'confirm-password-error' : undefined}
              value={confirmPassword}
              onChange={(e) => {
                setConfirmPassword(e.target.value);
                setConfirmError('');
              }}
            />
            {confirmError && (
              <span id="confirm-password-error" className="filter-error" role="alert">
                {confirmError}
              </span>
            )}
          </label>
        )}
        {mode === 'login' && email.emailEnabled && (
          <button
            type="button"
            className="link-button login-forgot"
            onClick={() => switchMode('forgot')}
          >
            忘记密码？
          </button>
        )}
        {error && (
          <p className="filter-error" role="alert">
            {error}
          </p>
        )}
        <Button type="submit" disabled={busy}>
          {busy ? '请稍候…' : mode === 'login' ? '登录' : '创建账号'}
        </Button>
        {open && mode === 'login' && (
          <button
            type="button"
            className="link-button login-alt"
            onClick={() => switchMode('redeem')}
          >
            有邀请码？用邀请码注册
          </button>
        )}
      </form>
    </section>
  );
}

const RESEND_SECONDS = 60;

/** 注册和找回密码的发信表单。发出后统一提示，不透露邮箱是否已注册或已绑定。 */
function EmailRequest({
  kind,
  onBack,
  onInvite,
}: {
  kind: 'register' | 'forgot';
  onBack: () => void;
  onInvite: () => void;
}) {
  const [address, setAddress] = useState(''),
    [sentTo, setSentTo] = useState(''),
    [until, setUntil] = useState(0),
    [wait, setWait] = useState(0),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  // 按截止时间倒数：后台标签页的计时器会被限速，逐秒递减会越走越慢。
  useEffect(() => {
    if (!until) return;
    const tick = () => {
      const left = Math.ceil((until - Date.now()) / 1000);
      setWait(Math.max(0, left));
      if (left <= 0) setUntil(0);
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [until]);
  const holdFor = (seconds: number) => setUntil(Date.now() + seconds * 1000);

  async function send(e?: FormEvent) {
    e?.preventDefault();
    setError('');
    const value = address.trim();
    setBusy(true);
    try {
      if (kind === 'register') await requestRegistration(value);
      else await requestPasswordReset(value);
      setSentTo(value);
      holdFor(RESEND_SECONDS);
    } catch (err) {
      if (isApiCode(err, 'RATE_LIMITED')) {
        setError(rateLimitMessage(err));
        if (err.retryAfter) holdFor(err.retryAfter);
      } else if (isApiCode(err, 'VALIDATION_ERROR')) setError('请输入有效的邮箱地址。');
      else if (isApiCode(err, 'FEATURE_DISABLED')) setError('这个功能暂时没有开放。');
      else setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const minutes = kind === 'register' ? 30 : 15;
  if (sentTo)
    return (
      <div className="email-sent drop-in" role="status">
        <span className="email-sent-icon" aria-hidden="true">
          <MailCheck size={26} />
        </span>
        <p>
          {kind === 'register' ? '如果这个邮箱可以注册' : '如果这个邮箱绑定了账号'}，我们已向{' '}
          <strong>{sentTo}</strong> 发送一封邮件。打开其中的链接继续，{minutes} 分钟内有效。
        </p>
        <p className="side-sub">{EMAIL_SENT_HINT}</p>
        {error && (
          <p className="filter-error" role="alert">
            {error}
          </p>
        )}
        <div className="email-sent-actions">
          <Button
            type="button"
            variant="outline"
            disabled={busy || wait > 0}
            onClick={() => void send()}
          >
            {wait > 0 ? `${wait} 秒后可重发` : busy ? '请稍候…' : '重新发送'}
          </Button>
          <button
            type="button"
            className="link-button"
            onClick={() => {
              setSentTo('');
              setError('');
            }}
          >
            换一个邮箱
          </button>
        </div>
        <button type="button" className="link-button login-alt" onClick={onBack}>
          返回登录
        </button>
      </div>
    );
  return (
    <form className="email-request" onSubmit={send}>
      <p className="side-sub">
        {kind === 'register'
          ? '先验证邮箱，再在邮件链接里设置用户名和密码。邮箱只用于验证和找回密码，不会公开。'
          : '输入账号绑定的找回邮箱，我们会发一封重置密码的邮件。'}
      </p>
      <label className="login-field">
        邮箱
        <input
          required
          type="email"
          inputMode="email"
          autoComplete="email"
          maxLength={320}
          value={address}
          onChange={(e) => setAddress(e.target.value)}
        />
      </label>
      {error && (
        <p className="filter-error" role="alert">
          {error}
        </p>
      )}
      <Button type="submit" disabled={busy || wait > 0}>
        {busy
          ? '请稍候…'
          : wait > 0
            ? `${wait} 秒后可重试`
            : kind === 'register'
              ? '发送验证邮件'
              : '发送重置邮件'}
      </Button>
      {kind === 'forgot' ? (
        <>
          <p className="side-sub login-note">没有绑定过找回邮箱的旧账号，请联系维护者重置。</p>
          <button type="button" className="link-button login-alt" onClick={onBack}>
            返回登录
          </button>
        </>
      ) : (
        <button type="button" className="link-button login-alt" onClick={onInvite}>
          有邀请码？用邀请码注册
        </button>
      )}
    </form>
  );
}
