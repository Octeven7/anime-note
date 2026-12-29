import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { getNote, object, ServiceError } from './personal.mjs';
import { transaction } from './database.mjs';
import { InputError } from './catalog.mjs';
import { bangumiText } from './bangumi-text.mjs';
import { setTimeout as delay } from 'node:timers/promises';

export const bangumiCallbackPath = '/api/integrations/bangumi/oauth/callback';
const oauthOrigin = 'https://bgm.tv';
const apiOrigin = 'https://api.bgm.tv';
const stateLifetime = 10 * 60_000;

function fingerprintOf(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function bindingChanged() {
  return new ServiceError(409, 'Bangumi 绑定已变化，请刷新绑定状态后再操作', 'BGM_BINDING_CHANGED');
}
function authorizationExpired(status) {
  const error = new ServiceError(401, 'Bangumi 授权已失效，请重新授权', 'BGM_REAUTH_REQUIRED');
  if (status) error.upstreamStatus = status;
  return error;
}

export function bangumiConnectionService(
  db,
  {
    origin,
    clientId = process.env.BANGUMI_OAUTH_CLIENT_ID,
    clientSecret = process.env.BANGUMI_OAUTH_CLIENT_SECRET,
    encryptionKey = process.env.BANGUMI_OAUTH_ENCRYPTION_KEY,
    fetchImpl = fetch,
    onWatched,
    onDelivery,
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

  // Like pending OAuth requests and import plans, versions are process-local.
  // A restart invalidates old pages. Never expose credentials or their digest.
  const bindings = new Map();
  function versionOf(link) {
    if (!link) return null;
    const fingerprint = fingerprintOf(link.credentials);
    const cached = bindings.get(link.user_id);
    if (cached?.fingerprint === fingerprint) return cached.version;
    const version = randomUUID();
    bindings.set(link.user_id, { fingerprint, version });
    return version;
  }
  function assertBinding(userId, expected, allowUnbound = false) {
    requireConfig();
    const link = select.get(userId);
    if (!link) {
      if (allowUnbound && expected == null) return;
      throw new ServiceError(409, '请先绑定 Bangumi 账号', 'BGM_LINK_REQUIRED');
    }
    if (expected !== versionOf(link)) throw bindingChanged();
  }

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
    if (!response.ok) {
      const error = new ServiceError(response.status, 'Bangumi 请求未成功');
      const header = response.headers.get('Retry-After');
      if (header)
        error.retryAt = /^\d+$/.test(header)
          ? Date.now() + Number(header) * 1000
          : Date.parse(header);
      await response.body?.cancel();
      throw error;
    }
    // Collection updates use only the status. Some successful responses have no JSON body.
    if (
      options.method === 'PATCH' ||
      (options.method === 'POST' && url.startsWith(apiOrigin + '/v0/users/-/collections/'))
    ) {
      await response.body?.cancel();
      return null;
    }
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
    if (!tokens.refresh) throw authorizationExpired();
    const existing = refreshes.get(link.user_id);
    if (existing?.credentials === link.credentials) return existing.promise;
    const promise = (async () => {
      const version = versionOf(link);
      let updated;
      try {
        updated = await exchange(
          { grant_type: 'refresh_token', refresh_token: tokens.refresh },
          tokens.refresh,
        );
      } catch (error) {
        if (select.get(link.user_id)?.credentials !== link.credentials) throw bindingChanged();
        if ([400, 401, 403].includes(error.status)) throw authorizationExpired(error.status);
        throw error;
      }
      const credentials = seal(link.user_id, link.bangumi_id, updated);
      const result = db
        .prepare(
          'UPDATE bangumi_connections SET credentials=?,expires_at=? WHERE user_id=? AND credentials=?',
        )
        .run(credentials, updated.expiresAt, link.user_id, link.credentials);
      if (!result.changes) throw bindingChanged();
      bindings.set(link.user_id, { fingerprint: fingerprintOf(credentials), version });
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
      bindingVersion: versionOf(link),
      connection: link
        ? {
            username: link.username,
            bangumiId: link.bangumi_id,
            syncWatched: !!link.sync_watched,
            syncRating: !!link.sync_rating,
            syncCollection: !!link.sync_collection,
          }
        : null,
    };
  }

  async function linkedAccount(userId) {
    requireConfig();
    const link = select.get(userId);
    if (!link) throw new ServiceError(409, '请先绑定 Bangumi 账号', 'BGM_LINK_REQUIRED');
    const token = await accessFor(link);
    function current() {
      const now = select.get(userId);
      if (!now || now.credentials !== token.credentials) throw bindingChanged();
      return now;
    }
    current();
    return {
      userId: link.bangumi_id,
      username: link.username,
      current,
      async request(path, options) {
        current();
        try {
          return await api(path, token.access, options);
        } catch (error) {
          if (error.status === 401) throw authorizationExpired(401);
          throw error;
        }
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

  const pendingCollections = new Map();
  async function confirmNewCollection(account, target, type, rating) {
    // Newly created private collections may not be visible on the first GET.
    for (const wait of [0, 250, 750]) {
      if (wait) await delay(wait);
      try {
        const result = await readCollection(account, target);
        if (
          result?.type === type &&
          result.private === true &&
          (!rating || result.rate === rating.score)
        )
          return result;
      } catch (error) {
        if (error.status !== 404) throw error;
      }
    }
    throw new ServiceError(502, 'Bangumi 尚未确认新收藏');
  }

  function collectionType(userId, id) {
    const row = db
      .prepare('SELECT status FROM collections WHERE user_id=? AND subject_id=?')
      .get(userId, id);
    return { wish: 1, done: 2, doing: 3, hold: 4, dropped: 5 }[row?.status] ?? 3;
  }

  async function ensureCollection(
    account,
    userId,
    id,
    target,
    { jobId, rating, beforeCreate, expectedType } = {},
  ) {
    const key = JSON.stringify([userId, account.userId, id]);
    const previous = pendingCollections.get(key) ?? Promise.resolve();
    const work = previous
      .catch(() => {})
      .then(async () => {
        let remote;
        try {
          remote = await readCollection(account, target);
          if (typeof remote?.private !== 'boolean')
            throw new ServiceError(502, '无法确认 Bangumi 收藏的可见范围');
        } catch (error) {
          if (error.status !== 404) throw error;
          remote = null;
        }
        if (!account.current().sync_collection)
          throw new ServiceError(409, '请在数据页开启 Bangumi 收藏同步');
        if (
          jobId &&
          !db
            .prepare(
              'SELECT 1 FROM bangumi_collection_jobs WHERE user_id=? AND subject_id=? AND request_id=?',
            )
            .get(userId, id, jobId)
        )
          return;
        rating?.check();
        if (
          rating &&
          ((!account.current().sync_rating && !rating.manual) ||
            db
              .prepare(
                'SELECT id FROM overall_ratings WHERE user_id=? AND subject_id=? ORDER BY rated_at DESC,rowid DESC LIMIT 1',
              )
              .get(userId, id)?.id !== rating.id)
        )
          throw new ServiceError(409, '评分或同步设置已变化');
        const type = collectionType(userId, id);
        if (remote) {
          if (rating) {
            if (remote.rate === rating.score) return remote;
            await patchCollection(account, target, { rate: rating.score });
            return readCollection(account, target);
          }
          if (!jobId || remote.type === type) return remote;
          await patchCollection(account, target, { type });
        } else {
          // A pending request may outlive its queue row or a local restore.
          // Never borrow a later shelf value to create a remote collection.
          if (expectedType !== undefined && type !== expectedType)
            throw new ServiceError(409, '收藏已变化，请重新确认');
          beforeCreate?.();
          await account.request(`/v0/users/-/collections/${target}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              type,
              private: true,
              ...(rating ? { rate: rating.score } : {}),
            }),
          });
          return confirmNewCollection(account, target, type, rating);
        }
        const confirmed = await readCollection(account, target);
        if (confirmed?.type !== type) throw new ServiceError(502, 'Bangumi 收藏状态尚未确认');
        return confirmed;
      });
    pendingCollections.set(key, work);
    try {
      return await work;
    } finally {
      if (pendingCollections.get(key) === work) pendingCollections.delete(key);
    }
  }

  async function reviewPreview(userId, noteId) {
    const note = getNote(db, userId, noteId);
    if (note.scope !== 'overall' || !note.published?.body.trim())
      throw new InputError('请先保存有正文的总评版本');
    const subject = db
      .prepare('SELECT bangumi_id,nsfw FROM subjects WHERE id=?')
      .get(note.subjectId);
    if (!subject?.bangumi_id || subject.nsfw) throw new InputError('该作品无法同步到 Bangumi');
    const expectedType = collectionType(userId, note.subjectId);
    const account = await linkedAccount(userId);
    let remote;
    try {
      remote = await readCollection(account, subject.bangumi_id);
    } catch (error) {
      if (error.status !== 404) throw error;
      if (!account.current().sync_collection)
        throw new ServiceError(409, '请在数据页开启收藏同步，或先在 Bangumi 收藏这部作品');
      remote = { private: true, missing: true };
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
          !!remote.missing,
          existing,
        ]),
      )
      .digest('hex');
    const body = bangumiText(local.body);
    if (!body) throw new InputError('总评转换后没有可同步的文字');
    return {
      account,
      subjectId: subject.bangumi_id,
      expectedType,
      local,
      version: note.version,
      preview: {
        token,
        username: account.username,
        targetPrivate: remote.private,
        missing: !!remote.missing,
        existing,
        body,
        allowed: remote.private || local.visibility === 'public',
      },
    };
  }

  // A successful PATCH is provisional until the user's episode list confirms the entire batch.
  async function writeWatched(account, userId, id, target, ids, isCurrent) {
    try {
      await patchAndConfirm(account, userId, id, target, ids, isCurrent);
    } catch (error) {
      onWatched?.(false, error.status ?? 0);
      throw error;
    }
    onWatched?.(true);
  }
  async function patchAndConfirm(account, userId, id, target, ids, isCurrent) {
    const path = `/v0/users/-/collections/${target}/episodes`;
    function guard() {
      if (!account.current().sync_watched || !isCurrent())
        throw new ServiceError(409, '进度或同步设置已变化');
    }
    let repaired = false;
    for (let i = 0; i < ids.length; i += 50) {
      const chunk = ids.slice(i, i + 50);
      const patch = () => {
        guard();
        return account.request(path, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ episode_id: chunk, type: 2 }),
        });
      };
      try {
        await patch();
      } catch (error) {
        if (repaired || ![400, 404].includes(error.status) || !account.current().sync_collection)
          throw error;
        guard();
        // Only create a private collection on confirmed absence. Never change an existing shelf.
        if (
          !db
            .prepare('SELECT 1 FROM subjects WHERE id=? AND bangumi_id=? AND nsfw=0')
            .get(id, target)
        )
          throw error;
        await ensureCollection(account, userId, id, target, { beforeCreate: guard });
        repaired = true;
        await patch();
      }
    }
    for (const wait of [0, 350]) {
      if (wait) await delay(wait);
      guard();
      const waiting = new Set(ids);
      for (let offset = 0; waiting.size;) {
        const page = await account.request(path + '?limit=1000&offset=' + offset);
        if (!Array.isArray(page?.data) || !page.data.length) break;
        for (const x of page.data) if (x.type === 2) waiting.delete(x.episode?.id);
        offset += page.data.length;
        if (!Number.isSafeInteger(page.total) || offset >= page.total || offset >= 10000) break;
      }
      if (!waiting.size) {
        guard();
        return;
      }
    }
    throw new ServiceError(502, '章节读回尚未确认');
  }

  async function deliverWatched(userId, subjectId, requestId, label = '') {
    const started = Date.now();
    try {
      const account = await linkedAccount(userId);
      if (!account.current().sync_watched) return null;
      const pending = db.prepare(`SELECT e.bangumi_id,e.subject_id FROM bangumi_watched_retries q
        JOIN episodes e ON e.id=q.episode_id JOIN subjects s ON s.id=e.subject_id
        JOIN episode_progress p ON p.episode_id=e.id AND p.user_id=q.user_id
        WHERE q.user_id=? AND q.request_id=? AND p.watched=1 AND s.bangumi_id=? ORDER BY e.sort,e.id`);
      const rows = pending.all(userId, requestId, subjectId);
      if (!rows.length) return null;
      const ids = rows.map((r) => r.bangumi_id);
      await writeWatched(account, userId, rows[0].subject_id, subjectId, ids, () => {
        const current = pending.all(userId, requestId, subjectId);
        return (
          current.length === ids.length && current.every((row, i) => row.bangumi_id === ids[i])
        );
      });
      db.prepare('DELETE FROM bangumi_watched_retries WHERE user_id=? AND request_id=?').run(
        userId,
        requestId,
      );
      return {
        ok: true,
        message: label
          ? `${label}已同步 ${ids.length} 集。`
          : `已向 Bangumi 同步 ${ids.length} 集。`,
      };
    } catch (error) {
      console.warn('Bangumi watched sync incomplete', {
        requestId,
        status: error.status ?? null,
        ms: Date.now() - started,
      });
      const transient = !error.status || error.status >= 500 || error.status === 429;
      db.prepare(
        `UPDATE bangumi_watched_retries SET attempts=attempts+1,
        retry_at=CASE WHEN ? THEN max(?, ? + 60000 * (1 << min(attempts, 6))) END
        WHERE user_id=? AND request_id=?`,
      ).run(
        Number(transient),
        Number.isFinite(error.retryAt) ? error.retryAt : 0,
        Date.now(),
        userId,
        requestId,
      );
      const reason = transient
        ? '系统将稍后重试。'
        : [401, 403].includes(error.status)
          ? '请到数据页重新授权。'
          : error.status === 409
            ? '进度或授权已变化，请刷新后核对。'
            : error.status === 400
              ? '请先确认这部番已加入 Bangumi 收藏。如果已经收藏，请核对章节信息。'
              : '请确认这部番已加入 Bangumi 收藏，再从章节页补同步。';
      return {
        ok: false,
        reference: requestId,
        message:
          (label ? label + '未完成同步。' : '已在团子手记保存观看进度，Bangumi 同步未完成。') +
          reason,
      };
    }
  }

  function resumeWatched(userId, id) {
    db.prepare(
      `UPDATE bangumi_watched_retries SET retry_at=? WHERE user_id=? AND retry_at IS NULL
      AND EXISTS(SELECT 1 FROM bangumi_connections WHERE user_id=? AND sync_watched=1 AND sync_collection=1)
      AND episode_id IN (SELECT episode_id FROM episode_progress WHERE user_id=? AND watched=1 AND (? IS NULL OR subject_id=?))`,
    ).run(Date.now(), userId, userId, userId, id, id);
  }
  let deliveringCollections = false;
  const collectionResults = new Map();
  async function deliverCollections() {
    if (!configured || deliveringCollections) return;
    deliveringCollections = true;
    try {
      for (;;) {
        const job = db
          .prepare(
            `SELECT j.*,s.bangumi_id AS target FROM bangumi_collection_jobs j
          JOIN subjects s ON s.id=j.subject_id WHERE retry_at<=? ORDER BY retry_at LIMIT 1`,
          )
          .get(Date.now());
        if (!job) break;
        const keys = [job.user_id, job.subject_id, job.request_id];
        let state = 'failed';
        try {
          const account = await linkedAccount(job.user_id);
          await ensureCollection(account, job.user_id, job.subject_id, job.target, {
            jobId: job.request_id,
          });
          if (
            db
              .prepare('SELECT 1 FROM bangumi_collection_jobs WHERE request_id=? AND user_id=?')
              .get(job.request_id, job.user_id)
          ) {
            resumeWatched(job.user_id, job.subject_id);
          }
          state = 'success';
          onDelivery?.('collection', true);
        } catch (error) {
          onDelivery?.('collection', false, error.status ?? 0);
          console.warn('Bangumi collection sync incomplete', {
            status: error.status,
            attempt: job.attempts + 1,
          });
          if (job.attempts < 6 && ![400, 401, 403].includes(error.status)) {
            const due = Math.max(error.retryAt || 0, Date.now() + 30000 * 2 ** job.attempts);
            db.prepare(
              'UPDATE bangumi_collection_jobs SET attempts=attempts+1,retry_at=? WHERE user_id=? AND subject_id=? AND request_id=?',
            ).run(due, ...keys);
            continue;
          }
        }
        const removed = db
          .prepare(
            'DELETE FROM bangumi_collection_jobs WHERE user_id=? AND subject_id=? AND request_id=?',
          )
          .run(...keys);
        // A superseded or cancelled job must never acknowledge a newer action.
        if (removed.changes) {
          const key = JSON.stringify(keys);
          collectionResults.set(key, state);
          setTimeout(() => collectionResults.delete(key), 120000).unref();
        }
      }
    } finally {
      deliveringCollections = false;
    }
  }

  const ratingsPending = new Map();
  const writeResults = new Map();
  // Only deliverWrites can supply this marker and its matching revalidation callback.
  const queuedReview = Symbol('queued review');
  const currentWrite = db.prepare(
    'SELECT 1 FROM bangumi_writes WHERE request_id=? AND user_id=? AND subject_id=? AND kind=? AND source_id=? AND revision_id IS ? AND manual=?',
  );
  const retryClaim = db.prepare(
    'SELECT retry_at FROM bangumi_rating_retries WHERE user_id=? AND subject_id=? AND rating_id=?',
  );
  let lastClaim = 0;
  function nextRatingLease() {
    lastClaim = Math.max(Date.now() + 120000, lastClaim + 1);
    return lastClaim;
  }
  // Never broaden the ordinary episode write. Only the explicit catch-up
  // action may include already-paused extras with a matching local event.
  const pausedExtras = db.prepare(`SELECT e.id FROM bangumi_watched_retries q
    JOIN episodes e ON e.id=q.episode_id
    JOIN episode_progress p ON p.user_id=q.user_id AND p.episode_id=e.id AND p.subject_id=e.subject_id
    WHERE q.user_id=? AND e.subject_id=? AND e.type<>0 AND q.retry_at IS NULL AND p.watched=1
      AND EXISTS (SELECT 1 FROM watch_events w WHERE w.user_id=p.user_id AND w.subject_id=p.subject_id
        AND w.episode_id=e.id AND w.watched_at=p.updated_at)`);
  function enqueue(userId, subjectId, kind, source, revision, token, manual) {
    const requestId = randomUUID();
    db.prepare(
      `INSERT INTO bangumi_writes
      (user_id,subject_id,kind,request_id,source_id,revision_id,preview_token,manual)
      VALUES(?,?,?,?,?,?,?,?)
      ON CONFLICT(user_id,subject_id,kind) DO UPDATE SET request_id=excluded.request_id,
      source_id=excluded.source_id,revision_id=excluded.revision_id,preview_token=excluded.preview_token,
      manual=excluded.manual,retry_at=0,attempts=0`,
    ).run(userId, subjectId, kind, requestId, source, revision, token, Number(manual));
    return { pending: true, requestId, message: '同步中…' };
  }
  let writing = false;
  const forgetRating = db.prepare(
    'DELETE FROM bangumi_rating_retries WHERE user_id=? AND subject_id=? AND rating_id=? AND retry_at=?',
  );

  return {
    status,
    assertBinding,
    linkedAccount,
    queueRating(userId, subjectId, ratingId, manual = false) {
      const link = configured && select.get(userId);
      if (!link || (!manual && !link.sync_rating)) return null;
      return enqueue(userId, subjectId, 'rating', ratingId, null, null, manual);
    },
    queueReview(userId, noteId, input) {
      object(input, ['token', 'publishedRevisionId']);
      const note = getNote(db, userId, noteId);
      if (!configured || !select.get(userId)) throw new ServiceError(409, '请先绑定 Bangumi');
      if (note.scope !== 'overall' || !note.published?.body.trim())
        throw new InputError('请先保存总评正文');
      const token = input.token;
      if (
        token !== undefined
          ? typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)
          : input.publishedRevisionId !== note.published.id
      )
        throw new ServiceError(409, '请重新确认总评');
      return enqueue(
        userId,
        note.subjectId,
        'review',
        noteId,
        note.published.id,
        token ?? null,
        true,
      );
    },
    writeResult(userId, requestId) {
      const state = writeResults.get(JSON.stringify([userId, requestId]));
      if (state) return { state };
      const job = db
        .prepare('SELECT retry_at FROM bangumi_writes WHERE user_id=? AND request_id=?')
        .get(userId, requestId);
      return job
        ? { state: 'pending', retryAfterMs: Math.max(0, job.retry_at - Date.now()) }
        : { state: 'unknown' };
    },
    async deliverWrites() {
      if (writing || !configured) return;
      writing = true;
      try {
        for (;;) {
          const job = db
            .prepare(
              'SELECT * FROM bangumi_writes WHERE retry_at<=? ORDER BY retry_at,rowid LIMIT 1',
            )
            .get(Date.now());
          if (!job) break;
          let state = 'failed';
          try {
            if (job.kind === 'rating') {
              const result = await this.syncRating(job.user_id, job.subject_id, job.source_id, {
                manual: !!job.manual,
                requestId: job.request_id,
              });
              if (result?.ok) state = 'success';
            } else {
              const check = () => {
                if (
                  !currentWrite.get(
                    job.request_id,
                    job.user_id,
                    job.subject_id,
                    'review',
                    job.source_id,
                    job.revision_id,
                    job.manual,
                  ) ||
                  getNote(db, job.user_id, job.source_id).published?.id !== job.revision_id
                )
                  throw new ServiceError(409, '总评已变化');
              };
              check();
              const input = job.preview_token
                ? { token: job.preview_token }
                : { publishedRevisionId: job.revision_id };
              await this.syncReview(job.user_id, job.source_id, input, check, queuedReview);
              state = 'success';
            }
          } catch (error) {
            onDelivery?.(job.kind, false, error.status ?? 0);
            // A review is an explicit overwrite. Never replay it against a changed remote comment.
            if (
              job.kind === 'rating' &&
              !job.manual &&
              (!error.status ||
                error.status >= 500 ||
                error.status === 429 ||
                (error.status === 404 && select.get(job.user_id)?.sync_collection))
            ) {
              const due = Math.max(
                error.retryAt || 0,
                Date.now() + 60000 * 2 ** Math.min(job.attempts, 6),
              );
              db.prepare(
                'UPDATE bangumi_writes SET retry_at=?,attempts=attempts+1 WHERE request_id=?',
              ).run(due, job.request_id);
              continue;
            }
          }
          if (state === 'success') onDelivery?.(job.kind, true);
          if (
            db.prepare('DELETE FROM bangumi_writes WHERE request_id=?').run(job.request_id).changes
          ) {
            const key = JSON.stringify([job.user_id, job.request_id]);
            writeResults.set(key, state);
            setTimeout(() => writeResults.delete(key), 120000).unref();
          }
        }
      } finally {
        writing = false;
      }
    },
    async retryDueWatched() {
      if (!configured) return;
      const job = db
        .prepare(
          `SELECT q.user_id,q.request_id,s.bangumi_id
        FROM bangumi_watched_retries q JOIN episodes e ON e.id=q.episode_id
        JOIN subjects s ON s.id=e.subject_id WHERE q.retry_at<=? ORDER BY q.retry_at LIMIT 1`,
        )
        .get(Date.now());
      if (!job) return;
      const claimed = db
        .prepare(
          'UPDATE bangumi_watched_retries SET retry_at=? WHERE user_id=? AND request_id=? AND retry_at<=?',
        )
        .run(Date.now() + 120000, job.user_id, job.request_id, Date.now());
      if (!claimed.changes) return;
      await deliverWatched(job.user_id, job.bangumi_id, job.request_id);
    },
    async retryDueRating() {
      if (!configured) return;
      const job = db
        .prepare('SELECT * FROM bangumi_rating_retries WHERE retry_at<=? ORDER BY retry_at LIMIT 1')
        .get(Date.now());
      if (!job) return;
      const lease = nextRatingLease();
      const claimed = db
        .prepare(
          'UPDATE bangumi_rating_retries SET retry_at=? WHERE user_id=? AND subject_id=? AND rating_id=? AND retry_at<=?',
        )
        .run(lease, job.user_id, job.subject_id, job.rating_id, Date.now());
      if (!claimed.changes) return;
      await this.syncRating(job.user_id, job.subject_id, job.rating_id, { retryLease: lease });
    },
    hasPausedExtras(userId, subjectId) {
      return !!pausedExtras.get(userId, subjectId);
    },
    pendingWatched(userId, episodeId) {
      return !!db
        .prepare('SELECT 1 FROM bangumi_watched_retries WHERE user_id=? AND episode_id=?')
        .get(userId, episodeId);
    },
    deliverCollections,
    collectionResult(userId, id, requestId) {
      const state = collectionResults.get(JSON.stringify([userId, id, requestId]));
      if (state) return { state };
      const job = db
        .prepare(
          'SELECT retry_at FROM bangumi_collection_jobs WHERE user_id=? AND subject_id=? AND request_id=?',
        )
        .get(userId, id, requestId);
      if (!job) return { state: 'unknown' };
      return { state: 'pending', retryAfterMs: Math.max(0, job.retry_at - Date.now()) };
    },
    queueCollection(userId, id) {
      if (!configured || !select.get(userId)?.sync_collection) return null;
      const requestId = randomUUID();
      const result = db
        .prepare(
          `INSERT INTO bangumi_collection_jobs(user_id,subject_id,request_id,retry_at)
        SELECT ?,id,?,0 FROM subjects WHERE id=? AND nsfw=0 AND bangumi_id IS NOT NULL
        ON CONFLICT(user_id,subject_id) DO UPDATE SET request_id=excluded.request_id,retry_at=0,attempts=0`,
        )
        .run(userId, requestId, id);
      return result.changes
        ? { pending: true, requestId, message: '同步中…' }
        : { ok: false, message: '该作品无法同步到 Bangumi。' };
    },
    async previewReview(userId, noteId) {
      return (await reviewPreview(userId, noteId)).preview;
    },
    async syncReview(userId, noteId, input, revalidate, source) {
      object(input, ['token', 'publishedRevisionId']);
      const { account, subjectId, expectedType, local, version, preview } = await reviewPreview(
        userId,
        noteId,
      );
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
      if (preview.existing !== preview.body) {
        const started = Date.now();
        try {
          if (preview.missing) {
            const remote = await ensureCollection(account, userId, latest.subjectId, subjectId, {
              // A live queue row blocks shelf restores. A direct call has no such protection.
              expectedType: source === queuedReview ? undefined : expectedType,
              beforeCreate: revalidate,
            });
            revalidate();
            if (
              remote.private !== true ||
              remote.comment ||
              getNote(db, userId, noteId).version !== version
            )
              throw new ServiceError(409, '收藏或总评已变化，请重新预览');
          }
          // Never replay an ambiguous comment write. Only repeat reads while the same revision is current.
          let rejected;
          try {
            await patchCollection(account, subjectId, {
              comment: preview.body,
              ...(preview.targetPrivate ? { private: true } : {}),
            });
          } catch (error) {
            if (error.status && error.status < 500 && error.status !== 400) throw error;
            rejected = error;
          }
          for (const wait of [0, 350, 900]) {
            if (wait) await delay(wait);
            revalidate();
            if (getNote(db, userId, noteId).published?.id !== local.id)
              throw new ServiceError(409, '总评已变化');
            let confirmed;
            try {
              confirmed = await readCollection(account, subjectId);
            } catch (error) {
              if (error.status === 404 || error.status >= 500 || !error.status) continue;
              throw error;
            }
            if (
              confirmed?.comment === preview.body &&
              (!preview.targetPrivate || confirmed.private === true)
            )
              return { ok: true, message: '已同步为 Bangumi 收藏短评。' };
            if (
              rejected?.status === 400 ||
              (confirmed?.comment && confirmed.comment !== preview.existing)
            )
              break;
          }
          throw rejected ?? new ServiceError(502, 'Bangumi 尚未返回刚保存的短评，请稍后核对。');
        } catch (error) {
          const reference = randomUUID();
          console.warn('Bangumi review sync incomplete', {
            reference,
            status: error.status ?? null,
            ms: Date.now() - started,
          });
          throw new ServiceError(
            error.status || 502,
            '短评同步未确认，请稍后核对。参考编号 ' + reference,
          );
        }
      }
      return { ok: true, message: '已同步为 Bangumi 收藏短评。' };
    },
    async syncRating(userId, subjectId, ratingId, { manual = false, requestId, retryLease } = {}) {
      const queued = !!requestId;
      const link = configured ? select.get(userId) : null;
      if (!link || (!manual && !link.sync_rating)) return null;
      const subject = db.prepare('SELECT bangumi_id,nsfw FROM subjects WHERE id=?').get(subjectId);
      const key = [userId, subjectId, ratingId];
      const claim = () => retryClaim.get(...key)?.retry_at;
      // Keep the exact lease even when a newer rating prevents the legacy upsert.
      let lease = retryLease ?? claim() ?? null;
      if (retryLease !== undefined && claim() !== retryLease) return null;
      if (!subject?.bangumi_id || subject.nsfw) {
        forgetRating.run(...key, lease);
        return { ok: false, message: '该作品无法同步到 Bangumi。' };
      }
      // The legacy retry table has no request ID. Use its lease as an attempt
      // identifier, including when the same rating is resubmitted in one tick.
      const automatic = !manual && !queued;
      if (automatic && retryLease === undefined) {
        const fresh = nextRatingLease();
        const saved = db
          .prepare(
            `INSERT INTO bangumi_rating_retries(user_id,subject_id,rating_id,retry_at)
        SELECT user_id,subject_id,id,? FROM overall_ratings WHERE id=? AND id=(
          SELECT id FROM overall_ratings WHERE user_id=? AND subject_id=? ORDER BY rated_at DESC,rowid DESC LIMIT 1
        ) ON CONFLICT(user_id,subject_id) DO UPDATE SET rating_id=excluded.rating_id,
        retry_at=excluded.retry_at,attempts=CASE WHEN rating_id=excluded.rating_id THEN attempts ELSE 0 END`,
          )
          .run(fresh, ratingId, userId, subjectId);
        if (saved.changes) lease = fresh;
      }
      const check = () => {
        if (
          (queued &&
            !currentWrite.get(
              requestId,
              userId,
              subjectId,
              'rating',
              ratingId,
              null,
              Number(manual),
            )) ||
          (automatic && claim() !== lease)
        )
          throw new ServiceError(409, '评分同步任务已取消或被替换');
      };
      const expectedType = collectionType(userId, subjectId);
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
          if (rating?.id !== ratingId) {
            forgetRating.run(...key, lease);
            return null;
          }
          let confirmed;
          if (account.current().sync_collection) {
            confirmed = await ensureCollection(account, userId, subjectId, subject.bangumi_id, {
              expectedType: queued || automatic ? undefined : expectedType,
              rating: { ...rating, manual, check },
            });
          } else {
            check();
            await patchCollection(account, subject.bangumi_id, { rate: rating.score });
            confirmed = await readCollection(account, subject.bangumi_id);
          }
          if (confirmed?.rate !== rating.score) {
            await delay(350);
            confirmed = await readCollection(account, subject.bangumi_id);
          }
          if (confirmed?.rate !== rating.score)
            throw new ServiceError(502, 'Bangumi 评分读回尚未确认');
          forgetRating.run(...key, lease);
          return { ok: true, message: '评分已同步到 Bangumi。' };
        } catch (error) {
          console.warn('Bangumi rating sync incomplete', { status: error.status, manual });
          if (queued) throw error;
          const retry =
            !manual &&
            (!error.status ||
              error.status >= 500 ||
              error.status === 429 ||
              (error.status === 404 && select.get(userId)?.sync_collection));
          if (retry)
            db.prepare(
              `UPDATE bangumi_rating_retries SET attempts=attempts+1,
              retry_at=max(?, ? + 60000 * (1 << min(attempts,6))) WHERE user_id=? AND subject_id=? AND rating_id=? AND retry_at=?`,
            ).run(
              Number.isFinite(error.retryAt) ? error.retryAt : 0,
              Date.now(),
              userId,
              subjectId,
              ratingId,
              lease,
            );
          else if (!manual) forgetRating.run(...key, lease);
          const reason = retry
            ? '系统将稍后重试。'
            : error.status === 404
              ? '请在数据页开启收藏同步，或先在 Bangumi 收藏这部作品。'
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
      // Same session, same outstanding consent. Never move the original deadline or
      // replace a callback already exchanging its single-use code.
      const key = fingerprintOf(session);
      const current = pending.get(userId);
      const bindingVersion = versionOf(select.get(userId));
      const reused = current?.session === key && current.bindingVersion === bindingVersion;
      if (reused && current.used)
        throw new ServiceError(409, '正在完成 Bangumi 授权，请稍后查看绑定状态', 'BGM_AUTH_BUSY');
      const state = reused ? current.state : randomBytes(32).toString('base64url');
      if (!reused)
        pending.set(userId, {
          state,
          session: key,
          bindingVersion,
          expiresAt: time + stateLifetime,
        });
      const url = new URL('/oauth/authorize', oauthOrigin);
      url.search = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: 'write:collection',
        state,
      }).toString();
      return { url: url.href, reused };
    },
    async callback(userId, session, params, revalidate, stage = () => {}) {
      stage('BGM_AUTH_CONFIG');
      requireConfig();
      const attempt = pending.get(userId);
      stage('BGM_AUTH_STATE');
      if (!session || !attempt || attempt.state !== params.get('state') || attempt.used)
        throw new ServiceError(400, 'Bangumi 授权请求已失效');
      stage('BGM_AUTH_SESSION');
      if (attempt.session !== fingerprintOf(session))
        throw new ServiceError(400, '请在发起授权的浏览器中完成绑定');
      stage('BGM_AUTH_EXPIRED');
      if (attempt.expiresAt <= Date.now()) {
        pending.delete(userId);
        throw new ServiceError(400, 'Bangumi 授权已过期');
      }
      attempt.used = true;
      try {
        // Only fixed, local identifiers reach the redirect and operation log.
        stage(params.get('error') === 'access_denied' ? 'BGM_AUTH_DENIED' : 'BGM_AUTH_CODE', true);
        const code = params.get('code');
        if (params.has('error') || !code || code.length > 512)
          throw new ServiceError(400, 'Bangumi 授权没有完成');
        stage('BGM_AUTH_EXCHANGE');
        const tokens = await exchange({
          grant_type: 'authorization_code',
          code,
          state: attempt.state,
        });
        stage('BGM_AUTH_PROFILE');
        const profile = await api('/v0/me', tokens.access);
        if (
          !Number.isSafeInteger(profile?.id) ||
          profile.id < 1 ||
          typeof profile.username !== 'string' ||
          !profile.username ||
          profile.username.length > 200
        )
          throw new ServiceError(502, 'Bangumi 返回的账号信息无效');
        stage('BGM_AUTH_SESSION');
        revalidate();
        stage('BGM_AUTH_CHANGED');
        const previous = select.get(userId);
        if (pending.get(userId) !== attempt || attempt.bindingVersion !== versionOf(previous))
          throw bindingChanged();
        stage('BGM_AUTH_EXPIRED');
        if (attempt.expiresAt <= Date.now()) throw new ServiceError(400, 'Bangumi 授权已过期');
        stage('BGM_AUTH_STORE');
        // Only a continuous renewal of the same numeric account keeps explicit opt-ins.
        const keep = previous?.bangumi_id === profile.id;
        db.prepare(
          `INSERT INTO bangumi_connections(user_id,bangumi_id,username,credentials,expires_at)
          VALUES(?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET bangumi_id=excluded.bangumi_id,
          username=excluded.username,credentials=excluded.credentials,expires_at=excluded.expires_at,
          sync_watched=?,sync_rating=?,sync_collection=?`,
        ).run(
          userId,
          profile.id,
          profile.username,
          seal(userId, profile.id, tokens),
          tokens.expiresAt,
          keep ? previous.sync_watched : 0,
          keep ? previous.sync_rating : 0,
          keep ? previous.sync_collection : 0,
        );
        bindings.delete(userId);
      } finally {
        if (pending.get(userId) === attempt) pending.delete(userId);
      }
    },
    setPreferences(userId, input) {
      requireConfig();
      object(input, ['syncWatched', 'syncRating', 'syncCollection']);
      if (
        !Object.keys(input).length ||
        !Object.values(input).every((value) => typeof value === 'boolean')
      )
        throw new InputError('无效的 Bangumi 同步设置');
      const previous = select.get(userId);
      if (
        !db
          .prepare(
            'UPDATE bangumi_connections SET sync_watched=COALESCE(?,sync_watched),sync_rating=COALESCE(?,sync_rating),sync_collection=COALESCE(?,sync_collection) WHERE user_id=?',
          )
          .run(
            input.syncWatched === undefined ? null : Number(input.syncWatched),
            input.syncRating === undefined ? null : Number(input.syncRating),
            input.syncCollection === undefined ? null : Number(input.syncCollection),
            userId,
          ).changes
      )
        throw new ServiceError(409, '请先绑定 Bangumi 账号');
      if (
        (input.syncCollection && !previous.sync_collection) ||
        (input.syncWatched && !previous.sync_watched)
      )
        resumeWatched(userId, null);
      return status(userId);
    },
    unlink(userId) {
      pending.delete(userId);
      deleteLink.run(userId);
      bindings.delete(userId);
      return status(userId);
    },
    async syncEpisodes(userId, subjectId, { episodeId = null, includeEarlier = false } = {}) {
      const link = configured ? select.get(userId) : null;
      if (!link?.sync_watched) return null;
      const subject = db.prepare('SELECT bangumi_id FROM subjects WHERE id=?').get(subjectId);
      if (!subject?.bangumi_id) return null;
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
          `SELECT e.id,e.bangumi_id FROM episodes e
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
      // Claim both groups before any network wait. Otherwise a later restore
      // or rebind could supply episodes to the second half of this action.
      const batches = transaction(db, () => {
        const groups = [{ label: '正篇', rows: episodes }];
        if (!episodeId)
          groups.push({ label: '特别篇等章节', rows: pausedExtras.all(userId, subjectId) });
        const enqueue =
          db.prepare(`INSERT INTO bangumi_watched_retries(user_id,episode_id,request_id,retry_at)
            VALUES(?,?,?,?) ON CONFLICT(user_id,episode_id) DO UPDATE SET
            request_id=excluded.request_id,retry_at=excluded.retry_at`);
        const due = Date.now() + 120000;
        return groups
          .filter((group) => group.rows.length)
          .map(({ rows, label }) => {
            const requestId = randomUUID();
            for (const ep of rows) enqueue.run(userId, ep.id, requestId, due);
            return { requestId, label };
          });
      });
      if (!batches.length) return null;
      if (batches.length === 1)
        return deliverWatched(userId, subject.bangumi_id, batches[0].requestId);
      const results = [];
      for (const { requestId, label } of batches) {
        const result = await deliverWatched(userId, subject.bangumi_id, requestId, label);
        results.push(result ?? { ok: false, message: label + '任务已取消或被新操作替代。' });
      }
      return {
        ok: results.every((r) => r.ok),
        message: results.map((r) => r.message).join(''),
        reference: results.find((r) => r.reference)?.reference,
      };
    },
  };
}
