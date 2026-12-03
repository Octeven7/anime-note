import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { getNote, object, ServiceError } from './personal.mjs';
import { InputError } from './catalog.mjs';
import { bangumiText } from './bangumi-text.mjs';

export const bangumiCallbackPath = '/api/integrations/bangumi/oauth/callback';
const oauthOrigin = 'https://bgm.tv';
const apiOrigin = 'https://api.bgm.tv';
const stateLifetime = 10 * 60_000;

function sessionKey(session) {
  return createHash('sha256').update(session).digest('hex');
}

export function bangumiConnectionService(
  db,
  {
    origin,
    clientId = process.env.BANGUMI_OAUTH_CLIENT_ID,
    clientSecret = process.env.BANGUMI_OAUTH_CLIENT_SECRET,
    encryptionKey = process.env.BANGUMI_OAUTH_ENCRYPTION_KEY,
    fetchImpl = fetch,
  } = {},
) {
  const configured = Boolean(
    origin && clientId && clientSecret && /^[a-f0-9]{64}$/i.test(encryptionKey || ''),
  );
  const key = configured ? Buffer.from(encryptionKey, 'hex') : null;
  const redirectUri = configured ? new URL(bangumiCallbackPath, origin).href : null;
  const pending = new Map();
  const refreshes = new Map();
  const select = db.prepare('SELECT * FROM bangumi_connections WHERE user_id=?');
  const deleteLink = db.prepare('DELETE FROM bangumi_connections WHERE user_id=?');

  function requireConfig() {
    if (!configured) throw new ServiceError(403, '本站尚未配置 Bangumi 授权', 'FEATURE_DISABLED');
  }

  function seal(userId, bangumiId, tokens) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(JSON.stringify([userId, bangumiId])));
    const body = Buffer.concat([cipher.update(JSON.stringify(tokens), 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
  }

  function unseal(link) {
    const value = Buffer.from(link.credentials, 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', key, value.subarray(0, 12));
    decipher.setAAD(Buffer.from(JSON.stringify([link.user_id, link.bangumi_id])));
    decipher.setAuthTag(value.subarray(12, 28));
    return JSON.parse(Buffer.concat([decipher.update(value.subarray(28)), decipher.final()]));
  }

  async function request(url, options) {
    const timeout = AbortSignal.timeout(8_000);
    const response = await fetchImpl(url, {
      ...options,
      redirect: 'error',
      signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
    });
    if (!response.ok) throw new ServiceError(response.status, 'Bangumi 请求未成功');
    return response.status === 204 ? null : response.json();
  }

  async function exchange(grant, previousRefresh = null) {
    const payload = await request(`${oauthOrigin}/oauth/access_token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({
        ...grant,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
      }),
    });
    if (
      typeof payload?.access_token !== 'string' ||
      !payload.access_token ||
      !Number.isSafeInteger(payload.expires_in) ||
      payload.expires_in <= 0
    )
      throw new ServiceError(502, 'Bangumi 返回的授权凭据无效');
    return {
      access: payload.access_token,
      refresh:
        typeof payload.refresh_token === 'string' && payload.refresh_token
          ? payload.refresh_token
          : previousRefresh,
      expiresAt: Date.now() + payload.expires_in * 1000,
    };
  }

  function api(path, access, options = {}) {
    return request(`${apiOrigin}${path}`, {
      ...options,
      headers: {
        Accept: 'application/json',
        'User-Agent':
          process.env.BANGUMI_USER_AGENT ||
          'Octeven7/anime-note (https://github.com/Octeven7/anime-note)',
        Authorization: `Bearer ${access}`,
        ...(options.headers || {}),
      },
    });
  }

  async function accessFor(link) {
    const tokens = unseal(link);
    if (link.expires_at > Date.now() + 60_000)
      return { access: tokens.access, credentials: link.credentials };
    if (!tokens.refresh) throw new ServiceError(401, 'Bangumi 授权已过期');
    const existing = refreshes.get(link.user_id);
    if (existing?.credentials === link.credentials) return existing.promise;
    const promise = (async () => {
      const updated = await exchange(
        { grant_type: 'refresh_token', refresh_token: tokens.refresh },
        tokens.refresh,
      );
      const credentials = seal(link.user_id, link.bangumi_id, updated);
      const result = db
        .prepare(
          'UPDATE bangumi_connections SET credentials=?,expires_at=? WHERE user_id=? AND credentials=?',
        )
        .run(credentials, updated.expiresAt, link.user_id, link.credentials);
      if (!result.changes) throw new ServiceError(409, 'Bangumi 绑定已变更');
      return { access: updated.access, credentials };
    })();
    refreshes.set(link.user_id, { credentials: link.credentials, promise });
    try {
      return await promise;
    } finally {
      if (refreshes.get(link.user_id)?.promise === promise) refreshes.delete(link.user_id);
    }
  }

  function status(userId) {
    const link = configured ? select.get(userId) : null;
    return {
      enabled: configured,
      connection: link
        ? {
            username: link.username,
            bangumiId: link.bangumi_id,
            syncWatched: !!link.sync_watched,
            syncRating: !!link.sync_rating,
          }
        : null,
    };
  }

  async function linkedAccount(userId) {
    requireConfig();
    const link = select.get(userId);
    if (!link) throw new ServiceError(409, '请先绑定 Bangumi 账号');
    const token = await accessFor(link);
    function current() {
      const now = select.get(userId);
      if (!now || now.credentials !== token.credentials)
        throw new ServiceError(409, 'Bangumi 绑定已变更，请重试');
      return now;
    }
    current();
    return {
      userId: link.bangumi_id,
      username: link.username,
      current,
      request(path, options) {
        current();
        return api(path, token.access, options);
      },
    };
  }

  function patchCollection(account, subjectId, body) {
    return account.request(`/v0/users/-/collections/${subjectId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  const readCollection = (account, subjectId) =>
    account.request(`/v0/users/${encodeURIComponent(account.username)}/collections/${subjectId}`);

  async function reviewPreview(userId, noteId) {
    const note = getNote(db, userId, noteId);
    if (note.scope !== 'overall' || !note.published?.body.trim())
      throw new InputError('请先保存有正文的总评版本');
    const subject = db
      .prepare('SELECT bangumi_id,nsfw FROM subjects WHERE id=?')
      .get(note.subjectId);
    if (!subject?.bangumi_id || subject.nsfw) throw new InputError('该作品无法同步到 Bangumi');
    const account = await linkedAccount(userId);
    let remote;
    try {
      remote = await readCollection(account, subject.bangumi_id);
    } catch (error) {
      if (error.status === 404) throw new ServiceError(409, '请先在 Bangumi 收藏这部作品');
      throw error;
    }
    if (typeof remote?.private !== 'boolean')
      throw new ServiceError(502, '无法确认 Bangumi 收藏的可见范围');
    const local = note.published;
    const existing = typeof remote.comment === 'string' ? remote.comment : '';
    const token = createHash('sha256')
      .update(
        JSON.stringify([
          userId,
          account.userId,
          subject.bangumi_id,
          note.id,
          note.version,
          local.id,
          remote.private,
          existing,
        ]),
      )
      .digest('hex');
    const body = bangumiText(local.body);
    if (!body) throw new InputError('总评转换后没有可同步的文字');
    return {
      account,
      subjectId: subject.bangumi_id,
      local,
      version: note.version,
      preview: {
        token,
        username: account.username,
        targetPrivate: remote.private,
        existing,
        body,
        allowed: remote.private || local.visibility === 'public',
      },
    };
  }

  const ratingsPending = new Map();

  return {
    status,
    linkedAccount,
    async previewReview(userId, noteId) {
      return (await reviewPreview(userId, noteId)).preview;
    },
    async syncReview(userId, noteId, input, revalidate) {
      object(input, ['token', 'publishedRevisionId']);
      const { account, subjectId, local, version, preview } = await reviewPreview(userId, noteId);
      revalidate();
      const latest = getNote(db, userId, noteId);
      if (
        (input.publishedRevisionId !== local.id && input.token !== preview.token) ||
        latest.version !== version ||
        latest.published?.id !== local.id
      )
        throw new ServiceError(409, '本地总评或 Bangumi 收藏已变化，请重新预览');
      if (!preview.allowed && input.publishedRevisionId !== local.id)
        throw new ServiceError(409, '请先在 Bangumi 将此收藏设为仅自己可见，再同步这篇总评');
      if (preview.existing !== preview.body)
        await patchCollection(account, subjectId, {
          comment: preview.body,
          ...(preview.targetPrivate ? { private: true } : {}),
        });
      return { ok: true, message: '已同步为 Bangumi 收藏短评。' };
    },
    async syncRating(userId, subjectId, ratingId, { manual = false } = {}) {
      const link = configured ? select.get(userId) : null;
      if (!link || (!manual && !link.sync_rating)) return null;
      const subject = db.prepare('SELECT bangumi_id,nsfw FROM subjects WHERE id=?').get(subjectId);
      if (!subject?.bangumi_id || subject.nsfw)
        return { ok: false, message: '该作品无法同步到 Bangumi。' };
      const lockKey = JSON.stringify([userId, subjectId]);
      const work = (ratingsPending.get(lockKey) || Promise.resolve()).then(async () => {
        try {
          const account = await linkedAccount(userId);
          if (account.userId !== link.bangumi_id || (!manual && !account.current().sync_rating))
            return null;
          const rating = db
            .prepare(
              'SELECT id,score FROM overall_ratings WHERE user_id=? AND subject_id=? ORDER BY rated_at DESC,rowid DESC LIMIT 1',
            )
            .get(userId, subjectId);
          if (rating?.id !== ratingId) return null;
          await patchCollection(account, subject.bangumi_id, { rate: rating.score });
          return { ok: true, message: '评分已同步到 Bangumi。' };
        } catch (error) {
          const reason =
            error.status === 404
              ? '请先在 Bangumi 收藏这部作品。'
              : [401, 403].includes(error.status)
                ? '请到数据页重新授权。'
                : '请稍后重试。';
          return { ok: false, message: `本地评分已保留，Bangumi 同步未完成。${reason}` };
        }
      });
      ratingsPending.set(lockKey, work);
      try {
        return await work;
      } finally {
        if (ratingsPending.get(lockKey) === work) ratingsPending.delete(lockKey);
      }
    },
    start(userId, session) {
      requireConfig();
      if (!session) throw new ServiceError(401, '需要先登录', 'AUTH_REQUIRED');
      const time = Date.now();
      for (const [owner, attempt] of pending) if (attempt.expiresAt <= time) pending.delete(owner);
      if (!pending.has(userId) && pending.size >= 256)
        throw new ServiceError(429, '当前授权请求较多，请稍后重试', 'RATE_LIMITED');
      const state = randomBytes(32).toString('base64url');
      pending.set(userId, { state, session: sessionKey(session), expiresAt: time + stateLifetime });
      const url = new URL('/oauth/authorize', oauthOrigin);
      url.search = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: 'write:collection',
        state,
      }).toString();
      return { url: url.href };
    },
    async callback(userId, session, params, revalidate) {
      requireConfig();
      const attempt = pending.get(userId);
      if (
        !session ||
        !attempt ||
        attempt.used ||
        attempt.expiresAt <= Date.now() ||
        attempt.state !== params.get('state') ||
        attempt.session !== sessionKey(session)
      )
        throw new ServiceError(400, 'Bangumi 授权请求已失效');
      attempt.used = true;
      try {
        const code = params.get('code');
        if (!code || code.length > 512) throw new ServiceError(400, 'Bangumi 授权没有完成');
        const tokens = await exchange({
          grant_type: 'authorization_code',
          code,
          state: attempt.state,
        });
        const profile = await api('/v0/me', tokens.access);
        if (
          !Number.isSafeInteger(profile?.id) ||
          profile.id < 1 ||
          typeof profile.username !== 'string' ||
          !profile.username ||
          profile.username.length > 200
        )
          throw new ServiceError(502, 'Bangumi 返回的账号信息无效');
        revalidate();
        if (pending.get(userId) !== attempt) throw new ServiceError(409, 'Bangumi 授权请求已变更');
        db.prepare(
          `INSERT INTO bangumi_connections(user_id,bangumi_id,username,credentials,expires_at)
          VALUES(?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET bangumi_id=excluded.bangumi_id,
          username=excluded.username,credentials=excluded.credentials,expires_at=excluded.expires_at,sync_watched=0,sync_rating=0`,
        ).run(
          userId,
          profile.id,
          profile.username,
          seal(userId, profile.id, tokens),
          tokens.expiresAt,
        );
      } finally {
        if (pending.get(userId) === attempt) pending.delete(userId);
      }
    },
    setPreferences(userId, input) {
      requireConfig();
      object(input, ['syncWatched', 'syncRating']);
      if (
        !Object.keys(input).length ||
        !Object.values(input).every((value) => typeof value === 'boolean')
      )
        throw new InputError('无效的 Bangumi 同步设置');
      if (
        !db
          .prepare(
            'UPDATE bangumi_connections SET sync_watched=COALESCE(?,sync_watched),sync_rating=COALESCE(?,sync_rating) WHERE user_id=?',
          )
          .run(
            input.syncWatched === undefined ? null : Number(input.syncWatched),
            input.syncRating === undefined ? null : Number(input.syncRating),
            userId,
          ).changes
      )
        throw new ServiceError(409, '请先绑定 Bangumi 账号');
      return status(userId);
    },
    unlink(userId) {
      pending.delete(userId);
      deleteLink.run(userId);
      return status(userId);
    },
    async syncEpisodes(userId, subjectId, { episodeId = null, includeEarlier = false } = {}) {
      const link = configured ? select.get(userId) : null;
      if (!link?.sync_watched) return null;
      const subject = db.prepare('SELECT bangumi_id FROM subjects WHERE id=?').get(subjectId);
      if (!subject?.bangumi_id) return null;
      try {
        const token = await accessFor(link);
        const current = select.get(userId);
        if (!current?.sync_watched || current.credentials !== token.credentials) return null;
        const target = episodeId
          ? db
              .prepare(
                `SELECT e.type,e.sort FROM episodes e
              JOIN episode_progress p ON p.episode_id=e.id
              WHERE e.id=? AND e.subject_id=? AND p.user_id=? AND p.watched=1`,
              )
              .get(episodeId, subjectId, userId)
          : null;
        if (episodeId && !target) return null;
        // Imported progress has no corresponding local watch event.
        const episodes = db
          .prepare(
            `SELECT e.bangumi_id FROM episodes e
            JOIN episode_progress p ON p.episode_id=e.id
            WHERE e.subject_id=? AND p.user_id=? AND p.watched=1 AND e.type=?
              AND (? IS NULL OR e.sort<=?)
              AND (e.id=? OR (? AND EXISTS (
                SELECT 1 FROM watch_events w WHERE w.user_id=p.user_id
                  AND w.subject_id=p.subject_id AND w.episode_id=e.id AND w.watched_at=p.updated_at
              )))
            ORDER BY e.sort,e.id`,
          )
          .all(
            subjectId,
            userId,
            target?.type ?? 0,
            target?.sort ?? null,
            target?.sort ?? null,
            episodeId,
            Number(includeEarlier || !episodeId),
          );
        if (!episodes.length) return null;
        await api(`/v0/users/-/collections/${subject.bangumi_id}/episodes`, token.access, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            episode_id: episodes.map((episode) => episode.bangumi_id),
            type: 2,
          }),
        });
        return { ok: true, message: `已向 Bangumi 同步 ${episodes.length} 集。` };
      } catch (error) {
        const reason =
          error.status === 401 || error.status === 403
            ? '请到数据页重新授权。'
            : error.status === 400 || error.status === 404
              ? '请确认这部番已加入 Bangumi 收藏。'
              : '请稍后重试。';
        return { ok: false, message: `已在团子手记保存观看进度，Bangumi 同步未完成。${reason}` };
      }
    },
  };
}
