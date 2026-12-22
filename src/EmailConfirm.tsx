import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { MailCheck } from 'lucide-react';
import {
  confirmEmailBinding,
  confirmPasswordReset,
  confirmRegistration,
  isApiCode,
  logout,
  newPasswordProblem,
  rateLimitMessage,
  type ApiError,
} from './lib/api';
import {
  clearPendingLink,
  EMAIL_INTENTS,
  readPendingLink,
  savePendingLink,
  type EmailStatusState,
  type EmailIntent,
} from './lib/account-email';
import { Button } from './components/ui/button';
import { DangoLogo } from './components/Brand';
import { useAccount } from './components/Account';
import { ErrorNotice } from './components/common';

const TITLES: Record<EmailIntent, string> = {
  register: '设置你的账号',
  bind: '确认找回邮箱',
  reset: '设置新密码',
};

/**
 * 邮件链接落地页：#/auth/email?intent=register|bind|reset&token=…
 * 打开时把令牌移到本标签页的暂存里并清掉地址栏，提交时才通过 POST 正文消耗令牌。
 */
export default function EmailConfirm({
  query,
  navigate,
  status,
}: {
  query: string;
  navigate: (url: string) => void;
  status: EmailStatusState;
}) {
  const params = new URLSearchParams(query);
  const raw = params.get('intent');
  const intent = EMAIL_INTENTS.includes(raw as EmailIntent) ? (raw as EmailIntent) : null;
  const [token] = useState(() => {
    const fromUrl = params.get('token');
    if (intent && fromUrl) {
      savePendingLink(intent, fromUrl);
      return fromUrl;
    }
    return intent ? (readPendingLink(intent)?.token ?? '') : '';
  });
  useEffect(() => {
    // 令牌已暂存，地址栏只留 intent，避免出现在历史记录、截图或分享里。
    if (intent && params.has('token'))
      history.replaceState(history.state, '', `#/auth/email?intent=${intent}`);
  }, []);

  if (!intent || !token)
    return (
      <Shell title="链接不完整">
        <p className="side-sub">没有读到邮件里的确认信息。请直接点邮件中的链接，或重新申请一封。</p>
        <RetryLinks intent={intent} />
      </Shell>
    );
  return (
    <Shell title={TITLES[intent]}>
      {intent === 'register' ? (
        <RegisterForm token={token} navigate={navigate} status={status} />
      ) : intent === 'bind' ? (
        <BindConfirm token={token} navigate={navigate} />
      ) : (
        <ResetForm token={token} navigate={navigate} />
      )}
    </Shell>
  );
}

function Shell({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="login-page">
      <div className="card login-card email-confirm">
        <div className="login-brand">
          <DangoLogo size={56} />
          <h1 className="font-display">{title}</h1>
        </div>
        {children}
      </div>
    </section>
  );
}

function RetryLinks({ intent }: { intent: EmailIntent | null }) {
  return (
    <p className="email-confirm-links">
      {intent === 'bind' ? (
        <a href="#/settings/account">回设置页重新绑定</a>
      ) : intent === 'reset' ? (
        <a href="#/login?mode=forgot">重新发送重置邮件</a>
      ) : (
        <a href="#/login?mode=register">重新发送注册邮件</a>
      )}
      <a href="#/login">去登录</a>
    </p>
  );
}

function expired(intent: EmailIntent) {
  return (
    <div className="email-confirm-expired" role="alert">
      <p className="filter-error">链接已过期或已使用。</p>
      <RetryLinks intent={intent} />
    </div>
  );
}

function commonError(err: unknown) {
  if (isApiCode(err, 'RATE_LIMITED')) return rateLimitMessage(err as ApiError);
  if (isApiCode(err, 'VALIDATION_ERROR')) return `输入有误：${(err as Error).message}`;
  if (isApiCode(err, 'FEATURE_DISABLED')) return '这个功能暂时没有开放。';
  return (err as Error).message;
}

function PasswordFields({
  password,
  confirm,
  setPassword,
  setConfirm,
  passwordError,
  confirmError,
  label = '密码',
}: {
  password: string;
  confirm: string;
  setPassword: (v: string) => void;
  setConfirm: (v: string) => void;
  passwordError: string;
  confirmError: string;
  label?: string;
}) {
  return (
    <>
      <label className="login-field">
        <span>
          {label}
          <span className="side-sub">　至少 8 个字符</span>
        </span>
        <input
          required
          type="password"
          autoComplete="new-password"
          aria-invalid={!!passwordError}
          aria-describedby={passwordError ? 'email-password-error' : undefined}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        {passwordError && (
          <span id="email-password-error" className="filter-error" role="alert">
            {passwordError}
          </span>
        )}
      </label>
      <label className="login-field">
        确认{label}
        <input
          required
          type="password"
          autoComplete="new-password"
          aria-invalid={!!confirmError}
          aria-describedby={confirmError ? 'email-confirm-error' : undefined}
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
        />
        {confirmError && (
          <span id="email-confirm-error" className="filter-error" role="alert">
            {confirmError}
          </span>
        )}
      </label>
    </>
  );
}

function RegisterForm({
  token,
  navigate,
  status,
}: {
  token: string;
  navigate: (url: string) => void;
  status: EmailStatusState;
}) {
  const account = useAccount();
  const [username, setUsername] = useState(''),
    [displayName, setDisplayName] = useState(''),
    [password, setPassword] = useState(''),
    [confirm, setConfirm] = useState(''),
    [errors, setErrors] = useState<{ username?: string; password?: string; confirm?: string }>({}),
    [error, setError] = useState(''),
    [gone, setGone] = useState(false),
    [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setErrors({});
    setError('');
    const problem = newPasswordProblem(password);
    if (problem) return setErrors({ password: problem });
    if (password !== confirm) return setErrors({ confirm: '两次输入的密码不一致。' });
    setBusy(true);
    try {
      const session = await confirmRegistration({
        token,
        username: username.trim(),
        ...(displayName.trim() ? { displayName: displayName.trim() } : {}),
        password,
        confirmPassword: confirm,
      });
      clearPendingLink(token);
      account.apply(session);
      // 新账号没有首登记录，进入页面后会自动弹出使用引导。
      navigate('/library');
    } catch (err) {
      if (isApiCode(err, 'INVALID_EMAIL_TOKEN')) {
        clearPendingLink(token);
        setGone(true);
      } else if (isApiCode(err, 'USERNAME_TAKEN'))
        setErrors({ username: '这个用户名已经有人用了，换一个再提交，链接仍然有效。' });
      else if (isApiCode(err, 'PASSWORD_MISMATCH'))
        setErrors({ confirm: '两次输入的密码不一致。' });
      else setError(commonError(err));
    } finally {
      setBusy(false);
    }
  }

  if (gone) return expired('register');
  if (account.status === 'error')
    return <ErrorNotice message={account.error} retry={account.refresh} />;
  if (status.loading) return <p role="status">正在读取注册状态…</p>;
  if (status.error)
    return <ErrorNotice message="无法读取注册状态，请重试。" retry={status.retry} />;
  if (!status.publicRegistrationEnabled)
    return (
      <>
        <p className="side-sub">公开注册暂时关闭了。有邀请码的话，可以在登录页用邀请码注册。</p>
        <RetryLinks intent={null} />
      </>
    );
  return (
    <form className="email-confirm-form" onSubmit={submit}>
      <p className="side-sub email-confirm-lead">
        <MailCheck size={18} aria-hidden="true" />
        设置登录用的用户名和密码，提交后即可验证邮箱并创建账号。
      </p>
      {account.user && (
        <p className="inline-notice">
          当前登录的是 {account.user.displayName}，创建新账号后会切换到新账号。
        </p>
      )}
      <label className="login-field">
        <span>
          用户名<span className="side-sub">　登录时使用，3–32 位字母、数字或下划线</span>
        </span>
        <input
          required
          autoComplete="username"
          pattern="[A-Za-z0-9_]{3,32}"
          title="3–32 位字母、数字或下划线"
          aria-invalid={!!errors.username}
          aria-describedby={errors.username ? 'email-username-error' : undefined}
          value={username}
          onChange={(e) => {
            setUsername(e.target.value);
            setErrors((x) => ({ ...x, username: undefined }));
          }}
        />
        {errors.username && (
          <span id="email-username-error" className="filter-error" role="alert">
            {errors.username}
          </span>
        )}
      </label>
      <label className="login-field">
        <span>
          显示名<span className="side-sub">　可不填，默认用用户名</span>
        </span>
        <input
          maxLength={40}
          autoComplete="nickname"
          value={displayName}
          onChange={(e) => setDisplayName(e.target.value)}
        />
      </label>
      <PasswordFields
        password={password}
        confirm={confirm}
        setPassword={(v) => {
          setPassword(v);
          setErrors((x) => ({ ...x, password: undefined }));
        }}
        setConfirm={(v) => {
          setConfirm(v);
          setErrors((x) => ({ ...x, confirm: undefined }));
        }}
        passwordError={errors.password || ''}
        confirmError={errors.confirm || ''}
      />
      {error && (
        <p className="filter-error" role="alert">
          {error}
        </p>
      )}
      <Button type="submit" disabled={busy}>
        {busy ? '请稍候…' : '创建账号'}
      </Button>
    </form>
  );
}

function BindConfirm({ token, navigate }: { token: string; navigate: (url: string) => void }) {
  const account = useAccount();
  const [bound, setBound] = useState(''),
    [error, setError] = useState(''),
    [wrongAccount, setWrongAccount] = useState(false),
    [gone, setGone] = useState(false),
    [busy, setBusy] = useState(false);

  async function confirm() {
    setError('');
    setBusy(true);
    try {
      const result = await confirmEmailBinding(account.accountId, token);
      clearPendingLink(token);
      setBound(result.email || '');
    } catch (err) {
      if (isApiCode(err, 'INVALID_EMAIL_TOKEN')) {
        clearPendingLink(token);
        setGone(true);
      } else if (isApiCode(err, 'EMAIL_BIND_ACCOUNT_MISMATCH')) setWrongAccount(true);
      else if (isApiCode(err, 'EMAIL_ALREADY_BOUND')) {
        clearPendingLink(token);
        setError('这个账号已经绑定了找回邮箱。');
      } else if (isApiCode(err, 'EMAIL_UNAVAILABLE')) {
        clearPendingLink(token);
        setError('这个邮箱已经绑定在其他账号上，无法再绑定。');
      } else if (isApiCode(err, 'AUTH_REQUIRED') || isApiCode(err, 'ACCOUNT_CHANGED'))
        account.refresh();
      else setError(commonError(err));
    } finally {
      setBusy(false);
    }
  }

  async function switchAccount() {
    setBusy(true);
    setError('');
    try {
      account.apply(await logout(account.accountId));
      navigate('/login?next=email');
    } catch (err) {
      setError(commonError(err));
    } finally {
      setBusy(false);
    }
  }

  if (account.status === 'checking') return <p className="side-sub">正在确认登录状态…</p>;
  if (account.status === 'error')
    return <ErrorNotice message={account.error} retry={account.refresh} />;
  if (bound)
    return (
      <div className="email-confirm-done" role="status">
        <p>
          已绑定 <strong>{bound}</strong>。忘记密码时，可以用它在登录页找回。
        </p>
        <Button type="button" onClick={() => navigate('/settings/account')}>
          回到账号设置
        </Button>
      </div>
    );
  if (gone) return expired('bind');
  if (wrongAccount)
    return (
      <>
        <p role="alert">
          当前登录的是 @{account.user?.username}。请切换到发起绑定的账号，这封邮件仍可使用。
        </p>
        {error && <ErrorNotice message={error} />}
        <Button disabled={busy} onClick={() => void switchAccount()}>
          退出当前账号并继续登录
        </Button>
      </>
    );
  if (!account.user)
    return (
      <>
        <p className="side-sub">
          请先登录发起绑定的账号。登录后会自动回到这里，链接 30 分钟内有效。
        </p>
        <Button type="button" onClick={() => navigate('/login?next=email')}>
          登录后继续
        </Button>
      </>
    );
  return (
    <>
      <p className="side-sub">
        把邮件里的邮箱绑定到 <strong>{account.user.displayName}</strong>（@
        {account.user.username}），以后可以用它找回密码。
      </p>
      {error && (
        <p className="filter-error" role="alert">
          {error}
        </p>
      )}
      <Button type="button" disabled={busy} onClick={() => void confirm()}>
        {busy ? '请稍候…' : '确认绑定'}
      </Button>
    </>
  );
}

function ResetForm({ token, navigate }: { token: string; navigate: (url: string) => void }) {
  const account = useAccount();
  const [password, setPassword] = useState(''),
    [confirm, setConfirm] = useState(''),
    [errors, setErrors] = useState<{ password?: string; confirm?: string }>({}),
    [error, setError] = useState(''),
    [gone, setGone] = useState(false),
    [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setErrors({});
    setError('');
    const problem = newPasswordProblem(password);
    if (problem) return setErrors({ password: problem });
    if (password !== confirm) return setErrors({ confirm: '两次输入的新密码不一致。' });
    setBusy(true);
    try {
      const result = await confirmPasswordReset({
        token,
        newPassword: password,
        confirmNewPassword: confirm,
      });
      clearPendingLink(token);
      // 直接去登录页并预填用户名。若重置的正是当前登录账号，服务端已清掉会话；
      // 刷新登录状态会让整个应用重新挂载，所以结果放在地址里，而不是本页状态里。
      navigate('/login?' + new URLSearchParams({ username: result.username, reset: '1' }));
      account.refresh();
    } catch (err) {
      if (isApiCode(err, 'INVALID_EMAIL_TOKEN')) {
        clearPendingLink(token);
        setGone(true);
      } else if (isApiCode(err, 'PASSWORD_MISMATCH'))
        setErrors({ confirm: '两次输入的新密码不一致。' });
      else setError(commonError(err));
    } finally {
      setBusy(false);
    }
  }

  if (gone) return expired('reset');
  return (
    <form className="email-confirm-form" onSubmit={submit}>
      <p className="side-sub">链接 15 分钟内有效。设置后，这个账号在所有设备上都需要重新登录。</p>
      <PasswordFields
        label="新密码"
        password={password}
        confirm={confirm}
        setPassword={(v) => {
          setPassword(v);
          setErrors((x) => ({ ...x, password: undefined }));
        }}
        setConfirm={(v) => {
          setConfirm(v);
          setErrors((x) => ({ ...x, confirm: undefined }));
        }}
        passwordError={errors.password || ''}
        confirmError={errors.confirm || ''}
      />
      {error && (
        <p className="filter-error" role="alert">
          {error}
        </p>
      )}
      <Button type="submit" disabled={busy}>
        {busy ? '请稍候…' : '保存新密码'}
      </Button>
    </form>
  );
}
