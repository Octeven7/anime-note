import { transaction } from './database.mjs';
import { createServer } from 'node:http';
import { importCompanion, companionImages, companionBatchBytes } from './companion.mjs';
import { desktopService } from './desktop.mjs';
import {
  searchCatalog,
  searchCompanionCatalog,
  listCatalogTags,
  getSubject,
  storeBundle,
  InputError,
} from './catalog.mjs';
import { UpstreamError } from './bangumi.mjs';
import { bangumiImportService } from './bangumi-import.mjs';
import { bangumiCallbackPath, bangumiConnectionService } from './bangumi-connection.mjs';
import {
  ServiceError,
  LOCAL_USER_ID,
  object,
  createNote,
  noteMarksWatched,
  getNote,
  saveDraft,
  publishNote,
  mutateNote,
  noteHistory,
  listNotes,
  listTrash,
  listCollections,
  annualStats,
  notebookSummary,
  publicImpressions,
  progress,
  setCollection,
  setEpisode,
  quickRecordEpisode,
  ratingHistory,
  addRating,
} from './personal.mjs';
import { restoreUpload } from './restore.mjs';
import { watchlistRoute, watchlistService } from './watchlists.mjs';
import { WatchlistError } from './watchlist-common.mjs';
import { restoreParts } from './restore-parts.mjs';
import { autoBackup } from './auto-backup.mjs';
import { calendarService } from './calendar.mjs';
import { posterService, posterTiming } from './posters.mjs';
import { refreshDetail, refreshSections } from './detail-refresh.mjs';
import { completeRuntimeConfig, hostIsAllowed, originIsAllowed } from './config.mjs';
import {
  createAuthService,
  requestSessionToken,
  requestSource,
  issueInvite,
  listInvites,
  revokeUnusedInvite,
} from './auth.mjs';
import { shareCardData } from './share-card.mjs';
import { accountEmailService } from './auth-email.mjs';
import * as community from './community.mjs';

import { monitor, avatarPng, restrict } from './operations.mjs';
import { series, overrideSeries } from './series.mjs';
import * as seriesAdmin from './series-admin.mjs';
import * as handbooks from './handbooks.mjs';
import * as searchTerms from './search-terms.mjs';
import * as messages from './messages.mjs';
const MAX_BODY = 4096;
const AUTH_BODY = 16 * 1024;
const AUTH_ERROR_CODES = new Set([
  'VALIDATION_ERROR',
  'INVALID_INVITE',
  'INVALID_CREDENTIALS',
  'INVALID_OLD_PASSWORD',
  'PASSWORD_MISMATCH',
  'AUTH_REQUIRED',
  'EXPECTED_USER_REQUIRED',
  'ACCOUNT_CHANGED',
  'ORIGIN_FORBIDDEN',
  'FORBIDDEN',
  'FEATURE_DISABLED',
  'NOT_FOUND',
  'USERNAME_TAKEN',
  'INVALID_EMAIL_TOKEN',
  'EMAIL_BIND_ACCOUNT_MISMATCH',
  'EMAIL_ALREADY_BOUND',
  'EMAIL_UNAVAILABLE',
  'RATE_LIMITED',
  'HOST_FORBIDDEN',
  'IMPORT_PREVIEW_STALE',
  'BGM_USER_MISSING',
  'BGM_PAGE_MISSING',
  'BGM_LINK_MISSING',
  'BGM_THROTTLED',
  'BGM_AUTH_BUSY',
  'BGM_BINDING_CHANGED',
  'BGM_REAUTH_REQUIRED',
  'BGM_READ_TIMEOUT',
  'BGM_READ_NETWORK',
  'BGM_READ_INVALID',
  'BGM_READ_UPSTREAM',
  'BGM_LINK_REQUIRED',
  'BGM_SOURCE_INVALID',
  'IMPORT_BUSY',
  'IMPORT_CAPACITY',
  'EPISODE_ALREADY_WATCHED',
]);

// Ordinary JSON must arrive within 15 seconds. A capture batch or backup can be
// 13-17 MB, which takes over a minute on a slow uplink.
const BODY_TIMEOUT = 15_000;
export const LARGE_BODY_TIMEOUT = 5 * 60_000;
export async function readJson(
  req,
  limit = 512 * 1024,
  timeout = limit > 1024 * 1024 ? LARGE_BODY_TIMEOUT : BODY_TIMEOUT,
) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json')
    throw new InputError('需要 application/json');
  const chunks = [];
  let bytes = 0;
  const iterator = req.iterator({ destroyOnReturn: false });
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new ServiceError(408, '上传超时，请检查网络后重试', 'REQUEST_TIMEOUT')),
      timeout,
    );
  });
  try {
    while (true) {
      const next = iterator.next();
      next.catch(() => {});
      const { done, value: chunk } = await Promise.race([next, late]);
      if (done) break;
      bytes += chunk.length;
      if (bytes > limit) {
        req.resume();
        throw new ServiceError(413, '请求体过大', 'PAYLOAD_TOO_LARGE');
      }
      chunks.push(chunk);
    }
  } finally {
    clearTimeout(timer);
  }
  try {
    return JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)) || '{}',
    );
  } catch {
    throw new InputError('无效 JSON 或 UTF-8');
  }
}

function errorCode(error) {
  if (error instanceof WatchlistError) return error.code;
  if (error instanceof ServiceError && error.code === 'WL_DAILY_PENDING') return error.code;
  if (error?.code && AUTH_ERROR_CODES.has(error.code)) return error.code;
  if (error instanceof InputError) return 'VALIDATION_ERROR';
  if (error instanceof ServiceError && error.status === 404) return 'NOT_FOUND';
  return null;
}

export function createApp({
  db,
  client,
  port = 3001,
  posterOptions,
  backupDirectory,
  config,
  authOptions,
  bangumiOptions,
  watchlistOptions,
  emailOptions,
  releaseNotes,
}) {
  const runtime = completeRuntimeConfig(config);
  const watchlists = watchlistService(db, watchlistOptions);
  const desktop = desktopService(db, runtime.mode);
  const ops = runtime.mode === 'invite' ? monitor(db) : null;
  const auth = createAuthService(db, { ...authOptions, config: runtime });
  const accountEmail = accountEmailService(db, auth, emailOptions);
  const communityEnabled = runtime.mode === 'invite' && runtime.communityEnabled;
  function requireCommunity() {
    if (!communityEnabled)
      throw new ServiceError(403, '邀请制内测暂未开启社区功能', 'FEATURE_DISABLED');
  }
  const backups =
    runtime.mode === 'local'
      ? autoBackup(db, {
          directory: backupDirectory,
          canExport: watchlists.handle(null, { op: 'capabilities' }).canExport === true,
        })
      : null;
  const inFlight = new Map();
  const calendar = calendarService(db, client);
  const bangumiConnection = bangumiConnectionService(db, {
    ...bangumiOptions,
    onWatched: ops?.onWatched,
    onDelivery: ops?.onDelivery,
    origin: runtime.appOrigin,
  });
  const parts = restoreParts();
  const bangumiImport = bangumiImportService(db, client, bangumiConnection);
  const poster = posterService(db, posterOptions);
  try {
    messages.syncReleaseNotes(db, releaseNotes ?? messages.loadReleaseNotes());
  } catch (error) {
    console.error(`Release notes skipped: ${error.message}`);
  }
  let cleanupTimer, watchlistTimer;
  const send = (res, status, data, headers = {}) => {
    if (status >= 400) {
      if (data?.code === 'AUTH_REQUIRED')
        res.operationCode = requestSessionToken(res.req, runtime)
          ? 'SESSION_INVALID'
          : 'SESSION_MISSING';
      res.operationCode ??= AUTH_ERROR_CODES.has(data?.code)
        ? data.code
        : {
            413: 'PAYLOAD_TOO_LARGE',
            405: 'METHOD_NOT_ALLOWED',
            500: 'INTERNAL_ERROR',
            502: 'UPSTREAM_ERROR',
          }[status];
      if (Number.isInteger(data?.upstreamStatus)) res.operationUpstream = data.upstreamStatus;
    }
    for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(JSON.stringify(data));
  };
  const authError = (res, code) => {
    const errors = {
      AUTH_REQUIRED: '需要先登录',
      EXPECTED_USER_REQUIRED: '缺少当前用户标识',
      ACCOUNT_CHANGED: '账号已切换，请重新检查会话',
      ORIGIN_FORBIDDEN: '不允许的请求来源',
      FORBIDDEN: '需要管理员权限',
      FEATURE_DISABLED: '该功能在内测期间暂不可用',
    };
    send(
      res,
      code === 'FORBIDDEN' || code === 'ORIGIN_FORBIDDEN' || code === 'FEATURE_DISABLED'
        ? 403
        : code === 'ACCOUNT_CHANGED'
          ? 409
          : code === 'EXPECTED_USER_REQUIRED'
            ? 400
            : 401,
      {
        error: errors[code],
        code,
      },
    );
  };
  function personalContext(req, res) {
    if (runtime.mode === 'local') return { userId: LOCAL_USER_ID, mode: 'local', token: null };
    const session = auth.sessionFromRequest(req);
    if (!session) {
      authError(res, 'AUTH_REQUIRED');
      return null;
    }
    const expected = req.headers['x-expected-user-id'];
    if (typeof expected !== 'string' || !expected)
      throw new ServiceError(400, '缺少当前用户标识', 'EXPECTED_USER_REQUIRED');
    if (expected !== session.user.id)
      throw new ServiceError(409, '账号已切换，请重新检查会话', 'ACCOUNT_CHANGED');
    return {
      userId: session.user.id,
      mode: 'invite',
      token: requestSessionToken(req, runtime),
      sessionId: session.sessionId,
    };
  }
  function revalidatePersonal(req, context) {
    if (context.mode === 'local') return;
    const session = auth.sessionFromRequest(req);
    if (!session) throw new ServiceError(401, '需要先登录', 'AUTH_REQUIRED');
    if (session.user.id !== context.userId)
      throw new ServiceError(409, '账号已切换，请重新检查会话', 'ACCOUNT_CHANGED');
  }
  async function readPersonalJson(req, context, limit = 512 * 1024) {
    const body = await readJson(req, limit);
    revalidatePersonal(req, context);
    return body;
  }
  function requireAdmin(req, res) {
    if (runtime.mode === 'local') return { user: null };
    try {
      return auth.requireAdmin(req);
    } catch (error) {
      if (error.code === 'AUTH_REQUIRED') {
        authError(res, 'AUTH_REQUIRED');
        return null;
      }
      if (error.code === 'FORBIDDEN') {
        authError(res, 'FORBIDDEN');
        return null;
      }
      throw error;
    }
  }
  function revalidateAdmin(req) {
    if (runtime.mode === 'local') return;
    auth.requireAdmin(req);
  }
  async function readAdminJson(req, res, limit = MAX_BODY) {
    const admin = requireAdmin(req, res);
    if (!admin) return null;
    const body = await readJson(req, limit);
    revalidateAdmin(req);
    return body;
  }
  function calendarContext(req, url, res) {
    if (runtime.mode === 'local') return { userId: LOCAL_USER_ID, mode: 'local' };
    const following = url.searchParams.get('following') === 'true';
    const expected = req.headers['x-expected-user-id'];
    let session = null;
    if (typeof expected === 'string' && expected) {
      session = auth.sessionFromRequest(req);
      if (!session) {
        authError(res, 'AUTH_REQUIRED');
        return null;
      }
      if (expected !== session.user.id)
        throw new ServiceError(409, '账号已切换，请重新检查会话', 'ACCOUNT_CHANGED');
    } else if (following) {
      session = auth.sessionFromRequest(req);
      if (!session) {
        authError(res, 'AUTH_REQUIRED');
        return null;
      }
      throw new ServiceError(400, '缺少当前用户标识', 'EXPECTED_USER_REQUIRED');
    }
    if (url.searchParams.get('refresh') === 'true')
      throw new ServiceError(403, '邀请模式不支持通过放送表强制刷新', 'FEATURE_DISABLED');
    return { userId: session?.user.id ?? null, mode: 'invite' };
  }

  const server = createServer(
    // Node only has one whole-request limit, checked every 30 seconds. It used to cut
    // slow capture uploads at random; readJson now enforces the limit per route.
    { requestTimeout: LARGE_BODY_TIMEOUT + 30_000, headersTimeout: 10000 },
    async (req, res) => {
      try {
        const host = req.headers.host;
        const localPort = req.socket.localPort;
        if (!hostIsAllowed(runtime, host, localPort)) {
          send(res, 403, { error: '不允许的主机', code: 'HOST_FORBIDDEN' });
          return;
        }
        const webPort = Number(process.env.WEB_PORT || 5173);
        if (
          runtime.mode === 'local' &&
          req.headers.origin &&
          ![
            `http://127.0.0.1:${webPort}`,
            `http://localhost:${webPort}`,
            `http://127.0.0.1:${localPort}`,
          ].includes(req.headers.origin)
        ) {
          send(res, 403, { error: '不允许的请求来源', code: 'ORIGIN_FORBIDDEN' });
          return;
        }
        if (
          runtime.mode === 'invite' &&
          ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) &&
          !originIsAllowed(runtime, req.headers.origin)
        ) {
          send(res, 403, { error: '不允许的请求来源', code: 'ORIGIN_FORBIDDEN' });
          return;
        }
        const url = new URL(req.url, `http://${host}`);
        const identify = ops?.observe(req, res, url.pathname);
        const device = url.pathname.match(
          /^\/api\/desktop\/(start|state|upload|status|disconnect)$/,
        );
        if (device && req.method === 'POST') {
          res.setHeader('Cache-Control', 'no-store');
          if (
            device[1] === 'upload' &&
            !desktop.request('state', req.headers.authorization, {}).connected
          )
            throw new ServiceError(401, '请先连接客户端');
          const body = await readJson(req, device[1] === 'upload' ? companionBatchBytes : 4096);
          send(res, 200, desktop.request(device[1], req.headers.authorization, body));
          return;
        }
        const avatar = url.pathname.match(/^\/api\/avatars\/([a-zA-Z0-9_-]+)$/);
        if (avatar && req.method === 'GET') {
          const data = db
            .prepare('SELECT png FROM avatars WHERE user_id=? AND hidden=0')
            .get(avatar[1]);
          res.writeHead(data ? 200 : 204, {
            'Content-Type': 'image/png',
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
          });
          res.end(data?.png);
          return;
        }
        if (req.method === 'GET' && url.pathname === bangumiCallbackPath) {
          const session = auth.sessionFromRequest(req);
          const token = requestSessionToken(req, runtime);
          let code = 'BGM_AUTH_NO_SESSION';
          try {
            if (session && token) {
              await bangumiConnection.callback(
                session.user.id,
                token,
                url.searchParams,
                () => revalidatePersonal(req, { mode: runtime.mode, userId: session.user.id }),
                (stage, verified) => {
                  code = stage;
                  // Only attribute callbacks that matched the initiating account and session.
                  if (verified) identify?.(session.user.id);
                },
              );
              bangumiImport.invalidateBinding(session.user.id);
              code = 'BGM_AUTH_CONNECTED';
            }
          } catch {
            // The provider's error, query and response may contain sensitive values.
          }
          res.operationCode = code;
          const connected = code === 'BGM_AUTH_CONNECTED';
          const outcome = connected
            ? 'connected'
            : code === 'BGM_AUTH_NO_SESSION'
              ? 'failed'
              : 'failed&reason=' + code;
          res.writeHead(303, {
            Location: `/#/settings?bangumi=${outcome}`,
            'Cache-Control': 'no-store',
            'Referrer-Policy': 'no-referrer',
          });
          res.end();
          return;
        }
        if (url.pathname === '/api/auth/session') {
          if (req.method !== 'GET') {
            send(res, 405, { error: '请求方法不允许', code: 'METHOD_NOT_ALLOWED' });
            return;
          }
          const payload = auth.sessionResponse(req);
          if (payload.user) identify?.(payload.user.id);
          send(res, 200, payload);
          return;
        }
        if (req.method === 'GET' && url.pathname === '/api/auth/email/status') {
          send(res, 200, accountEmail.status());
          return;
        }
        const publicEmail = url.pathname.match(
          /^\/api\/auth\/(register|password-reset)\/(request|confirm)$/,
        );
        if (publicEmail) {
          if (req.method !== 'POST') {
            send(res, 405, { error: '请求方法不允许', code: 'METHOD_NOT_ALLOWED' });
            return;
          }
          const [, flow, action] = publicEmail;
          const body = await readJson(req, AUTH_BODY);
          if (action === 'request') {
            if (flow === 'register')
              await accountEmail.requestRegistration(body, requestSource(req));
            else await accountEmail.requestReset(body, requestSource(req));
            send(res, 202, { accepted: true });
          } else if (flow === 'register') {
            const result = await accountEmail.confirmRegistration(
              body,
              requestSessionToken(req, runtime),
              requestSource(req),
            );
            res.setHeader('Set-Cookie', auth.cookieFor(result.token));
            send(res, 201, { mode: 'invite', user: result.user });
          } else {
            const previous = auth.sessionFromRequest(req)?.user.id;
            const { username, userId } = await accountEmail.confirmReset(body);
            if (previous === userId) res.setHeader('Set-Cookie', auth.clearCookie());
            send(res, 200, { changed: true, username });
          }
          return;
        }
        if (url.pathname === '/api/auth/redeem' || url.pathname === '/api/auth/login') {
          if (req.method !== 'POST') {
            send(res, 405, { error: '请求方法不允许', code: 'METHOD_NOT_ALLOWED' });
            return;
          }
          if (runtime.mode !== 'invite') {
            send(res, 403, { error: '本机模式不需要登录', code: 'FEATURE_DISABLED' });
            return;
          }
          const body = await readJson(req, AUTH_BODY);
          const oldToken = requestSessionToken(req, runtime);
          const result =
            url.pathname === '/api/auth/redeem'
              ? await auth.redeem(body, oldToken, requestSource(req))
              : await auth.login(body, oldToken, requestSource(req));
          res.setHeader('Set-Cookie', auth.cookieFor(result.token));
          send(res, url.pathname === '/api/auth/redeem' ? 201 : 200, {
            mode: 'invite',
            user: result.user,
          });
          return;
        }
        if (url.pathname === '/api/auth/logout') {
          if (req.method !== 'POST') {
            send(res, 405, { error: '请求方法不允许', code: 'METHOD_NOT_ALLOWED' });
            return;
          }
          const body = await readJson(req, AUTH_BODY);
          object(body, []);
          if (runtime.mode === 'local') {
            const payload = auth.sessionResponse(req);
            if (payload.user) identify?.(payload.user.id);
            send(res, 200, payload);
            return;
          }
          const expected = req.headers['x-expected-user-id'];
          const token = requestSessionToken(req, runtime);
          const result = auth.logout(
            typeof expected === 'string' && expected ? expected : null,
            token,
          );
          if (!result.alreadySignedOut) res.setHeader('Set-Cookie', auth.clearCookie());
          send(res, 200, { mode: 'invite', user: null });
          return;
        }
        if (req.method === 'GET' && url.pathname === '/api/posters/diagnostics') {
          if (!requireAdmin(req, res)) return;
          send(res, 200, poster.diagnostics());
          return;
        }
        if (req.method === 'POST' && url.pathname === '/api/posters/prefetch') {
          const body = await readAdminJson(req, res);
          if (!body) return;
          object(body, ['ids']);
          if (
            !Array.isArray(body.ids) ||
            body.ids.length > 25 ||
            body.ids.some((id) => !Number.isSafeInteger(id) || id < 1)
          )
            throw new InputError('海报预取需要最多25个作品编号');
          void Promise.allSettled(
            [...new Set(body.ids)].slice(0, 4).map((id) => poster(id, { priority: false })),
          );
          send(res, 202, { queued: true });
          return;
        }
        const posterMatch = url.pathname.match(/^\/api\/posters\/([1-9]\d{0,9})$/);
        if (req.method === 'GET' && posterMatch) {
          try {
            const controller = new AbortController();
            res.once('close', () => {
              if (!res.writableEnded) controller.abort();
            });
            const image = await poster(Number(posterMatch[1]), { signal: controller.signal });
            if (!image) {
              send(res, 404, { error: '海报不存在', code: 'NOT_FOUND' });
              return;
            }
            res.writeHead(req.headers['if-none-match'] === image.etag ? 304 : 200, {
              'Content-Type': image.type,
              'Cache-Control': 'public, max-age=86400, stale-while-revalidate=604800',
              'X-Content-Type-Options': 'nosniff',
              'X-Poster-Cache': image.cache,
              ETag: image.etag,
              'Server-Timing': posterTiming(image.timing),
            });
            res.end(
              req.headers['if-none-match'] === image.etag
                ? undefined
                : Buffer.from(image.base64, 'base64'),
            );
          } catch (error) {
            if (res.destroyed) return;
            if (error.retryAfter) res.setHeader('Retry-After', String(error.retryAfter));
            res.setHeader('X-Poster-Status', error.code || 'network_error');
            res.setHeader('Server-Timing', posterTiming(error.timing));
            send(res, error.status === 499 ? 503 : error.status || 502, {
              error: '海报暂不可用',
              code: error.code || 'network_error',
            });
          }
          return;
        }
        if (req.method === 'GET' && url.pathname === '/api/calendar') {
          const context = calendarContext(req, url, res);
          if (!context) return;
          send(res, 200, await calendar(url.searchParams, { userId: context.userId }));
          return;
        }
        if (req.method === 'POST' && url.pathname === '/api/calendar/refresh') {
          const body = await readAdminJson(req, res);
          if (!body) return;
          object(body, []);
          await calendar(new URLSearchParams({ refresh: 'true' }), { userId: null });
          send(res, 200, { refreshed: true });
          return;
        }
        const meRoute = url.pathname === '/api/me' || url.pathname.startsWith('/api/me/');
        let me = null;
        if (meRoute) {
          me = personalContext(req, res);
          if (!me) return;
        }
        if (me) identify?.(me.userId);
        const listRoute = me && watchlistRoute(req.method, url.pathname);
        if (listRoute) {
          const large = ['preview', 'watchlists'].includes(listRoute.op);
          const body =
            req.method === 'GET'
              ? undefined
              : await readPersonalJson(req, me, large ? 17 * 1024 * 1024 : 512 * 1024);
          const result = watchlists.handle(me, listRoute, body, () => revalidatePersonal(req, me));
          send(res, listRoute.op === 'create' ? 201 : 200, result);
          return;
        }
        if (req.method === 'POST' && url.pathname === '/api/me/desktop/approve') {
          const body = await readPersonalJson(req, me, 1024);
          send(
            res,
            200,
            desktop.approve(me.userId, auth.sessionFromRequest(req)?.sessionId ?? null, body),
          );
          return;
        }
        if (url.pathname === '/api/me/avatar' && req.method === 'POST') {
          const body = await readPersonalJson(req, me, 70000);
          object(body, ['rgb']);
          if (body.rgb === null) db.prepare('DELETE FROM avatars WHERE user_id=?').run(me.userId);
          else {
            const png = avatarPng(body.rgb);
            if (!png) throw new InputError('头像格式有误');
            db.prepare('INSERT OR REPLACE INTO avatars(user_id,png,updated) VALUES(?,?,?)').run(
              me.userId,
              png,
              Date.now(),
            );
          }
          send(res, 200, { ok: true });
          return;
        }
        if (url.pathname === '/api/me/series-feedback' && req.method === 'POST') {
          const body = await readPersonalJson(req, me, 12 * 1024);
          send(res, 201, seriesAdmin.feedback(db, me.userId, body));
          return;
        }
        const book = url.pathname.match(/^\/api\/me\/admin\/handbooks(?:\/([a-z0-9-]+))?$/);
        if (book) {
          if (!requireAdmin(req, res)) return;
          const key = book[1];
          if (req.method === 'GET') {
            const at = url.searchParams.get('version');
            send(
              res,
              200,
              key
                ? handbooks.readBook(db, key, at === null ? undefined : Number(at))
                : handbooks.books(db),
            );
          } else if (key && req.method === 'PUT') {
            const body = await readPersonalJson(req, me, 256 * 1024);
            revalidateAdmin(req);
            send(res, 200, handbooks.saveBook(db, key, body));
          } else send(res, 405, { error: '请求方法不允许' });
          return;
        }
        const searchTerm = url.pathname.match(
          /^\/api\/me\/admin\/search-terms(?:\/(preview|[1-9]\d{0,9}))?$/,
        );
        if (searchTerm) {
          if (!requireAdmin(req, res)) return;
          const target = searchTerm[1];
          if (req.method === 'GET' && !target) send(res, 200, searchTerms.listTerms(db));
          else if (req.method === 'GET' && target === 'preview')
            send(res, 200, searchTerms.previewTerm(db, url.searchParams));
          else if (req.method === 'PUT' && !target) {
            const body = await readPersonalJson(req, me, 16 * 1024);
            revalidateAdmin(req);
            send(res, 200, searchTerms.saveTerm(db, body));
          } else if (req.method === 'DELETE' && target && target !== 'preview') {
            const body = await readPersonalJson(req, me, MAX_BODY);
            revalidateAdmin(req);
            send(res, 200, searchTerms.deleteTerm(db, Number(target), body));
          } else send(res, 405, { error: '请求方法不允许' });
          return;
        }
        const seriesTool = url.pathname.match(
          /^\/api\/me\/admin\/series\/(search|guides|feedback)$/,
        );
        if (seriesTool) {
          if (!requireAdmin(req, res)) return;
          const action = seriesTool[1];
          if (req.method === 'GET' && action === 'search')
            send(res, 200, seriesAdmin.searchWorks(db, url.searchParams.get('q')));
          else if (req.method === 'GET' && action === 'guides')
            send(res, 200, seriesAdmin.directory(db));
          else if (req.method === 'GET' && action === 'feedback')
            send(res, 200, seriesAdmin.inbox(db, url.searchParams));
          else if (req.method === 'PUT' && action !== 'search') {
            const body = await readPersonalJson(req, me, 256 * 1024);
            revalidateAdmin(req);
            send(
              res,
              200,
              action === 'guides'
                ? seriesAdmin.saveGuide(db, body)
                : seriesAdmin.resolveFeedback(db, body),
            );
          } else send(res, 405, { error: '请求方法不允许' });
          return;
        }
        const adminSeries = url.pathname.match(
          /^\/api\/me\/admin\/series\/(subject_[a-f0-9-]+)(?:\/(subject_[a-f0-9-]+))?$/,
        );
        if (adminSeries) {
          if (!requireAdmin(req, res)) return;
          const [, id, target] = adminSeries;
          if (req.method === 'GET' && !target) {
            const data = series(db, id, { admin: true });
            data.guides = data.guides.map((g) => seriesAdmin.editable(db, g));
            send(res, 200, data);
          } else if (req.method === 'PUT' && target) {
            const body = await readPersonalJson(req, me, MAX_BODY);
            revalidateAdmin(req);
            send(res, 200, overrideSeries(db, id, target, body));
          } else send(res, 405, { error: '请求方法不允许' });
          return;
        }
        if (url.pathname === '/api/me/admin/dashboard') {
          if (!ops) throw new ServiceError(403, '仅管理员可用', 'FORBIDDEN');
          if (!requireAdmin(req, res)) return;
          if (req.method === 'GET') {
            const page = (k) =>
              Math.min(100000, Math.max(0, parseInt(url.searchParams.get(k), 10) || 0));
            send(res, 200, ops.dashboard(page('page'), page('log'), url.searchParams.get('tag')));
            return;
          }
          if (req.method === 'POST') {
            const body = await readPersonalJson(req, me, MAX_BODY);
            revalidateAdmin(req);
            object(body, ['id', 'kind', 'actor']);
            if (!restrict(db, body)) throw new ServiceError(409, '内容已变更，请刷新', 'CONFLICT');
            send(res, 200, { ok: true });
            return;
          }
        }
        const adminInvite = url.pathname.match(
          /^\/api\/me\/admin\/invites(?:\/(invite_[A-Za-z0-9-]+))?$/,
        );
        if (adminInvite) {
          if (runtime.mode !== 'invite')
            throw new ServiceError(403, '仅邀请制站点可以管理邀请码', 'FEATURE_DISABLED');
          if (!requireAdmin(req, res)) return;
          const inviteId = adminInvite[1];
          if (req.method === 'GET' && !inviteId) {
            send(res, 200, listInvites(db, Number(url.searchParams.get('page') ?? 1)));
            return;
          }
          if (req.method === 'POST' && !inviteId) {
            const input = await readPersonalJson(req, me, MAX_BODY);
            revalidateAdmin(req);
            object(input, ['days']);
            send(res, 201, issueInvite(db, { days: input.days }));
            return;
          }
          if (req.method === 'DELETE' && inviteId) {
            const input = await readPersonalJson(req, me, MAX_BODY);
            revalidateAdmin(req);
            object(input, []);
            send(res, 200, revokeUnusedInvite(db, inviteId));
            return;
          }
        }
        if (url.pathname === '/api/me/announcements') {
          if (req.method === 'GET') {
            send(res, 200, messages.announcements(db, me.userId));
            return;
          }
          if (req.method === 'PUT') {
            const body = await readPersonalJson(req, me, MAX_BODY);
            send(res, 200, messages.markAnnouncements(db, me.userId, body));
            return;
          }
        }
        if (url.pathname === '/api/me/feedback') {
          if (runtime.mode === 'local')
            throw new ServiceError(
              403,
              '本机模式无法提交反馈，请在正式站登录后提交',
              'FEATURE_DISABLED',
            );
          if (req.method === 'GET') {
            send(res, 200, messages.myFeedback(db, me.userId));
            return;
          }
          if (req.method === 'POST') {
            const body = await readPersonalJson(req, me, 16 * 1024);
            if (body?.kind === 'report') {
              requireCommunity();
              send(res, 201, messages.reportContent(db, me.userId, body));
            } else {
              send(
                res,
                201,
                messages.submitFeedback(db, me.userId, body, {
                  userAgent: req.headers['user-agent'],
                }),
              );
            }
            return;
          }
        }
        const adminMessage = url.pathname.match(
          /^\/api\/me\/admin\/(announcements|feedback)(?:\/((?:ann|fb)_[a-f0-9-]{36}|release-v\d+\.\d+\.\d+))?$/,
        );
        if (adminMessage) {
          if (!requireAdmin(req, res)) return;
          const [, resource, itemId] = adminMessage;
          if (req.method === 'GET' && !itemId) {
            send(
              res,
              200,
              resource === 'feedback'
                ? messages.adminFeedback(db, url.searchParams, communityEnabled)
                : messages.adminAnnouncements(db),
            );
            return;
          }
          if (req.method === 'POST' && !itemId && resource === 'announcements') {
            const body = await readPersonalJson(req, me, 64 * 1024);
            revalidateAdmin(req);
            send(res, 201, messages.createAnnouncement(db, body));
            return;
          }
          if (req.method === 'PUT' && itemId) {
            const body = await readPersonalJson(req, me, 64 * 1024);
            revalidateAdmin(req);
            send(
              res,
              200,
              resource === 'feedback'
                ? messages.updateFeedback(db, itemId, body)
                : messages.updateAnnouncement(db, itemId, body),
            );
            return;
          }
          if (req.method === 'DELETE' && itemId && resource === 'announcements') {
            const body = await readPersonalJson(req, me, MAX_BODY);
            revalidateAdmin(req);
            object(body, []);
            send(res, 200, messages.deleteAnnouncement(db, itemId));
            return;
          }
        }
        if (req.method === 'POST' && url.pathname === '/api/me/share-card') {
          if (!runtime.shareCardsEnabled)
            throw new ServiceError(403, '分享卡片暂未开放', 'FEATURE_DISABLED');
          const body = await readPersonalJson(req, me, MAX_BODY);
          send(
            res,
            200,
            shareCardData(db, me.userId, body, runtime.appOrigin ?? 'https://dangonote.com'),
          );
          return;
        }
        const quickEpisode = url.pathname.match(
          /^\/api\/me\/subjects\/([A-Za-z0-9_-]+)\/episodes\/([A-Za-z0-9_-]+)\/quick-record$/,
        );
        if (req.method === 'POST' && quickEpisode) {
          const [, subjectId, episodeId] = quickEpisode;
          const body = await readPersonalJson(req, me);
          const { progressChanged, ...result } = quickRecordEpisode(
            db,
            me.userId,
            subjectId,
            episodeId,
            body,
          );
          const bangumiSync =
            !progressChanged &&
            !(result.replayed && bangumiConnection.pendingWatched(me.userId, episodeId))
              ? null
              : await bangumiConnection.syncEpisodes(me.userId, subjectId, { episodeId });
          if (bangumiSync) revalidatePersonal(req, me);
          send(res, result.replayed ? 200 : 201, {
            ...result,
            ...(bangumiSync ? { bangumiSync } : {}),
          });
          return;
        }
        if (url.pathname === '/api/me/bangumi/connection') {
          if (req.method === 'GET') {
            send(res, 200, bangumiConnection.status(me.userId));
            return;
          }
          if (req.method === 'PUT' || req.method === 'DELETE') {
            const remove = req.method === 'DELETE';
            const { bindingVersion, ...settings } = object(
              await readPersonalJson(req, me, MAX_BODY),
              remove
                ? ['bindingVersion']
                : ['bindingVersion', 'syncCollection', 'syncRating', 'syncWatched'],
            );
            bangumiConnection.assertBinding(me.userId, bindingVersion);
            const status = remove
              ? bangumiConnection.unlink(me.userId)
              : bangumiConnection.setPreferences(me.userId, settings);
            if (remove) bangumiImport.invalidateBinding(me.userId);
            send(res, 200, status);
            return;
          }
        }
        const writeStatus = url.pathname.match(/^\/api\/me\/bangumi\/writes\/([a-f0-9-]+)$/);
        if (writeStatus && req.method === 'GET') {
          send(res, 200, bangumiConnection.writeResult(me.userId, writeStatus[1]));
          return;
        }
        const reviewSync = url.pathname.match(/^\/api\/me\/bangumi\/reviews\/([A-Za-z0-9_-]+)$/);
        if (reviewSync && req.method === 'GET') {
          const result = await bangumiConnection.previewReview(me.userId, reviewSync[1]);
          revalidatePersonal(req, me);
          send(res, 200, result);
          return;
        }
        if (reviewSync && req.method === 'POST') {
          const body = await readPersonalJson(req, me, MAX_BODY);
          send(res, 202, bangumiConnection.queueReview(me.userId, reviewSync[1], body));
          startWrites();
          return;
        }
        const ratingSync = url.pathname.match(/^\/api\/me\/bangumi\/ratings\/([A-Za-z0-9_-]+)$/);
        if (ratingSync && req.method === 'POST') {
          object(await readPersonalJson(req, me, MAX_BODY), []);
          const current = ratingHistory(db, me.userId, ratingSync[1]).current;
          if (!current) throw new InputError('请先保存团子手记评分');
          const result = bangumiConnection.queueRating(me.userId, ratingSync[1], current.id, true);
          if (!result) throw new ServiceError(409, '请检查 Bangumi 绑定与当前评分后再试');
          send(res, 202, result);
          startWrites();
          return;
        }
        const episodeSync = url.pathname.match(/^\/api\/me\/bangumi\/episodes\/([A-Za-z0-9_-]+)$/);
        if (episodeSync && req.method === 'POST') {
          object(await readPersonalJson(req, me, MAX_BODY), []);
          const result = await bangumiConnection.syncEpisodes(me.userId, episodeSync[1]);
          revalidatePersonal(req, me);
          if (!result)
            throw new ServiceError(
              409,
              '请确认已开启 Bangumi 已看同步，且有本站记录的正篇进度或已暂停的其他章节。',
            );
          send(res, 200, result);
          return;
        }
        if (req.method === 'POST' && url.pathname === '/api/me/bangumi/connect') {
          const { bindingVersion } = object(await readPersonalJson(req, me, MAX_BODY), [
            'bindingVersion',
          ]);
          bangumiConnection.assertBinding(me.userId, bindingVersion, true);
          const result = bangumiConnection.start(me.userId, me.token);
          res.operationCode = result.reused ? 'BGM_AUTH_REUSED' : 'BGM_AUTH_STARTED';
          send(res, 200, result);
          return;
        }
        if (req.method === 'POST' && url.pathname === '/api/me/import/bangumi/preview') {
          const body = await readPersonalJson(req, me, MAX_BODY);
          send(
            res,
            200,
            await bangumiImport.preview(me.userId, body, () => revalidatePersonal(req, me)),
          );
          return;
        }
        if (req.method === 'POST' && url.pathname === '/api/me/import/bangumi/apply') {
          const body = await readPersonalJson(req, me, MAX_BODY);
          send(
            res,
            200,
            await bangumiImport.apply(me.userId, body, () => revalidatePersonal(req, me)),
          );
          return;
        }
        if (url.pathname === '/api/me/account/password') {
          if (req.method !== 'POST') {
            send(res, 405, { error: '请求方法不允许', code: 'METHOD_NOT_ALLOWED' });
            return;
          }
          if (runtime.mode !== 'invite')
            throw new ServiceError(403, '本机档案不支持修改密码', 'FEATURE_DISABLED');
          const body = await readPersonalJson(req, me, AUTH_BODY);
          const token = await auth.changePassword(body, me.token);
          res.setHeader('Set-Cookie', auth.cookieFor(token));
          send(res, 200, { changed: true });
          return;
        }
        if (req.method === 'GET' && url.pathname === '/api/me/account/email') {
          send(res, 200, accountEmail.profile(me.userId));
          return;
        }
        if (req.method === 'POST' && url.pathname === '/api/me/account/email/request') {
          const body = await readPersonalJson(req, me, AUTH_BODY);
          await accountEmail.requestBinding(me.userId, body, () => revalidatePersonal(req, me));
          send(res, 202, { accepted: true });
          return;
        }
        if (req.method === 'POST' && url.pathname === '/api/me/account/email/confirm') {
          const body = await readPersonalJson(req, me, AUTH_BODY);
          send(res, 200, accountEmail.confirmBinding(me.userId, body));
          return;
        }
        if (req.method === 'POST' && url.pathname === '/api/me/account/delete') {
          if (runtime.mode !== 'invite')
            throw new ServiceError(403, '本机档案不支持注销', 'FEATURE_DISABLED');
          const body = await readPersonalJson(req, me, AUTH_BODY);
          object(body, ['password']);
          await auth.confirmPassword(me.userId, body.password);
          revalidatePersonal(req, me);
          const result = community.deleteAccount(db, me.userId);
          res.setHeader('Set-Cookie', auth.clearCookie());
          send(res, 200, result);
          return;
        }
        const communityMe = url.pathname.match(
          /^\/api\/me\/(preferences|following|notifications)(?:\/([A-Za-z0-9_-]+))?$/,
        );
        if (communityMe) {
          requireCommunity();
          const [, resource, id] = communityMe;
          if (resource === 'notifications' && req.method === 'GET' && !id) {
            send(res, 200, community.notifications(db, me.userId, url.searchParams));
            return;
          }
          if (resource === 'notifications' && id === 'read-all' && req.method === 'PUT') {
            const body = await readPersonalJson(req, me, MAX_BODY);
            object(body, []);
            send(res, 200, community.markAllNotifications(db, me.userId));
            return;
          }
          if (req.method === 'GET' && !id) {
            const read = {
              preferences: community.preferences,
              following: community.follows,
            };
            send(res, 200, read[resource](db, me.userId));
            return;
          }
          if (req.method === 'PUT' && resource === 'preferences' && !id) {
            const body = await readPersonalJson(req, me, MAX_BODY);
            send(res, 200, community.updatePreferences(db, me.userId, body));
            return;
          }
          if (id && resource === 'following' && ['PUT', 'DELETE'].includes(req.method)) {
            const body = await readPersonalJson(req, me, MAX_BODY);
            object(body, []);
            send(res, 200, community.setFollow(db, me.userId, id, req.method === 'PUT'));
            return;
          }
          if (id && resource === 'notifications' && req.method === 'PUT') {
            const body = await readPersonalJson(req, me, MAX_BODY);
            object(body, []);
            send(res, 200, community.markNotification(db, me.userId, id));
            return;
          }
        }
        const interaction = url.pathname.match(
          /^\/api\/me\/impressions\/([A-Za-z0-9_-]+)\/(like|replies)(?:\/([A-Za-z0-9_-]+))?$/,
        );
        if (interaction) {
          requireCommunity();
          const [, noteId, action, replyId] = interaction;
          if (!replyId && action === 'like' && ['PUT', 'DELETE'].includes(req.method)) {
            const body = await readPersonalJson(req, me, MAX_BODY);
            object(body, []);
            send(res, 200, community.setLike(db, me.userId, noteId, req.method === 'PUT'));
            return;
          }
          if (!replyId && action === 'replies' && req.method === 'POST') {
            const body = await readPersonalJson(req, me, 16 * 1024);
            send(res, 201, community.addReply(db, me.userId, noteId, body));
            return;
          }
          if (replyId && action === 'replies' && req.method === 'DELETE') {
            const body = await readPersonalJson(req, me, MAX_BODY);
            object(body, []);
            send(res, 200, community.removeReply(db, me.userId, noteId, replyId));
            return;
          }
        }
        if (req.method === 'GET' && url.pathname === '/api/me/collections') {
          send(res, 200, listCollections(db, me.userId, url.searchParams));
          return;
        }
        if (req.method === 'GET' && url.pathname === '/api/me/stats') {
          send(res, 200, annualStats(db, me.userId, url.searchParams));
          return;
        }
        if (req.method === 'GET' && url.pathname === '/api/me/trash') {
          send(res, 200, listTrash(db, me.userId, url.searchParams));
          return;
        }
        if (req.method === 'POST' && url.pathname === '/api/me/companion') {
          const body = await readPersonalJson(req, me, companionBatchBytes);
          send(
            res,
            201,
            importCompanion(
              db,
              me.userId,
              body,
              ops
                ? () => {
                    db.prepare(
                      "INSERT INTO operations(actor,action,status,at,method,route,items) VALUES(?,'陪看回传',201,?,'POST','/api/me/companion',?)",
                    ).run(me.userId, Date.now(), body.rows.length);
                  }
                : undefined,
            ),
          );
          return;
        }
        const captureImages = url.pathname.match(
          /^\/api\/me\/companion\/(note_[a-f0-9-]+)\/images$/,
        );
        if (req.method === 'GET' && captureImages) {
          res.setHeader('Cache-Control', 'no-store');
          send(res, 200, companionImages(db, me.userId, captureImages[1]));
          return;
        }
        if (url.pathname === '/api/me/notes') {
          if (req.method === 'GET') {
            send(res, 200, listNotes(db, me.userId, url.searchParams));
            return;
          }
          if (req.method === 'POST') {
            const body = await readPersonalJson(req, me);
            const saved = createNote(db, me.userId, body);
            const bangumiSync =
              saved.episodeId && noteMarksWatched(saved.draft)
                ? await bangumiConnection.syncEpisodes(me.userId, saved.subjectId, {
                    episodeId: saved.episodeId,
                    includeEarlier: true,
                  })
                : null;
            if (bangumiSync) revalidatePersonal(req, me);
            send(res, 201, bangumiSync ? { ...saved, bangumiSync } : saved);
            return;
          }
        }
        const note = url.pathname.match(
          /^\/api\/me\/notes\/([A-Za-z0-9_-]+)(?:\/(draft|publish|unpublish|history|restore|images))?$/,
        );
        if (note) {
          const [, id, action] = note;
          if (req.method === 'GET' && !action) {
            send(res, 200, getNote(db, me.userId, id));
            return;
          }
          if (req.method === 'GET' && action === 'images') {
            send(res, 200, {
              items: companionImages(db, me.userId, id, { currentScenesOnly: true }),
            });
            return;
          }
          if (req.method === 'GET' && action === 'history') {
            send(res, 200, { items: noteHistory(db, me.userId, id) });
            return;
          }
          if (req.method === 'PUT' && action === 'draft') {
            const body = await readPersonalJson(req, me);
            const previous = getNote(db, me.userId, id);
            const saved = saveDraft(db, me.userId, id, body);
            identify?.(
              me.userId,
              saved.episodeId ? ['episode', saved.subjectId, saved.episodeId] : ['overall', id],
            );
            const bangumiSync =
              !saved.companion &&
              saved.episodeId &&
              (!noteMarksWatched(previous.draft) ||
                bangumiConnection.pendingWatched(me.userId, saved.episodeId)) &&
              noteMarksWatched(saved.draft)
                ? await bangumiConnection.syncEpisodes(me.userId, saved.subjectId, {
                    episodeId: saved.episodeId,
                    includeEarlier: true,
                  })
                : null;
            if (bangumiSync) revalidatePersonal(req, me);
            send(res, 200, bangumiSync ? { ...saved, bangumiSync } : saved);
            return;
          }
          if (req.method === 'POST' && action === 'publish') {
            const body = await readPersonalJson(req, me);
            const wasWatched = db
              .prepare(
                `SELECT p.watched FROM notes n JOIN episode_progress p
              ON p.user_id=n.user_id AND p.episode_id=n.episode_id WHERE n.id=? AND n.user_id=?`,
              )
              .get(id, me.userId)?.watched;
            object(body, ['syncReview', 'expectedVersion', 'spoiler', 'score', 'ratingSnapshot']);
            const { syncReview, ...publication } = body;
            let reviewSync;
            const saved = publishNote(db, me.userId, id, publication, {
              allowPublic: runtime.mode === 'local' || communityEnabled,
              allowFollowers: communityEnabled,
              onPublished(publishedRevisionId) {
                if (syncReview !== true) return;
                try {
                  reviewSync = bangumiConnection.queueReview(me.userId, id, {
                    publishedRevisionId,
                  });
                } catch (error) {
                  if (!(error instanceof ServiceError || error instanceof InputError)) throw error;
                  reviewSync = { ok: false, message: '总评同步失败' };
                }
              },
            });
            if (reviewSync) saved.reviewSync = reviewSync;
            if (reviewSync?.pending) startWrites();
            const bangumiSync =
              saved.episodeId &&
              (!wasWatched ||
                saved.companion ||
                bangumiConnection.pendingWatched(me.userId, saved.episodeId))
                ? await bangumiConnection.syncEpisodes(me.userId, saved.subjectId, {
                    episodeId: saved.episodeId,
                    includeEarlier: true,
                  })
                : null;
            if (bangumiSync) revalidatePersonal(req, me);
            send(res, 200, bangumiSync ? { ...saved, bangumiSync } : saved);
            return;
          }
          if (req.method === 'POST' && ['unpublish', 'restore'].includes(action)) {
            const body = await readPersonalJson(req, me);
            send(res, 200, mutateNote(db, me.userId, id, action, body));
            return;
          }
          if (req.method === 'DELETE' && !action) {
            const body = await readPersonalJson(req, me);
            send(res, 200, mutateNote(db, me.userId, id, 'delete', body));
            return;
          }
        }
        const personalSubject = url.pathname.match(
          /^\/api\/me\/subjects\/([A-Za-z0-9_-]+)\/(progress|collection|ratings|notebook)(?:\/([A-Za-z0-9_-]+))?$/,
        );
        if (personalSubject && !personalSubject[3]) {
          const [, id, action] = personalSubject;
          if (req.method === 'GET' && action === 'notebook') {
            send(res, 200, notebookSummary(db, me.userId, id));
            return;
          }
          if (req.method === 'GET' && action === 'progress') {
            const current = progress(db, me.userId, id);
            if (bangumiConnection.hasPausedExtras(me.userId, id)) current.pausedExtras = true;
            send(res, 200, current);
            return;
          }
          if (req.method === 'GET' && action === 'collection') {
            const requestId = url.searchParams.get('requestId');
            if (!requestId) throw new InputError('缺少同步编号');
            send(res, 200, bangumiConnection.collectionResult(me.userId, id, requestId));
            return;
          }
          if (req.method === 'PUT' && action === 'collection') {
            const body = await readPersonalJson(req, me);
            const saved = transaction(db, () => {
              const progress = setCollection(db, me.userId, id, body);
              const bangumiSync = body.status && bangumiConnection.queueCollection(me.userId, id);
              return bangumiSync ? { ...progress, bangumiSync } : progress;
            });
            send(res, 200, saved);
            if (saved.bangumiSync?.pending)
              void bangumiConnection
                .deliverCollections()
                .catch(() => console.error('Bangumi collection queue unavailable'));
            return;
          }
          if (req.method === 'GET' && action === 'ratings') {
            send(res, 200, ratingHistory(db, me.userId, id));
            return;
          }
          if (req.method === 'POST' && action === 'ratings') {
            const body = await readPersonalJson(req, me);
            let bangumiSync;
            const saved = addRating(db, me.userId, id, body, (ratingId) => {
              bangumiSync = bangumiConnection.queueRating(me.userId, id, ratingId);
            });
            send(res, 201, bangumiSync ? { ...saved, bangumiSync } : saved);
            if (bangumiSync) startWrites();
            return;
          }
        }
        const watched = url.pathname.match(
          /^\/api\/me\/subjects\/([A-Za-z0-9_-]+)\/episodes\/([A-Za-z0-9_-]+)$/,
        );
        if (req.method === 'PUT' && watched) {
          const body = await readPersonalJson(req, me);
          const saved = setEpisode(db, me.userId, watched[1], watched[2], body);
          const bangumiSync = body.watched
            ? await bangumiConnection.syncEpisodes(me.userId, watched[1], {
                episodeId: watched[2],
                includeEarlier: true,
              })
            : null;
          if (bangumiSync) revalidatePersonal(req, me);
          send(res, 200, bangumiSync ? { ...saved, bangumiSync } : saved);
          return;
        }
        const impressions = url.pathname.match(/^\/api\/catalog\/([A-Za-z0-9_-]+)\/impressions$/);
        if (req.method === 'GET' && impressions) {
          if (runtime.mode === 'invite') requireCommunity();
          const personalized =
            req.headers['x-expected-user-id'] !== undefined ||
            url.searchParams.get('following') === 'true';
          const context = communityEnabled && personalized ? personalContext(req, res) : null;
          if (communityEnabled && personalized && !context) return;
          send(
            res,
            200,
            publicImpressions(db, impressions[1], url.searchParams, {
              community: communityEnabled,
              viewerId: context?.userId ?? null,
            }),
          );
          return;
        }
        const publicCommunity = url.pathname.match(
          /^\/api\/(?:users\/([A-Za-z0-9_-]+)|impressions\/([A-Za-z0-9_-]+)\/replies|catalog\/([A-Za-z0-9_-]+)\/community-rating)$/,
        );
        if (req.method === 'GET' && publicCommunity) {
          requireCommunity();
          const [, profileId, noteId, subjectId] = publicCommunity;
          const personalized = req.headers['x-expected-user-id'] !== undefined;
          const context = personalized ? personalContext(req, res) : null;
          if (personalized && !context) return;
          const viewerId = context?.userId ?? null;
          const payload = profileId
            ? community.publicProfile(db, profileId, url.searchParams, viewerId)
            : noteId
              ? community.impressionReplies(db, viewerId, noteId, url.searchParams)
              : community.communityRating(db, subjectId);
          send(res, 200, payload);
          return;
        }
        if (req.method === 'GET' && url.pathname === '/api/me/backup/status') {
          if (runtime.mode === 'invite')
            throw new ServiceError(403, '邀请制内测暂不开放自动备份状态', 'FEATURE_DISABLED');
          send(res, 200, backups.status());
          return;
        }
        if (req.method === 'GET' && url.pathname === '/api/me/backup') {
          res.setHeader('Content-Disposition', 'attachment; filename="dango-note-personal.json"');
          send(
            res,
            200,
            watchlists.handle(
              me,
              { op: 'download', split: url.searchParams.get('split') === '1' },
              null,
              () => revalidatePersonal(req, me),
            ),
          );
          return;
        }
        if (url.pathname === '/api/me/backup/sync' && req.method === 'POST') {
          const payload = await readPersonalJson(req, me, MAX_BODY);
          object(payload, ['batch']);
          throw new ServiceError(410, '恢复同步已停用，旧任务不会发送。');
        }
        if (url.pathname === '/api/me/backup/sync' && req.method === 'GET') {
          send(res, 200, { enabled: false, total: 0, pending: 0, confirmed: 0, errors: [] });
          return;
        }
        if (req.method === 'POST' && url.pathname === '/api/me/backup/parts') {
          const payload = await readPersonalJson(req, me, 16 * 1024 * 1024);
          send(res, 200, parts.receive(me, payload));
          return;
        }
        if (req.method === 'POST' && url.pathname === '/api/me/backup/restore') {
          const payload = await readPersonalJson(req, me, 17 * 1024 * 1024);
          if (payload?.backup?.version === 3) {
            if (!['personal', 'all'].includes(payload.scope))
              throw new WatchlistError(400, 'WL_SCOPE_REQUIRED', '请选择恢复范围。');
            const route = {
              op: payload.scope,
              method: 'POST',
              path: url.pathname,
              write: payload.dryRun === false,
              parts,
            };
            send(
              res,
              200,
              watchlists.handle(me, route, payload, () => revalidatePersonal(req, me)),
            );
            return;
          }
          object(payload, ['backup', 'dryRun', 'choices', 'token', 'upload']);
          const result = parts.restore(me, payload, (assembled) =>
            restoreUpload(db, me.userId, runtime.mode === 'invite', assembled),
          );
          send(res, 200, result);
          return;
        }
        if (req.method === 'GET' && url.pathname === '/api/health') {
          send(res, 200, {
            status: 'ok',
            database: 'sqlite',
            schemaVersion: db.prepare('SELECT MAX(version) version FROM schema_migrations').get()
              .version,
            catalogCount: db.prepare('SELECT count(*) AS n FROM subjects').get().n,
            searchableCount: db.prepare('SELECT count(*) AS n FROM subjects WHERE nsfw=0').get().n,
            detailCount: db
              .prepare('SELECT count(*) AS n FROM source_records WHERE detail_complete=1')
              .get().n,
            lastImport:
              runtime.mode === 'invite'
                ? null
                : db
                    .prepare(
                      'SELECT source,started_at,finished_at,processed,error FROM import_runs ORDER BY started_at DESC LIMIT 1',
                    )
                    .get() || null,
          });
          return;
        }
        if (req.method === 'GET' && url.pathname === '/api/catalog') {
          send(res, 200, searchCatalog(db, url.searchParams));
          return;
        }
        if (req.method === 'GET' && url.pathname === '/api/catalog/companion') {
          send(res, 200, searchCompanionCatalog(db, url.searchParams));
          return;
        }
        if (req.method === 'GET' && url.pathname === '/api/catalog/tags') {
          send(res, 200, listCatalogTags(db, url.searchParams));
          return;
        }
        const related = url.pathname.match(/^\/api\/catalog\/(subject_[a-f0-9-]+)\/series$/);
        if (req.method === 'GET' && related) {
          send(res, 200, series(db, related[1]));
          return;
        }
        const detail = url.pathname.match(/^\/api\/catalog\/(subject_[a-f0-9-]+)$/);
        if (req.method === 'GET' && detail) {
          const item = getSubject(db, detail[1]);
          send(
            res,
            item ? 200 : 404,
            item || { error: '本地资料库中没有该作品', code: 'NOT_FOUND' },
          );
          return;
        }
        const importing = url.pathname.match(/^\/api\/integrations\/bangumi\/subjects\/(\d+)$/);
        const refreshing = url.pathname.match(
          /^\/api\/integrations\/bangumi\/subjects\/(\d+)\/refresh$/,
        );
        if (req.method === 'POST' && refreshing) {
          const payload = await readAdminJson(req, res);
          if (!payload) return;
          if (
            !payload ||
            Array.isArray(payload) ||
            Object.keys(payload).some((key) => key !== 'section') ||
            !['all', ...refreshSections].includes(payload.section)
          )
            throw new InputError('无效刷新范围');
          const bangumiId = Number(refreshing[1]);
          if (!Number.isSafeInteger(bangumiId) || bangumiId < 1)
            throw new InputError('无效 Bangumi ID');
          const key = 'refresh:' + bangumiId + ':' + payload.section;
          if (!inFlight.has(key))
            inFlight.set(
              key,
              refreshDetail(db, client, bangumiId, payload.section).finally(() =>
                inFlight.delete(key),
              ),
            );
          send(res, 200, await inFlight.get(key));
          return;
        }
        if (req.method === 'POST' && importing) {
          const payload = await readAdminJson(req, res);
          if (!payload) return;
          if (
            !payload ||
            typeof payload !== 'object' ||
            Array.isArray(payload) ||
            Object.keys(payload).some((k) => k !== 'refresh') ||
            (payload.refresh !== undefined && typeof payload.refresh !== 'boolean')
          )
            throw new InputError('只接受可选的 refresh 布尔值');
          const bangumiId = Number(importing[1]);
          if (!Number.isSafeInteger(bangumiId) || bangumiId < 1)
            throw new InputError('无效 Bangumi ID');
          const cached = db
            .prepare(
              'SELECT s.id,r.fetched_at,r.detail_complete FROM subjects s LEFT JOIN source_records r ON r.subject_id=s.id WHERE s.bangumi_id=?',
            )
            .get(bangumiId);
          if (
            cached?.detail_complete &&
            !payload.refresh &&
            Date.now() - Date.parse(cached.fetched_at) < 86400000
          ) {
            send(res, 200, { item: getSubject(db, cached.id), cached: true, stale: false });
            return;
          }
          try {
            if (!inFlight.has(bangumiId))
              inFlight.set(
                bangumiId,
                client
                  .subjectBundle(bangumiId)
                  .then((bundle) => storeBundle(db, bundle))
                  .finally(() => inFlight.delete(bangumiId)),
              );
            const id = await inFlight.get(bangumiId);
            send(res, 200, { item: getSubject(db, id), cached: false, stale: false });
          } catch (e) {
            if (cached?.detail_complete) {
              send(res, 200, {
                item: getSubject(db, cached.id),
                cached: true,
                stale: true,
                warning: '上游暂时不可用，已返回本地缓存',
              });
            } else throw e;
          }
          return;
        }
        res.operationCode = 'ROUTE_NOT_FOUND';
        send(res, 404, { error: '接口不存在', code: 'NOT_FOUND' });
      } catch (error) {
        const status =
          error instanceof ServiceError
            ? error.status
            : error instanceof InputError
              ? 400
              : error instanceof UpstreamError
                ? 502
                : 500;
        const code = errorCode(error);
        if (status === 500) console.error('API error:', error.message);
        if (error.retryAfter) res.setHeader('Retry-After', String(error.retryAfter));
        // Don't keep draining an upload that has already timed out.
        if (status === 408) res.setHeader('Connection', 'close');
        send(res, status, {
          error: status === 500 ? '服务器内部错误' : error.message,
          ...(code ? { code } : {}),
          ...(error instanceof WatchlistError && error.details ? { details: error.details } : {}),
          ...(Number.isInteger(error.upstreamStatus)
            ? { upstreamStatus: error.upstreamStatus }
            : {}),
        });
      }
    },
  );
  function startWrites() {
    void bangumiConnection
      .deliverWrites()
      .catch(() => console.error('Bangumi write queue unavailable'));
  }
  let watchedTimer;
  server.on('listening', () => {
    if (watchlists.cleanup) {
      const sweep = () => {
        try {
          watchlists.cleanup();
        } catch {
          console.error('Watchlist cleanup failed');
        }
      };
      sweep();
      watchlistTimer = setInterval(sweep, 10000);
      watchlistTimer.unref();
    }
    watchedTimer = setInterval(() => {
      Promise.all([
        bangumiConnection.retryDueWatched(),
        bangumiConnection.retryDueRating(),
        bangumiConnection.deliverCollections(),
        bangumiConnection.deliverWrites(),
      ]).catch(() => console.error('Bangumi retry unavailable'));
    }, 30000);
    watchedTimer.unref();
    try {
      auth.cleanup();
      accountEmail.cleanup();
    } catch (error) {
      console.error('Auth cleanup failed:', error.message);
    }
    cleanupTimer = setInterval(
      () => {
        try {
          auth.cleanup();
          accountEmail.cleanup();
        } catch (error) {
          console.error('Auth cleanup failed:', error.message);
        }
      },
      60 * 60 * 1000,
    );
    cleanupTimer.unref?.();
    backups?.start();
  });
  server.on('close', () => {
    clearInterval(watchlistTimer);
    clearInterval(watchedTimer);
    clearInterval(cleanupTimer);
    parts.close();
    backups?.close();
    poster.close();
  });
  return server;
}
