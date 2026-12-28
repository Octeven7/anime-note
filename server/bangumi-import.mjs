import { randomUUID, createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { UpstreamError } from './bangumi.mjs';
import { bindingChanged } from './bangumi-connection.mjs';
import { InputError, storeBundle } from './catalog.mjs';
import { transaction } from './database.mjs';
import {
  addRating,
  createNote,
  getNote,
  object,
  publishNote,
  saveDraft,
  ServiceError,
  setCollection,
} from './personal.mjs';

const statuses = [null, 'wish', 'done', 'doing', 'hold', 'dropped'];
const fields = ['collection', 'rating', 'comment'];
const previewLifetime = 15 * 60_000;

// A public read can still be waiting in the client's shared queue when the
// preview expires. Release the user's busy slot even before that queue drains.
async function withinDeadline(task, signal) {
  signal.throwIfAborted();
  let abort;
  const timeout = new Promise((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
  });
  try {
    return await Promise.race([task, timeout]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

// Preview retries the current GET only. Episode reads during apply retain their
// original two-attempt limit. Never rerun a write or a whole import.
async function readPage(work, signal, beforeRetry) {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    if (attempt) beforeRetry?.();
    try {
      const page = work(attempt);
      return await (beforeRetry ? withinDeadline(page, signal) : page);
    } catch (e) {
      const status = e.upstreamStatus ?? e.status;
      const transient = !status || status >= 500 || status === 429;
      const wait = Math.max(attempt ? 1200 : 400, (e.retryAt || 0) - Date.now());
      const limit = beforeRetry && status !== 429 ? 2 : 1;
      if (attempt >= limit || !transient || signal.aborted || wait > 3000 ||
          (status === 429 && !e.retryAt) || e.readFailure === 'invalid' || e instanceof SyntaxError)
        throw e;
      await delay(wait, undefined, { signal });
    }
  }
}

function previewError(error, signal) {
  if (signal.aborted && signal.reason?.code === 'BGM_BINDING_CHANGED') return signal.reason;
  if (signal.aborted || error.readFailure === 'timeout' || error.name === 'TimeoutError')
    return new ServiceError(504, '读取 Bangumi 收藏超时，未生成预览，请重新预览', 'BGM_READ_TIMEOUT');
  if (error.readFailure === 'invalid' || error instanceof SyntaxError)
    return new ServiceError(502, 'Bangumi 收藏列表格式异常，请稍后重新预览', 'BGM_READ_INVALID');
  if (error.readFailure === 'network' || error instanceof TypeError)
    return new ServiceError(502, '暂时无法连接 Bangumi，请稍后重新预览', 'BGM_READ_NETWORK');
  if (error instanceof UpstreamError || (error instanceof ServiceError && error.status >= 500 && !error.code)) {
    const failure = new ServiceError(502, 'Bangumi 暂时无法返回收藏，请稍后重新预览', 'BGM_READ_UPSTREAM');
    failure.upstreamStatus = error instanceof UpstreamError ? error.upstreamStatus : error.status;
    return failure;
  }
  return error;
}
function sourceName(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  return (
    /^(?:https?:\/\/)?(?:www\.)?(?:bgm\.tv|bangumi\.tv|chii\.in)\/user\/([a-z0-9_-]{1,64})\/?(?:[?#].*)?$/i.exec(
      raw,
    )?.[1] ?? raw.replace(/^@/, '')
  );
}
async function loadCollections(loadPage, includePrivate) {
  const items = new Map();
  let total;
  let offset = 0;
  do {
    let page;
    try {
      page = await loadPage(offset);
    } catch (error) {
      const status = error.upstreamStatus ?? error.status;
      if (status === 404 || status === 429) {
        const missing = status === 404;
        const failure = new ServiceError(
          missing ? (includePrivate || offset ? 502 : 422) : 429,
          missing
            ? offset
              ? '收藏列表读取中断，请重新预览'
              : includePrivate
                ? '未找到绑定账号的收藏，请检查授权'
                : '未找到 Bangumi 用户，请填写个人主页地址、用户名或数字 UID，不要填写昵称'
            : 'Bangumi 暂时限制读取，请稍后再试',
          missing
            ? offset
              ? 'BGM_PAGE_MISSING'
              : includePrivate
                ? 'BGM_LINK_MISSING'
                : 'BGM_USER_MISSING'
            : 'BGM_THROTTLED',
          {
            retryAfter: missing
              ? null
              : Math.max(1, Math.ceil(((error.retryAt || Date.now() + 60000) - Date.now()) / 1000)),
          },
        );
        failure.upstreamStatus = status;
        throw failure;
      }
      throw error;
    }
    if (!Array.isArray(page?.data) || !Number.isSafeInteger(page.total) || page.total < 0)
      throw new ServiceError(502, 'Bangumi 收藏列表格式无效', 'BGM_READ_INVALID');
    total ??= page.total;
    if (
      page.total !== total ||
      offset + page.data.length > total ||
      (!page.data.length && offset < total)
    )
      throw new ServiceError(409, 'Bangumi 收藏列表在读取时发生变化，请重新预览');
    for (const row of page.data) {
      if (
        !Number.isSafeInteger(row?.subject_id) ||
        row.subject_id < 1 ||
        row.subject_type !== 2 ||
        !Number.isInteger(row.type) ||
        !statuses[row.type] ||
        items.has(row.subject_id)
      )
        throw new ServiceError(409, 'Bangumi 收藏列表不完整，请重新预览');
      items.set(row.subject_id, {
        bangumiId: row.subject_id,
        title: String(
          row.subject?.name_cn || row.subject?.name || `Bangumi #${row.subject_id}`,
        ).slice(0, 200),
        private: row.private === true,
        excluded:
          !includePrivate && row.private !== false
            ? '非公开收藏'
            : row.subject?.nsfw === true
              ? '受限条目'
              : null,
        collection: statuses[row.type],
        rating: Number.isInteger(row.rate) && row.rate >= 1 && row.rate <= 10 ? row.rate : null,
        comment:
          typeof row.comment === 'string' && row.comment.length <= 100_000
            ? row.comment.trim() || null
            : null,
        invalidComment: typeof row.comment === 'string' && row.comment.length > 100_000,
        episodes: Number.isSafeInteger(row.ep_status) && row.ep_status > 0 ? row.ep_status : null,
      });
    }
    offset += page.data.length;
  } while (offset < total);
  return [...items.values()];
}

function field(remote, local) {
  return {
    remote,
    local,
    state:
      remote === null ? 'absent' : local === null ? 'new' : remote === local ? 'same' : 'conflict',
  };
}

function inspect(db, userId, item) {
  const subject = db.prepare('SELECT id,nsfw FROM subjects WHERE bangumi_id=?').get(item.bangumiId);
  if (item.excluded || subject?.nsfw) return { subject, skipped: item.excluded || '受限条目' };
  const id = subject?.id;
  const collection = id
    ? (db.prepare('SELECT status FROM collections WHERE user_id=? AND subject_id=?').get(userId, id)
        ?.status ?? null)
    : null;
  const rating =
    id && item.rating !== null
      ? db
          .prepare(
            'SELECT id,score FROM overall_ratings WHERE user_id=? AND subject_id=? ORDER BY rated_at DESC,rowid DESC LIMIT 1',
          )
          .get(userId, id)
      : null;
  const noteRow =
    id && item.comment
      ? db
          .prepare(
            `SELECT n.id, CASE WHEN trim(d.body)<>'' THEN d.body ELSE r.body END AS body
      FROM notes n JOIN note_drafts d ON d.note_id=n.id LEFT JOIN note_revisions r ON r.id=n.published_revision_id
      WHERE n.user_id=? AND n.subject_id=? AND n.scope='overall' AND n.deleted_at IS NULL
        AND (trim(d.title)<>'' OR trim(d.body)<>'' OR r.id IS NOT NULL)
      ORDER BY (CASE WHEN trim(d.body)<>'' THEN d.body ELSE r.body END = ?) DESC, n.updated_at DESC,n.rowid DESC LIMIT 1`,
          )
          .get(userId, id, item.comment)
      : null;
  const note = noteRow ? getNote(db, userId, noteRow.id) : null;
  const watched =
    id && (item.episodes || item.authorized)
      ? db
          .prepare(
            'SELECT episode_id,watched FROM episode_progress WHERE user_id=? AND subject_id=? ORDER BY episode_id',
          )
          .all(userId, id)
      : [];
  const prefix =
    id && item.episodes && !watched.length
      ? db
          .prepare(
            'SELECT id,sort FROM episodes WHERE subject_id=? AND type=0 ORDER BY sort,id LIMIT ?',
          )
          .all(id, Math.min(item.episodes + 1, 10_001))
      : [];
  const approximateIds =
    item.episodes &&
    prefix.length >= item.episodes &&
    item.episodes <= 10_000 &&
    prefix.slice(0, item.episodes).every((e, index) => e.sort === index + 1) &&
    prefix[item.episodes]?.sort !== item.episodes
      ? prefix.slice(0, item.episodes).map((e) => e.id)
      : [];
  const local = {
    collection: field(item.collection, collection),
    rating: field(item.rating, rating?.score ?? null),
    comment: field(item.comment, noteRow ? (noteRow.body?.trim() ?? '') : null),
  };
  return { subject, rating, note, watched, approximateIds, local };
}

function publicRow(item, context) {
  const { bangumiId, title, episodes, invalidComment } = item;
  return {
    bangumiId,
    title,
    episodes,
    invalidComment,
    private: item.private,
    availability: context.skipped ? 'skipped' : context.subject ? 'local' : 'missing',
    reason: context.skipped ?? null,
    fields: context.local ?? null,
    progress: context.skipped
      ? null
      : item.authorized
        ? 'exact'
        : !episodes
          ? null
          : !context.subject
            ? 'pending'
            : context.watched.length
              ? 'keep'
              : context.approximateIds.length
                ? 'approximate'
                : 'unmatched',
    watched: context.watched?.filter((row) => row.watched).length ?? 0,
  };
}

function snapshot(context) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        context.subject?.id,
        context.skipped,
        context.local,
        context.rating?.id,
        context.note?.id,
        context.note?.version,
        context.watched,
        context.approximateIds,
      ]),
    )
    .digest('hex');
}

function importReview(db, userId, subjectId, item, username, existing) {
  const title = `Bangumi 收藏短评 · @${username}`;
  const canReplace =
    existing?.draft?.visibility === 'private' &&
    (!existing.published || existing.published.visibility === 'private');
  if (
    canReplace &&
    ['title', 'body'].some((key) => existing.draft[key] !== existing.published?.[key])
  ) {
    // Preserve previously unpublished text before replacing the private draft.
    db.prepare(
      "INSERT INTO note_revisions(id,note_id,version,state,body,scenes,is_public,created_at,title) VALUES(?,?,?,'draft',?,'[]',0,?,?)",
    ).run(
      `revision_${randomUUID()}`,
      existing.id,
      existing.version,
      existing.draft.body,
      existing.draft.updatedAt,
      existing.draft.title,
    );
  }
  const note = canReplace
    ? saveDraft(db, userId, existing.id, {
        expectedVersion: existing.version,
        title: existing.draft.title || title,
        body: item.comment,
        visibility: 'private',
      })
    : createNote(db, userId, {
        subjectId,
        scope: 'overall',
        title,
        body: item.comment,
        visibility: 'private',
      });
  publishNote(db, userId, note.id, { expectedVersion: note.version });
}

async function exactEpisodes(account, subjectId, signal) {
  const items = new Map();
  let total;
  do {
    signal.throwIfAborted();
    const page = await readPage(
      () =>
        account.request(
          `/v0/users/-/collections/${subjectId}/episodes?limit=100&offset=${items.size}`,
          { signal },
        ),
      signal,
    );
    if (!Array.isArray(page?.data) || !Number.isSafeInteger(page.total) || page.total < 0)
      throw new UpstreamError('Bangumi 章节收藏格式无效');
    total ??= page.total;
    if (page.total !== total || (!page.data.length && items.size < total))
      throw new UpstreamError('Bangumi 章节收藏分页已变更');
    for (const row of page.data) {
      const id = row.episode?.id;
      if (!Number.isSafeInteger(id) || id < 1 || ![0, 1, 2, 3].includes(row.type) || items.has(id))
        throw new UpstreamError('Bangumi 章节收藏列表不完整');
      items.set(id, row.type === 2);
    }
    if (items.size > total) throw new UpstreamError('Bangumi 章节收藏分页已变更');
  } while (items.size < total);
  return items;
}

export function bangumiImportService(db, client, connection) {
  const plans = new Map();
  const busy = new Map();
  async function exclusive(userId, key, revalidate, work, controller) {
    const running = busy.get(userId);
    if (running) {
      if (running.key !== key)
        throw new ServiceError(409, '另一项导入正在进行，请等它完成后再操作', 'IMPORT_BUSY');
      const result = await running.task;
      revalidate();
      return result;
    }
    if (busy.size >= 3)
      throw new ServiceError(429, '导入队列已满，请稍后重试', 'IMPORT_CAPACITY', {
        retryAfter: 15,
      });
    const task = Promise.resolve().then(work);
    busy.set(userId, { key, task, controller });
    try {
      return await task;
    } finally {
      if (busy.get(userId)?.task === task) busy.delete(userId);
    }
  }
  function currentPlan(userId, token) {
    const plan = plans.get(userId);
    if (!plan || plan.token !== token || plan.expires <= Date.now())
      throw new ServiceError(409, '导入预览已过期，请重新预览', 'IMPORT_PREVIEW_STALE');
    return plan;
  }
  return {
    invalidateBinding(userId) {
      if (plans.get(userId)?.bindingVersion) plans.delete(userId);
      const running = busy.get(userId);
      // Only private previews are cancellable. Never release an in-flight apply.
      if (running?.controller) {
        busy.delete(userId);
        running.controller.abort(bindingChanged());
      }
    },
    async preview(userId, input, revalidate) {
      object(input, ['username', 'authorized', 'bindingVersion']);
      if (input.authorized !== undefined && typeof input.authorized !== 'boolean')
        throw new InputError('无效导入来源');
      const version = input.authorized ? input.bindingVersion : undefined;
      if (input.authorized) connection.assertBinding(userId, version);
      const controller = input.authorized ? new AbortController() : null;
      const publicUsername = sourceName(input.username);
      if (!input.authorized && !/^[a-z\d_-]{1,64}$/i.test(publicUsername))
        throw new ServiceError(
          400,
          '请填写 Bangumi 个人主页链接、用户名或数字 UID，不要填写昵称或收藏列表链接',
          'BGM_SOURCE_INVALID',
        );
      return exclusive(
        userId,
        input.authorized ? 'authorized:' + version : 'public:' + publicUsername,
        revalidate,
        async () => {
          const deadline = AbortSignal.timeout(65_000);
          const signal = controller ? AbortSignal.any([controller.signal, deadline]) : deadline;
          let account, username, items;
          try {
            signal.throwIfAborted();
            account = input.authorized
              ? await withinDeadline(connection.linkedAccount(userId), signal)
              : null;
            username = account?.username ?? publicUsername;
            let lookup = username;
            items = await loadCollections(
              (offset) =>
                readPage(
                  async (attempt) => {
                    if (!account)
                      return client.publicAnimeCollections(username, offset, signal, attempt);
                    const request = () =>
                      account.request(
                        `/v0/users/${encodeURIComponent(lookup)}/collections?subject_type=2&limit=50&offset=${offset}`,
                        { signal },
                      );
                    try {
                      return await request();
                    } catch (error) {
                      if (
                        offset !== 0 ||
                        error.status !== 404 ||
                        !account.userId ||
                        lookup === String(account.userId)
                      )
                        throw error;
                      signal.throwIfAborted();
                      revalidate();
                      account.current();
                      lookup = String(account.userId);
                      return request();
                    }
                  },
                  signal,
                  () => {
                    revalidate();
                    account?.current();
                  },
                ),
              Boolean(account),
            );
            signal.throwIfAborted();
          } catch (error) {
            throw previewError(error, signal);
          }
          revalidate();
          account?.current();
          const entries = items.map((item) => {
            item.authorized = Boolean(account);
            const context = inspect(db, userId, item);
            return { item, row: publicRow(item, context), snapshot: snapshot(context) };
          });
          const token = randomUUID();
          const time = Date.now();
          for (const [owner, plan] of plans) if (plan.expires <= time) plans.delete(owner);
          plans.delete(userId);
          if (plans.size >= 24) plans.delete(plans.keys().next().value);
          plans.set(userId, {
            token,
            username,
            entries,
            bangumiId: account?.userId,
            bindingVersion: version,
            expires: time + previewLifetime,
          });
          return {
            token,
            username,
            authorized: Boolean(account),
            bindingVersion: version,
            rows: entries.map(({ row }) => row),
          };
        },
        controller,
      );
    },
    async apply(userId, input, revalidate) {
      object(input, [
        'token',
        'bindingVersion',
        'overwrite',
        'approximate',
        'exact',
        'overwriteProgress',
        'episodeSubjects',
      ]);
      object(input.overwrite, fields);
      if (
        typeof input.token !== 'string' ||
        typeof input.approximate !== 'boolean' ||
        !Object.values(input.overwrite).every((entry) => typeof entry === 'boolean') ||
        [input.exact, input.overwriteProgress].some(
          (value) => value !== undefined && typeof value !== 'boolean',
        ) ||
        (input.episodeSubjects !== undefined &&
          (!Array.isArray(input.episodeSubjects) ||
            !input.episodeSubjects.every((id) => Number.isSafeInteger(id) && id > 0)))
      )
        throw new InputError('无效导入选项');
      return exclusive(userId, 'apply:' + JSON.stringify(input), revalidate, async () => {
        const plan = currentPlan(userId, input.token);
        if (plan.bangumiId) {
          if (input.bindingVersion !== plan.bindingVersion) throw bindingChanged();
          connection.assertBinding(userId, plan.bindingVersion);
        }
        const account = plan.bangumiId ? await connection.linkedAccount(userId) : null;
        if (account && account.userId !== plan.bangumiId)
          throw new ServiceError(409, 'Bangumi 绑定已变更，请重新预览', 'IMPORT_PREVIEW_STALE');
        if (plan.result) return plan.result;
        const signal = AbortSignal.timeout(180_000);
        const bundles = new Map();
        const failed = [];
        const exactFailed = [];
        const episodeStates = new Map();
        const selected = input.episodeSubjects ? new Set(input.episodeSubjects) : null;
        if (account && input.exact) {
          const candidates = plan.entries.filter(
            ({ item, row }) =>
              row.availability !== 'skipped' && (!selected || selected.has(item.bangumiId)),
          );
          let stop = false;
          for (const { item } of candidates) {
            if (!stop && !signal.aborted) {
              try {
                if (episodeStates.size || exactFailed.length)
                  await delay(150, undefined, { signal });
                episodeStates.set(
                  item.bangumiId,
                  await exactEpisodes(account, item.bangumiId, signal),
                );
                continue;
              } catch (error) {
                if ([401, 409].includes(error.status)) throw error;
                if (error.status === 429) stop = true;
              }
            }
            exactFailed.push(item.bangumiId);
          }
        }
        let paused = false;
        for (const { item, row } of plan.entries) {
          if (row.availability !== 'missing') continue;
          if (db.prepare('SELECT 1 FROM subjects WHERE bangumi_id=?').get(item.bangumiId)) continue;
          if (!paused && !signal.aborted) {
            try {
              bundles.set(item.bangumiId, await client.subjectBundle(item.bangumiId, signal));
              continue;
            } catch (error) {
              if (error.upstreamStatus === 429) paused = true;
              if (!(error instanceof UpstreamError)) throw error;
            }
          }
          failed.push({ bangumiId: item.bangumiId, title: item.title });
        }
        revalidate();
        account?.current();
        const result = transaction(db, () => {
          const checked = plan.entries.map((entry) => {
            const context = inspect(db, userId, entry.item);
            const newlyAvailable =
              entry.row.availability === 'missing' &&
              !context.skipped &&
              Object.values(context.local).every(({ local }) => local === null) &&
              !context.watched.length;
            if (!newlyAvailable && snapshot(context) !== entry.snapshot)
              throw new ServiceError(
                409,
                '本地记录在预览后已变化，请重新预览',
                'IMPORT_PREVIEW_STALE',
              );
            return { ...entry, context };
          });
          const counts = {
            changed: 0,
            collections: 0,
            ratings: 0,
            comments: 0,
            episodes: 0,
            unmatchedProgress: 0,
            exactChanged: 0,
            exactPreserved: 0,
            exactUnmatched: 0,
          };
          const addProgress = db.prepare('INSERT INTO episode_progress VALUES(?,?,?,1,?)');
          const writeExact = db.prepare(`INSERT INTO episode_progress VALUES(?,?,?,?,?)
            ON CONFLICT(user_id,episode_id) DO UPDATE SET watched=excluded.watched,updated_at=excluded.updated_at`);
          const findEpisode = db.prepare(
            'SELECT id FROM episodes WHERE subject_id=? AND bangumi_id=?',
          );
          const importedAt = new Date().toISOString();
          const markPrivate = db.prepare(
            'INSERT OR IGNORE INTO bangumi_private_subjects VALUES(?,?)',
          );
          for (const { item, context: initial } of checked) {
            if (initial.skipped) continue;
            let context = initial;
            if (!context.subject && bundles.has(item.bangumiId)) {
              try {
                storeBundle(db, bundles.get(item.bangumiId));
              } catch (error) {
                if (!(error instanceof InputError)) throw error;
                failed.push({ bangumiId: item.bangumiId, title: item.title });
                continue;
              }
              context = inspect(db, userId, item);
            }
            if (!context.subject || context.skipped) {
              if (episodeStates.has(item.bangumiId)) exactFailed.push(item.bangumiId);
              continue;
            }
            const id = context.subject.id;
            const shouldWrite = (key) =>
              context.local[key].state === 'new' ||
              (context.local[key].state === 'conflict' && input.overwrite[key]);
            let changed = false;
            if (item.private && (shouldWrite('collection') || shouldWrite('rating')))
              markPrivate.run(userId, id);
            if (shouldWrite('collection')) {
              setCollection(db, userId, id, { status: item.collection });
              counts.collections++;
              changed = true;
            }
            if (shouldWrite('rating')) {
              addRating(db, userId, id, { score: item.rating });
              counts.ratings++;
              changed = true;
            }
            if (shouldWrite('comment')) {
              importReview(db, userId, id, item, plan.username, context.note);
              counts.comments++;
              changed = true;
            }
            const states = episodeStates.get(item.bangumiId);
            if (states) {
              const existing = new Map(
                context.watched.map((row) => [row.episode_id, !!row.watched]),
              );
              for (const [bangumiId, isWatched] of states) {
                const episode = findEpisode.get(id, bangumiId);
                if (!episode) {
                  if (isWatched) counts.exactUnmatched++;
                  continue;
                }
                const value = existing.get(episode.id);
                if (value === isWatched || (value === undefined && !isWatched)) continue;
                if (value !== undefined && !input.overwriteProgress) {
                  counts.exactPreserved++;
                  continue;
                }
                writeExact.run(userId, id, episode.id, Number(isWatched), importedAt);
                counts.exactChanged++;
                changed = true;
              }
            }
            if (!account && input.approximate && context.approximateIds.length) {
              for (const episodeId of context.approximateIds)
                addProgress.run(userId, id, episodeId, importedAt);
              counts.episodes += context.approximateIds.length;
              changed = true;
            }
            if (
              !account &&
              input.approximate &&
              item.episodes &&
              !context.approximateIds.length &&
              !context.watched.length
            )
              counts.unmatchedProgress++;
            if (changed) counts.changed++;
          }
          const failures = new Set(exactFailed);
          return {
            ...counts,
            failed,
            exactFailed: plan.entries
              .filter(({ item }) => failures.has(item.bangumiId))
              .map(({ item }) => ({ bangumiId: item.bangumiId, title: item.title })),
          };
        });
        plan.result = result;
        return result;
      });
    },
  };
}
