import { useState, type FormEvent } from 'react';
import { login, redeemInvite, isApiCode, newPasswordProblem, rateLimitMessage } from './lib/api';
import { Button } from './components/ui/button';
import { DangoLogo } from './components/Brand';
import { useAccount } from './components/Account';

/** 邀请制登录：已有账号登录，或用维护者发的邀请码创建账号。本机模式不会进入这里。 */
export default function LoginPage({ onDone }: { onDone: () => void }) {
  const account = useAccount();
  const [mode, setMode] = useState<'login' | 'redeem'>('login'),
    [username, setUsername] = useState(''),
    [password, setPassword] = useState(''),
    [confirmPassword, setConfirmPassword] = useState(''),
    [confirmError, setConfirmError] = useState(''),
    [displayName, setDisplayName] = useState(''),
    [inviteCode, setInviteCode] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setConfirmError('');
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

  return (
    <section className="login-page">
      <form className="card login-card" onSubmit={submit}>
        <div className="login-brand">
          <DangoLogo size={64} />
          <h1 className="font-display">团子手记</h1>
          <p className="side-sub">邀请制内测 · 番剧资料可以直接浏览，个人记录需要登录</p>
        </div>
        <nav className="segmented login-switch" aria-label="登录方式">
          <button type="button" aria-pressed={mode === 'login'} onClick={() => setMode('login')}>
            登录
          </button>
          <button type="button" aria-pressed={mode === 'redeem'} onClick={() => setMode('redeem')}>
            用邀请码注册
          </button>
        </nav>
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
          用户名
          <input
            required
            autoComplete="username"
            pattern="[A-Za-z0-9_]{3,32}"
            title="3–32 位字母、数字或下划线"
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
        {error && (
          <p className="filter-error" role="alert">
            {error}
          </p>
        )}
        <Button type="submit" disabled={busy}>
          {busy ? '请稍候…' : mode === 'login' ? '登录' : '创建账号'}
        </Button>
      </form>
    </section>
  );
}
