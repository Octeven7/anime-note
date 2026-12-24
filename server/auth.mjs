import {
  createHash,
  randomBytes,
  randomUUID,
  scrypt as scryptCallback,
  timingSafeEqual,
} from 'node:crypto';
import { isIP } from 'node:net';
import { promisify } from 'node:util';
import { transaction } from './database.mjs';
import { InputError } from './catalog.mjs';
import { LOCAL_USER_ID, ServiceError, object } from './personal.mjs';

const scrypt = promisify(scryptCallback);
const DAY_MS = 24 * 60 * 60 * 1000;
export const SESSION_TTL_MS = 7 * DAY_MS;
export const INVITE_TTL_MS = 7 * DAY_MS;
export const KDF_VERSION = 1;
export const KDF_DEFAULTS = Object.freeze({
  N: 2 ** 17,
  r: 8,
  p: 1,
  maxmem: 256 * 1024 * 1024,
});
const HASH_BYTES = 32;
const INVITE_BYTES = 32;
const SESSION_BYTES = 32;
const DUMMY_SALT = Buffer.from('8f15d0e1b9b04f8ca7d254c8e7a40e32', 'hex');
const DUMMY_HASH = Buffer.alloc(HASH_BYTES, 0xa5);
const INVALID_CREDENTIALS = () => new ServiceError(401, '用户名或密码错误', 'INVALID_CREDENTIALS');
const rateLimited = (retryAfter) =>
  new ServiceError(429, '请求过于频繁，请稍后再试', 'RATE_LIMITED', {
    retryAfter: Math.max(1, Math.ceil(retryAfter / 1000)),
  });

const digest = (value) => createHash('sha256').update(value).digest('hex');
const token = (bytes) => randomBytes(bytes).toString('base64url');
const nowIso = (date) => date.toISOString();

export function normalizeUsername(value) {
  if (typeof value !== 'string') throw new InputError('用户名格式错误');
  const username = value.trim();
  if (!/^[A-Za-z0-9_]{3,32}$/.test(username))
    throw new InputError('用户名须为 3–32 位 ASCII 字母、数字或下划线');
  return username.toLowerCase();
}

export function validateDisplayName(value) {
  if (typeof value !== 'string') throw new InputError('显示名格式错误');
  const displayName = value.trim();
  const points = [...displayName].length;
  if (points < 1 || points > 40) throw new InputError('显示名须为 1–40 个字符');
  return displayName;
}

export function validateNewPassword(value, minLength = 8) {
  if (typeof value !== 'string') throw new InputError('密码格式错误');
  if ([...value].length < minLength) throw new InputError(`密码至少需要 ${minLength} 个字符`);
  if (Buffer.byteLength(value, 'utf8') > 512) throw new InputError('密码最多 512 字节');
  return value;
}

function validatePasswordConfirmation(password, confirmation) {
  validateNewPassword(password);
  if (typeof confirmation !== 'string' || !confirmation) throw new InputError('请输入确认密码');
  if (password !== confirmation)
    throw new ServiceError(400, '两次输入的密码不一致', 'PASSWORD_MISMATCH');
  return password;
}

export function validateLoginPassword(value) {
  if (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > 512)
    throw new InputError('密码格式错误');
  return value;
}

function normalizedKdf(options = {}) {
  return {
    version: KDF_VERSION,
    N: options.N ?? KDF_DEFAULTS.N,
    r: options.r ?? KDF_DEFAULTS.r,
    p: options.p ?? KDF_DEFAULTS.p,
    maxmem: options.maxmem ?? KDF_DEFAULTS.maxmem,
  };
}

export async function derivePassword(password, salt, options = {}) {
  const params = normalizedKdf(options);
  return scrypt(Buffer.from(password, 'utf8'), salt, HASH_BYTES, {
    N: params.N,
    r: params.r,
    p: params.p,
    maxmem: params.maxmem,
  });
}

export async function hashPassword(password, options = {}) {
  const params = normalizedKdf(options);
  const salt = randomBytes(16);
  const hash = await derivePassword(password, salt, params);
  return {
    passwordHash: hash.toString('hex'),
    passwordSalt: salt.toString('hex'),
    kdfVersion: params.version,
    kdfN: params.N,
    kdfR: params.r,
    kdfP: params.p,
  };
}

async function verifyPassword(password, credential) {
  if (Number(credential.kdf_version) !== KDF_VERSION) return false;
  if (
    !Number.isInteger(Number(credential.kdf_n)) ||
    !Number.isInteger(Number(credential.kdf_r)) ||
    !Number.isInteger(Number(credential.kdf_p))
  )
    return false;
  let expected;
  try {
    expected = Buffer.from(credential.password_hash, 'hex');
  } catch {
    return false;
  }
  if (expected.length !== HASH_BYTES) return false;
  const actual = await derivePassword(password, Buffer.from(credential.password_salt, 'hex'), {
    N: Number(credential.kdf_n),
    r: Number(credential.kdf_r),
    p: Number(credential.kdf_p),
  });
  return timingSafeEqual(expected, actual);
}

async function consumeEquivalentWork(password, options) {
  const actual = await derivePassword(password, DUMMY_SALT, options);
  return timingSafeEqual(DUMMY_HASH, actual);
}

const LOOPBACK = /^(?:127\.|::1$)/;

/**
 * 请求来源，只用于限流。API 只监听回环地址，Caddy 会把真实客户端写在
 * X-Forwarded-For 的最后一项；更靠前的内容可由客户端伪造，不采用。
 */
export function requestSource(req) {
  const plain = (value) => value.trim().replace(/^::ffff:(?=\d+\.)/i, '');
  const peer = plain(req.socket?.remoteAddress ?? '');
  const forwarded = plain(
    String(req.headers['x-forwarded-for'] ?? '')
      .split(',')
      .at(-1),
  );
  const address = LOOPBACK.test(peer) && isIP(forwarded) ? forwarded : peer;
  if (isIP(address) !== 6) return address || 'unknown';
  // 一个 IPv6 用户通常拥有整段 /64，按段计数。
  const [head, tail] = address.toLowerCase().split('%')[0].split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const gap = tail === undefined ? 0 : Math.max(0, 8 - left.length - right.length);
  return [...left, ...Array(gap).fill('0'), ...right]
    .slice(0, 4)
    .map((part) => parseInt(part, 16).toString(16))
    .join(':');
}

/**
 * 带来源时，同一来源、同一来源对同一账号、同一账号的全部来源各有上限，
 * 不设全站上限，避免一个来源让所有人无法登录。不带来源时只按 key 计数。
 */
export function createAuthLimiter({
  now = Date.now,
  windowMs = 60_000,
  accountLimit = 5,
  sourceLimit = 30,
  sharedLimit = 60,
  maxKeys = 5000,
} = {}) {
  const buckets = new Map();
  function bucket(key) {
    const current = buckets.get(key);
    if (current && current.resetAt > now()) return current;
    const next = { count: 0, resetAt: now() + windowMs };
    buckets.delete(key);
    buckets.set(key, next);
    if (buckets.size > maxKeys) buckets.delete(buckets.keys().next().value);
    return next;
  }
  return {
    take(key, source) {
      const limits = source
        ? [
            ['source:' + source, sourceLimit],
            [key + '|' + source, accountLimit],
            [key, sharedLimit],
          ]
        : [[key, accountLimit]];
      // 前一层已超限就不再计入后一层，被拒的请求不会占用账号的共用额度。
      for (const [name, limit] of limits) {
        const item = bucket(name);
        if (item.count >= limit) throw rateLimited(item.resetAt - now());
        item.count++;
      }
    },
    reset(key, source) {
      buckets.delete(source ? key + '|' + source : key);
    },
    size: () => buckets.size,
  };
}

export function createKdfGate({ maxConcurrent = 2, maxQueue = 16, windowMs = 60_000 } = {}) {
  let active = 0;
  const waiting = [];
  const release = () => {
    active = Math.max(0, active - 1);
    const next = waiting.shift();
    if (next) {
      active++;
      next();
    }
  };
  return {
    async run(fn) {
      if (active >= maxConcurrent) {
        if (waiting.length >= maxQueue) throw rateLimited(windowMs);
        await new Promise((resolve, reject) => {
          const entry = () => resolve();
          waiting.push(entry);
        });
      } else active++;
      try {
        return await fn();
      } finally {
        release();
      }
    },
    active: () => active,
    waiting: () => waiting.length,
  };
}

export function parseCookies(header) {
  const result = new Map();
  if (typeof header !== 'string') return result;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 1) continue;
    const name = part.slice(0, index).trim();
    if (!name || result.has(name)) continue;
    const value = part.slice(index + 1).trim();
    try {
      result.set(name, decodeURIComponent(value));
    } catch {
      result.set(name, value);
    }
  }
  return result;
}

export function requestSessionToken(req, config) {
  return parseCookies(req.headers.cookie).get(config.sessionCookieName) || null;
}

export function sessionCookie(tokenValue, config) {
  const parts = [
    `${config.sessionCookieName}=${encodeURIComponent(tokenValue)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${config.sessionMaxAge ?? SESSION_TTL_MS / 1000}`,
  ];
  if (config.secureCookies) parts.push('Secure');
  return parts.join('; ');
}

export function clearedSessionCookie(config) {
  const parts = [
    `${config.sessionCookieName}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
  ];
  if (config.secureCookies) parts.push('Secure');
  return parts.join('; ');
}

function publicUser(row) {
  return {
    id: row.id ?? row.user_id,
    username: row.username ?? null,
    displayName: row.display_name ?? row.displayName,
    role: row.role ?? 'member',
  };
}

function localUserFromDb(db) {
  const row = db.prepare('SELECT id,display_name,role FROM users WHERE id=?').get(LOCAL_USER_ID);
  if (!row) throw new Error('The local profile is missing');
  return publicUser(row);
}

export function cleanupAuthRecords(db, { now = new Date() } = {}) {
  const current = nowIso(now);
  const old = nowIso(new Date(now.getTime() - 30 * DAY_MS));
  const sessions = db
    .prepare(
      'DELETE FROM auth_sessions WHERE expires_at<=? OR (revoked_at IS NOT NULL AND revoked_at<=?)',
    )
    .run(current, old);
  const invites = db
    .prepare(
      `DELETE FROM invite_codes
       WHERE (used_at IS NULL AND revoked_at IS NULL AND expires_at<=?)
          OR (revoked_at IS NOT NULL AND revoked_at<=?)
          OR (used_at IS NOT NULL AND used_at<=?)`,
    )
    .run(current, old, old);
  return { sessions: Number(sessions.changes), invites: Number(invites.changes) };
}

export function createAuthService(
  db,
  {
    config,
    kdfOptions = KDF_DEFAULTS,
    kdfMaxConcurrent = 2,
    kdfMaxQueue = 16,
    limiter = createAuthLimiter(),
    gate = createKdfGate({ maxConcurrent: kdfMaxConcurrent, maxQueue: kdfMaxQueue }),
    now = () => new Date(),
  } = {},
) {
  if (!config) throw new Error('Auth config is required');
  const sessionRecord = (tokenValue) => {
    if (!tokenValue) return null;
    const current = nowIso(now());
    const row = db
      .prepare(
        `SELECT s.id AS session_id,s.user_id,s.expires_at,s.revoked_at,u.display_name,u.role,c.username
         FROM auth_sessions s JOIN users u ON u.id=s.user_id
         LEFT JOIN account_credentials c ON c.user_id=u.id
         WHERE s.token_hash=?`,
      )
      .get(digest(tokenValue));
    if (!row?.username || row.revoked_at || row.expires_at <= current) return null;
    return { sessionId: row.session_id, token: tokenValue, user: publicUser(row) };
  };
  function sessionFromRequest(req) {
    if (config.mode !== 'invite') return null;
    return sessionRecord(requestSessionToken(req, config));
  }
  const sessionResponse = (req) => {
    if (config.mode === 'local') return { mode: 'local', user: localUserFromDb(db) };
    return { mode: 'invite', user: sessionFromRequest(req)?.user ?? null };
  };
  function requireAdmin(req) {
    if (config.mode === 'local') return { mode: 'local', user: localUserFromDb(db) };
    const session = sessionFromRequest(req);
    if (!session) throw new ServiceError(401, '需要先登录', 'AUTH_REQUIRED');
    if (session.user.role !== 'admin') throw new ServiceError(403, '需要管理员权限', 'FORBIDDEN');
    return session;
  }
  function revokeToken(tokenValue, at = nowIso(now())) {
    if (!tokenValue) return;
    db.prepare(
      'UPDATE auth_sessions SET revoked_at=? WHERE token_hash=? AND revoked_at IS NULL',
    ).run(at, digest(tokenValue));
  }
  function insertSession(userId, tokenValue, createdAt) {
    const created = createdAt ?? now();
    const expires = new Date(created.getTime() + SESSION_TTL_MS);
    db.prepare(
      'INSERT INTO auth_sessions(id,user_id,token_hash,created_at,expires_at) VALUES(?,?,?,?,?)',
    ).run(`sess_${randomUUID()}`, userId, digest(tokenValue), nowIso(created), nowIso(expires));
  }
  function assertInviteMode() {
    if (config.mode !== 'invite')
      throw new ServiceError(403, '本机模式不需要登录', 'FEATURE_DISABLED');
  }
  async function login(input, oldToken = null, source = null) {
    assertInviteMode();
    object(input, ['username', 'password']);
    const username = normalizeUsername(input.username);
    const password = validateLoginPassword(input.password);
    const limitKey = 'login:' + username;
    limiter.take(limitKey, source);
    const credential = db
      .prepare(
        `SELECT c.*,u.id,u.display_name,u.role FROM account_credentials c
         JOIN users u ON u.id=c.user_id WHERE c.username=?`,
      )
      .get(username);
    const valid = await gate.run(() =>
      credential
        ? verifyPassword(password, credential)
        : consumeEquivalentWork(password, kdfOptions),
    );
    if (!valid || !credential) throw INVALID_CREDENTIALS();
    const tokenValue = token(SESSION_BYTES);
    const created = now();
    transaction(db, () => {
      // An in-flight verification must not issue a session after a password change.
      const current = db
        .prepare('SELECT password_salt FROM account_credentials WHERE user_id=?')
        .get(credential.user_id);
      if (current?.password_salt !== credential.password_salt) throw INVALID_CREDENTIALS();
      revokeToken(oldToken, nowIso(created));
      insertSession(credential.user_id, tokenValue, created);
    });
    limiter.reset(limitKey, source);
    return { user: publicUser(credential), token: tokenValue };
  }
  async function redeem(input, oldToken = null, source = null) {
    assertInviteMode();
    object(input, ['inviteCode', 'username', 'displayName', 'password', 'confirmPassword']);
    if (typeof input.inviteCode !== 'string' || !input.inviteCode.trim())
      throw new InputError('邀请码格式错误');
    const inviteCode = input.inviteCode.trim();
    if (inviteCode.length > 200) throw new InputError('邀请码格式错误');
    const username = normalizeUsername(input.username);
    const displayName = validateDisplayName(input.displayName);
    const password = validatePasswordConfirmation(input.password, input.confirmPassword);
    const limitKey = 'redeem:' + username;
    limiter.take(limitKey, source);
    const inviteHash = digest(inviteCode);
    const available = db
      .prepare(
        `SELECT id FROM invite_codes WHERE code_hash=? AND used_at IS NULL
         AND revoked_at IS NULL AND expires_at>?`,
      )
      .get(inviteHash, nowIso(now()));
    if (!available) throw new ServiceError(400, '邀请码无效、已过期或已使用', 'INVALID_INVITE');
    const createdAccount = await createMember(
      username,
      displayName,
      password,
      oldToken,
      (userId, created) => {
        const result = db
          .prepare(
            `UPDATE invite_codes SET used_at=?,used_by=? WHERE id=? AND used_at IS NULL
         AND revoked_at IS NULL AND expires_at>?`,
          )
          .run(created, userId, available.id, created);
        if (Number(result.changes) !== 1)
          throw new ServiceError(400, '邀请码无效、已过期或已使用', 'INVALID_INVITE');
      },
    );
    limiter.reset(limitKey, source);
    return createdAccount;
  }

  async function registerVerified(input, oldToken, bindVerifiedEmail, source = null) {
    assertInviteMode();
    object(input, ['username', 'displayName', 'password', 'confirmPassword']);
    const username = normalizeUsername(input.username);
    const displayName = validateDisplayName(input.displayName ?? username);
    const password = validatePasswordConfirmation(input.password, input.confirmPassword);
    const limitKey = 'register:' + username;
    limiter.take(limitKey, source);
    const account = await createMember(
      username,
      displayName,
      password,
      oldToken,
      bindVerifiedEmail,
    );
    limiter.reset(limitKey, source);
    return account;
  }

  async function createMember(username, displayName, password, oldToken, complete) {
    if (db.prepare('SELECT 1 FROM account_credentials WHERE username=?').get(username))
      throw new ServiceError(409, '用户名已被使用', 'USERNAME_TAKEN');
    const hashed = await gate.run(() => hashPassword(password, kdfOptions));
    const userId = `user_${randomUUID()}`;
    const tokenValue = token(SESSION_BYTES);
    const created = now();
    try {
      transaction(db, () => {
        db.prepare("INSERT INTO users(id,display_name,created_at,role) VALUES(?,?,?,'member')").run(
          userId,
          displayName,
          nowIso(created),
        );
        db.prepare(
          `INSERT INTO account_credentials(user_id,username,password_hash,password_salt,
           kdf_version,kdf_n,kdf_r,kdf_p,created_at) VALUES(?,?,?,?,?,?,?,?,?)`,
        ).run(
          userId,
          username,
          hashed.passwordHash,
          hashed.passwordSalt,
          hashed.kdfVersion,
          hashed.kdfN,
          hashed.kdfR,
          hashed.kdfP,
          nowIso(created),
        );
        complete(userId, nowIso(created));
        revokeToken(oldToken, nowIso(created));
        insertSession(userId, tokenValue, created);
      });
    } catch (error) {
      if (/UNIQUE constraint failed: account_credentials\.username/i.test(error.message))
        throw new ServiceError(409, '用户名已被使用', 'USERNAME_TAKEN');
      throw error;
    }
    return {
      user: publicUser({ id: userId, username, display_name: displayName, role: 'member' }),
      token: tokenValue,
    };
  }

  function logout(expectedUserId, tokenValue = null) {
    const session = tokenValue ? sessionRecord(tokenValue) : null;
    if (!session) return { alreadySignedOut: true, user: null };
    if (!expectedUserId) throw new ServiceError(400, '缺少当前用户标识', 'EXPECTED_USER_REQUIRED');
    if (expectedUserId !== session.user.id)
      throw new ServiceError(409, '账号已切换，请重新检查会话', 'ACCOUNT_CHANGED');
    transaction(db, () => revokeToken(tokenValue, nowIso(now())));
    return { alreadySignedOut: false, user: null };
  }
  async function confirmPassword(userId, input) {
    const password = validateLoginPassword(input);
    const key = 'confirm:' + userId;
    limiter.take(key);
    const credential = db.prepare('SELECT * FROM account_credentials WHERE user_id=?').get(userId);
    if (!credential || !(await gate.run(() => verifyPassword(password, credential))))
      throw INVALID_CREDENTIALS();
    limiter.reset(key);
  }
  async function changePassword(input, tokenValue) {
    assertInviteMode();
    const session = sessionRecord(tokenValue);
    if (!session) throw new ServiceError(401, '需要先登录', 'AUTH_REQUIRED');
    object(input, ['oldPassword', 'newPassword', 'confirmNewPassword']);
    if (!input.oldPassword) throw new InputError('请输入旧密码');
    const oldPassword = validateLoginPassword(input.oldPassword);
    const newPassword = validatePasswordConfirmation(input.newPassword, input.confirmNewPassword);
    const userId = session.user.id;
    const key = 'change-password:' + userId;
    limiter.take(key);
    const credential = db.prepare('SELECT * FROM account_credentials WHERE user_id=?').get(userId);
    const hashed = await gate.run(async () => {
      if (!credential || !(await verifyPassword(oldPassword, credential)))
        throw new ServiceError(401, '旧密码错误', 'INVALID_OLD_PASSWORD');
      return hashPassword(newPassword, kdfOptions);
    });
    const replacementToken = token(SESSION_BYTES);
    transaction(db, () => {
      if (!sessionRecord(tokenValue)) throw new ServiceError(401, '需要先登录', 'AUTH_REQUIRED');
      if (!replacePassword(userId, credential.password_salt, hashed))
        throw new ServiceError(401, '需要先登录', 'AUTH_REQUIRED');
      const created = now();
      insertSession(userId, replacementToken, created);
    });
    limiter.reset(key);
    return replacementToken;
  }
  function replacePassword(userId, previousSalt, hashed) {
    const updated = db
      .prepare(
        `UPDATE account_credentials SET password_hash=?,password_salt=?,
       kdf_version=?,kdf_n=?,kdf_r=?,kdf_p=? WHERE user_id=? AND password_salt=?`,
      )
      .run(
        hashed.passwordHash,
        hashed.passwordSalt,
        hashed.kdfVersion,
        hashed.kdfN,
        hashed.kdfR,
        hashed.kdfP,
        userId,
        previousSalt,
      );
    if (!updated.changes) return false;
    db.prepare('UPDATE auth_sessions SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL').run(
      nowIso(now()),
      userId,
    );
    return true;
  }

  async function resetVerified(input, userId, consume) {
    assertInviteMode();
    object(input, ['newPassword', 'confirmNewPassword']);
    const password = validatePasswordConfirmation(input.newPassword, input.confirmNewPassword);
    const key = 'reset:' + userId;
    limiter.take(key);
    const credential = db
      .prepare('SELECT username,password_salt FROM account_credentials WHERE user_id=?')
      .get(userId);
    const hashed = await gate.run(() => hashPassword(password, kdfOptions));
    transaction(db, () => {
      consume();
      if (!credential || !replacePassword(userId, credential.password_salt, hashed))
        throw new ServiceError(400, '链接已过期或已使用', 'INVALID_EMAIL_TOKEN');
    });
    limiter.reset(key);
    return credential.username;
  }

  return {
    config,
    sessionFromRequest,
    sessionRecord,
    sessionResponse,
    requireAdmin,
    login,
    redeem,
    registerVerified,
    resetVerified,
    logout,
    confirmPassword,
    changePassword,
    cookieFor: (tokenValue) => sessionCookie(tokenValue, config),
    clearCookie: () => clearedSessionCookie(config),
    cleanup: (options) => cleanupAuthRecords(db, options),
  };
}

export function createAdminAccount(
  db,
  { username, displayName, password, now = new Date(), kdfOptions = KDF_DEFAULTS },
) {
  const normalized = normalizeUsername(username);
  const name = validateDisplayName(displayName);
  validateNewPassword(password, 15);
  if (db.prepare('SELECT 1 FROM account_credentials WHERE username=?').get(normalized))
    throw new ServiceError(409, '用户名已被使用', 'USERNAME_TAKEN');
  return hashPassword(password, kdfOptions).then((hashed) => {
    const userId = `user_${randomUUID()}`;
    try {
      transaction(db, () => {
        db.prepare("INSERT INTO users(id,display_name,created_at,role) VALUES(?,?,?,'admin')").run(
          userId,
          name,
          nowIso(now),
        );
        db.prepare(
          `INSERT INTO account_credentials(user_id,username,password_hash,password_salt,
           kdf_version,kdf_n,kdf_r,kdf_p,created_at) VALUES(?,?,?,?,?,?,?,?,?)`,
        ).run(
          userId,
          normalized,
          hashed.passwordHash,
          hashed.passwordSalt,
          hashed.kdfVersion,
          hashed.kdfN,
          hashed.kdfR,
          hashed.kdfP,
          nowIso(now),
        );
      });
    } catch (error) {
      if (/UNIQUE constraint failed: account_credentials\.username/i.test(error.message))
        throw new ServiceError(409, '用户名已被使用', 'USERNAME_TAKEN');
      throw error;
    }
    return publicUser({
      id: userId,
      username: normalized,
      display_name: name,
      role: 'admin',
    });
  });
}

export function issueInvite(db, { days = 7, now = new Date(), code = null } = {}) {
  if (!Number.isInteger(days) || days < 1 || days > 365)
    throw new InputError('邀请码有效天数须为 1–365');
  const plaintext = code ?? token(INVITE_BYTES);
  const id = `invite_${randomUUID()}`;
  const expiresAt = new Date(now.getTime() + days * DAY_MS).toISOString();
  db.prepare('INSERT INTO invite_codes(id,code_hash,created_at,expires_at) VALUES(?,?,?,?)').run(
    id,
    digest(plaintext),
    nowIso(now),
    expiresAt,
  );
  return { id, code: plaintext, expiresAt };
}

export function revokeInvite(db, { id = null, code = null, now = new Date() } = {}) {
  let result;
  if (id)
    result = db
      .prepare('UPDATE invite_codes SET revoked_at=? WHERE id=? AND revoked_at IS NULL')
      .run(nowIso(now), id);
  else if (code)
    result = db
      .prepare('UPDATE invite_codes SET revoked_at=? WHERE code_hash=? AND revoked_at IS NULL')
      .run(nowIso(now), digest(code.trim()));
  else throw new InputError('请提供邀请码或邀请码 ID');
  if (Number(result.changes) !== 1) throw new InputError('邀请码不存在或已撤销');
  return { revoked: true };
}

export function listInvites(db, page = 1, at = new Date()) {
  if (!Number.isInteger(page) || page < 1 || page > 100000) throw new InputError('无效页码');
  const limit = 30;
  const rows = db
    .prepare(
      `SELECT id,created_at,expires_at,used_at,revoked_at FROM invite_codes
    ORDER BY created_at DESC,rowid DESC LIMIT ? OFFSET ?`,
    )
    .all(limit + 1, (page - 1) * limit);
  const now = nowIso(at);
  return {
    page,
    hasNext: rows.length > limit,
    items: rows.slice(0, limit).map(({ id, created_at, expires_at, used_at, revoked_at }) => ({
      id,
      createdAt: created_at,
      expiresAt: expires_at,
      usedAt: used_at,
      revokedAt: revoked_at,
      status: used_at ? 'used' : revoked_at ? 'revoked' : expires_at <= now ? 'expired' : 'active',
    })),
  };
}

export function revokeUnusedInvite(db, id, now = new Date()) {
  const at = nowIso(now);
  const result = db
    .prepare(
      `UPDATE invite_codes SET revoked_at=? WHERE id=?
    AND revoked_at IS NULL AND used_at IS NULL AND expires_at>?`,
    )
    .run(at, id, at);
  if (!result.changes) throw new ServiceError(409, '邀请码已无法撤销，请刷新列表');
  return { revoked: true };
}

export function resolveUser(db, reference) {
  if (typeof reference !== 'string' || !reference.trim()) throw new InputError('请指定目标用户');
  const value = reference.trim();
  if (value === LOCAL_USER_ID) {
    const row = db.prepare('SELECT id,display_name,role FROM users WHERE id=?').get(value);
    if (row) return publicUser(row);
  }
  const direct = db.prepare('SELECT id,display_name,role FROM users WHERE id=?').get(value);
  if (direct) return publicUser(direct);
  let username;
  try {
    username = normalizeUsername(value);
  } catch {
    throw new InputError('目标用户不存在');
  }
  const row = db
    .prepare(
      `SELECT u.id,u.display_name,u.role,c.username FROM users u
       JOIN account_credentials c ON c.user_id=u.id WHERE c.username=?`,
    )
    .get(username);
  if (!row) throw new InputError('目标用户不存在');
  return publicUser(row);
}

export function revokeUserSessions(db, reference, { now = new Date() } = {}) {
  const user = resolveUser(db, reference);
  const result = db
    .prepare('UPDATE auth_sessions SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL')
    .run(nowIso(now), user.id);
  return { user, revoked: Number(result.changes) };
}

export function findInviteByCode(db, code) {
  if (typeof code !== 'string' || !code.trim()) return null;
  return (
    db
      .prepare(
        `SELECT id,created_at,expires_at,used_at,used_by,revoked_at FROM invite_codes
         WHERE code_hash=?`,
      )
      .get(digest(code.trim())) ?? null
  );
}
