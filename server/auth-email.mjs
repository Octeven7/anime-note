import { createHash, randomBytes } from 'node:crypto';
import { domainToASCII } from 'node:url';
import { createAuthLimiter } from './auth.mjs';
import { InputError } from './catalog.mjs';
import { transaction } from './database.mjs';
import { ServiceError, object } from './personal.mjs';

const minute = 60_000;
const hour = 60 * minute;
const lifetime = { register: 30 * minute, bind: 30 * minute, reset: 15 * minute };
const subjects = {
  register: '验证邮箱并注册团子手记',
  bind: '绑定团子手记找回邮箱',
  reset: '重置团子手记密码',
};
const invalidToken = () => new ServiceError(400, '链接已过期或已使用', 'INVALID_EMAIL_TOKEN');
const emailTaken = () => new ServiceError(409, '这个邮箱无法绑定', 'EMAIL_UNAVAILABLE');
const digest = (value) => createHash('sha256').update(value).digest('hex');

function normalizeEmail(value) {
  const bad = () => new InputError('请输入有效的邮箱地址');
  if (typeof value !== 'string' || value.length > 320) throw bad();
  const parts = value.trim().toLowerCase().split('@');
  if (parts.length !== 2) throw bad();
  const [local, domain] = parts;
  if (
    local.length > 64 ||
    !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local) ||
    local.startsWith('.') ||
    local.endsWith('.') ||
    local.includes('..') ||
    /[\s%/\\?#:\[\]]/.test(domain)
  )
    throw bad();
  const host = domainToASCII(domain);
  if (
    !host.includes('.') ||
    local.length + host.length + 1 > 254 ||
    !host.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
  )
    throw bad();
  return local + '@' + host;
}

export function accountEmailService(
  db,
  auth,
  {
    apiKey = process.env.AUTH_EMAIL_RESEND_API_KEY,
    from = process.env.AUTH_EMAIL_FROM,
    fetchImpl = fetch,
    now = Date.now,
  } = {},
) {
  const { config } = auth;
  const emailEnabled =
    config.mode === 'invite' &&
    !!apiKey?.trim() &&
    typeof from === 'string' &&
    from.includes('@') &&
    !/[\r\n]/.test(from);
  const publicRegistrationEnabled = emailEnabled && !!config.publicSignupEnabled;
  const limiter = createAuthLimiter({ now, accountLimit: 10 });
  const account = db.prepare('SELECT email FROM account_emails WHERE user_id=?');
  const owner = db.prepare('SELECT user_id FROM account_emails WHERE email=?');
  const readChallenge = db.prepare(
    'SELECT * FROM auth_email_challenges WHERE token_hash=? AND purpose=? AND expires_at>?',
  );
  const removeChallenge = db.prepare('DELETE FROM auth_email_challenges WHERE token_hash=?');
  function requireFeature(purpose) {
    if (!emailEnabled || (purpose === 'register' && !publicRegistrationEnabled))
      throw new ServiceError(403, '该账号功能暂未开启', 'FEATURE_DISABLED');
  }
  function challenge(token, purpose) {
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) throw invalidToken();
    const row = readChallenge.get(digest(token), purpose, now());
    if (!row) throw invalidToken();
    return row;
  }
  function cleanup() {
    db.prepare('DELETE FROM auth_email_challenges WHERE expires_at<=?').run(now());
    db.prepare('DELETE FROM auth_email_deliveries WHERE sent_at<=?').run(now() - 24 * hour);
  }
  function issue(purpose, email, userId = null) {
    const token = randomBytes(32).toString('base64url');
    const tokenHash = digest(token);
    const sentAt = now();
    const emailHash = digest(email);
    const reserved = transaction(db, () => {
      cleanup();
      const counts = db
        .prepare(
          `SELECT count(*) AS total, count(*) FILTER (WHERE purpose='register') AS registrations
         FROM auth_email_deliveries WHERE sent_at>?`,
        )
        .get(sentAt - 24 * hour);
      const previous = db
        .prepare(
          'SELECT count(*) AS total,max(sent_at) AS latest FROM auth_email_deliveries WHERE email_hash=? AND sent_at>?',
        )
        .get(emailHash, sentAt - hour);
      if (
        counts.total >= 90 ||
        (purpose === 'register' && counts.registrations >= 50) ||
        previous.total >= 3 ||
        (previous.latest !== null && sentAt - previous.latest < minute)
      )
        return false;
      db.prepare('INSERT INTO auth_email_deliveries VALUES(?,?,?)').run(emailHash, purpose, sentAt);
      db.prepare('INSERT INTO auth_email_challenges VALUES(?,?,?,?,?)').run(
        tokenHash,
        purpose,
        email,
        userId,
        sentAt + lifetime[purpose],
      );
      return true;
    });
    if (!reserved) return;
    const link = new URL('/', config.appOrigin);
    link.hash = '/auth/email?' + new URLSearchParams({ intent: purpose, token });
    void deliver(purpose, email, link.href);
  }
  async function deliver(purpose, email, link) {
    try {
      const reply = await fetchImpl('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + apiKey.trim(), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from,
          to: [email],
          subject: subjects[purpose],
          text: `${subjects[purpose]}\n\n${link}\n\n此链接 ${lifetime[purpose] / minute} 分钟内有效，仅可使用一次。若非本人操作，可忽略本邮件。`,
        }),
        signal: AbortSignal.timeout(8000),
        redirect: 'error',
      });
      if (!reply.ok) {
        await reply.body?.cancel();
        throw new ServiceError(reply.status, '邮件投递未确认');
      }
      await reply.body?.cancel();
    } catch (error) {
      // A timeout may still have delivered the message. Keep its one-time link valid.
      console.warn('Account email delivery unconfirmed', { purpose, status: error.status ?? null });
    }
  }
  function bind(userId, email) {
    if (owner.get(email) || account.get(userId)) throw emailTaken();
    db.prepare('INSERT INTO account_emails VALUES(?,?,?)').run(userId, email, now());
    db.prepare('DELETE FROM auth_email_challenges WHERE email=? OR user_id=?').run(email, userId);
  }
  return {
    status: () => ({ emailEnabled, publicRegistrationEnabled }),
    profile: (userId) => ({ email: account.get(userId)?.email ?? null, emailEnabled }),
    cleanup,
    requestRegistration(input, source = null) {
      requireFeature('register');
      object(input, ['email']);
      const email = normalizeEmail(input.email);
      limiter.take('register:' + email, source);
      if (!owner.get(email)) issue('register', email);
    },
    confirmRegistration(input, oldToken, source = null) {
      requireFeature('register');
      object(input, ['token', 'username', 'displayName', 'password', 'confirmPassword']);
      const { token, ...fields } = input;
      challenge(token, 'register');
      return auth.registerVerified(
        fields,
        oldToken,
        (userId) => {
          bind(userId, challenge(token, 'register').email);
        },
        source,
      );
    },
    async requestBinding(userId, input, revalidate) {
      requireFeature('bind');
      object(input, ['email', 'password']);
      const email = normalizeEmail(input.email);
      limiter.take('bind:' + userId);
      await auth.confirmPassword(userId, input.password);
      revalidate();
      if (account.get(userId))
        throw new ServiceError(409, '此账号已有找回邮箱', 'EMAIL_ALREADY_BOUND');
      if (!owner.get(email)) issue('bind', email, userId);
    },
    confirmBinding(userId, input) {
      requireFeature('bind');
      object(input, ['token']);
      transaction(db, () => {
        const row = challenge(input.token, 'bind');
        if (row.user_id !== userId)
          throw new ServiceError(409, '请登录发起绑定的账号', 'EMAIL_BIND_ACCOUNT_MISMATCH');
        bind(userId, row.email);
      });
      return this.profile(userId);
    },
    requestReset(input, source = null) {
      requireFeature('reset');
      object(input, ['email']);
      const email = normalizeEmail(input.email);
      limiter.take('reset:' + email, source);
      const userId = owner.get(email)?.user_id;
      if (userId) issue('reset', email, userId);
    },
    async confirmReset(input) {
      requireFeature('reset');
      object(input, ['token', 'newPassword', 'confirmNewPassword']);
      const { token, ...fields } = input;
      const { user_id: userId } = challenge(token, 'reset');
      const username = await auth.resetVerified(fields, userId, () => {
        const row = challenge(token, 'reset');
        if (row.user_id !== userId || account.get(userId)?.email !== row.email)
          throw invalidToken();
        removeChallenge.run(row.token_hash);
      });
      return { username, userId };
    },
  };
}
