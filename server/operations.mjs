import os from 'node:os';
import { createHash } from 'node:crypto';
import { readFileSync, statfsSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';
import { transaction } from './database.mjs';
import { watchlistRoute } from './watchlists.mjs';
import { brokenTerms } from './search-terms.mjs';
import { bangumiCallbackPath } from './bangumi-connection.mjs';
import { fixedCode, OTHER_CODE } from './operation-codes.mjs';

// Only accept fixed-size RGB pixels. No user-controlled file headers or metadata.
export function avatarPng(rgb) {
  if (typeof rgb !== 'string' || rgb.length !== 65536 || !/^[A-Za-z0-9+/]+$/.test(rgb)) return null;
  const raw = Buffer.from(rgb, 'base64'),
    lines = Buffer.alloc(128 * 385);
  for (let y = 0; y < 128; y++) raw.copy(lines, y * 385 + 1, y * 384, (y + 1) * 384);
  function chunk(name, data) {
    const buf = Buffer.alloc(data.length + 12);
    buf.writeUInt32BE(data.length);
    buf.write(name, 4);
    data.copy(buf, 8);
    buf.writeUInt32BE(crc32(buf.subarray(4, -4)), buf.length - 4);
    return buf;
  }
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.from('00000080000000800802000000', 'hex')),
    chunk('IDAT', deflateSync(lines)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function sample() {
  let rx = null,
    tx = null,
    available = os.freemem(),
    disk = null;
  try {
    const dev = readFileSync('/proc/net/dev', 'utf8');
    rx = tx = 0;
    for (const line of dev.trim().split('\n').slice(2)) {
      const [name, fields] = line.split(':');
      if (name.trim() === 'lo') continue;
      const a = fields.trim().split(/\s+/).map(Number);
      rx += a[0];
      tx += a[8];
    }
    available =
      Number(readFileSync('/proc/meminfo', 'utf8').match(/MemAvailable:\s+(\d+)/)[1]) * 1024;
  } catch {
    /* Non-Linux development host */
  }
  try {
    const f = statfsSync('/');
    disk = 1 - f.bavail / f.blocks;
  } catch {
    /* unavailable */
  }
  const cpu = os.cpus().map((c) => c.times);
  return {
    time: performance.now(),
    idle: cpu.reduce((a, t) => a + t.idle, 0),
    total: cpu.flatMap(Object.values).reduce((a, b) => a + b, 0),
    rx,
    tx,
    disk,
    memory: 1 - available / os.totalmem(),
  };
}

// Only return known route templates. Never store query strings, raw IDs or user text.
export const routeTemplates = [
  ...['start', 'state', 'upload', 'status', 'disconnect'].map((k) => '/api/desktop/' + k),
  '/api/me/desktop/approve',
  '/api/integrations/bangumi/oauth/callback',
  ...['register', 'password-reset'].flatMap((k) => [
    `/api/auth/${k}/request`,
    `/api/auth/${k}/confirm`,
  ]),
  '/api/calendar/refresh',
  '/api/posters/prefetch',
  '/api/posters/diagnostics',
  '/api/avatars/:user',
  '/api/integrations/bangumi/subjects/:subject',
  '/api/integrations/bangumi/subjects/:subject/refresh',
  ...[
    'announcements',
    'feedback',
    'series-feedback',
    'share-card',
    'collections',
    'stats',
    'trash',
    'following',
    'following/:user',
    'notifications/:id',
    'impressions/:note/replies/:reply',
    'backup/status',
    'bangumi/connection',
    'bangumi/connect',
    'bangumi/writes/:id',
    'bangumi/reviews/:id',
    'bangumi/ratings/:id',
    'bangumi/episodes/:id',
    'account/password',
    'account/delete',
    'account/email',
    'account/email/request',
    'account/email/confirm',
    'admin/announcements',
    'admin/announcements/:id',
    'admin/feedback',
    'admin/feedback/:id',
    'admin/handbooks',
    'admin/handbooks/:id',
    'admin/invites/:invite',
    'admin/search-terms/preview',
    'admin/series/search',
    'admin/series/guides',
    'admin/series/feedback',
  ].map((k) => '/api/me/' + k),
  '/api/auth/session',
  '/api/auth/login',
  '/api/auth/logout',
  '/api/auth/redeem',
  '/api/auth/email/status',
  '/api/auth/register/:action',
  '/api/auth/password-reset/:action',
  '/api/calendar',
  '/api/catalog',
  '/api/catalog/tags',
  '/api/catalog/companion',
  '/api/catalog/:subject',
  '/api/catalog/:subject/impressions',
  '/api/catalog/:subject/community-rating',
  '/api/users/:user',
  '/api/posters/:poster',
  '/api/impressions/:note/replies',
  '/api/me/admin/dashboard',
  '/api/me/admin/invites',
  '/api/me/backup',
  '/api/me/backup/parts',
  '/api/me/backup/restore',
  '/api/me/backup/sync',
  '/api/me/backup/watchlists',
  '/api/me/backup/watchlists/preview',
  '/api/me/backup/watchlists/confirm',
  '/api/me/watchlists',
  ...['query', 'memberships', 'changes', 'undo', 'receipts', 'capabilities'].map(
    (k) => '/api/me/watchlists/' + k,
  ),
  '/api/me/watchlists/:list',
  ...['items', 'pick', 'candidates'].map((k) => '/api/me/watchlists/:list/' + k),
  '/api/me/companion',
  '/api/me/companion/:note/images',
  '/api/me/avatar',
  '/api/me/notes',
  '/api/me/notes/:note',
  ...['draft', 'publish', 'unpublish', 'restore', 'history', 'images'].map(
    (k) => '/api/me/notes/:note/' + k,
  ),
  ...[
    'ratings',
    'collection',
    'progress',
    'notebook',
    'episodes/:episode',
    'episodes/:episode/quick-record',
  ].map((k) => '/api/me/subjects/:subject/' + k),
  '/api/me/preferences',
  '/api/me/notifications',
  '/api/me/impressions/:note/replies',
  '/api/me/impressions/:note/like',
  '/api/me/bangumi',
  '/api/me/bangumi/:action',
  '/api/me/bangumi/:action/:id',
  '/api/me/account/:action',
  '/api/me/import/bangumi/preview',
  '/api/me/import/bangumi/apply',
  '/api/me/admin/search-terms',
  '/api/me/admin/search-terms/:term',
  '/api/me/admin/series/:subject',
  '/api/me/admin/series/:subject/:target',
  '/api/catalog/:subject/series',
  '/api/me/import/bangumi/:action',
];
const otherRoute = '其他接口';
const routes = routeTemplates.map((template) => [
  new RegExp('^' + template.replace(/:\w+/g, '[^/]+') + '$'),
  template,
]);
const actions = [
  [/\/me\/companion$/, '陪看回传'],
  [/\/posters\//, '获取海报'],
  [/\/catalog\//, '番剧资料'],
  [/\/users\//, '用户主页'],
  [/\/admin\/dashboard$/, '转为私密'],
  [/\/admin\/search-terms/, '搜索词维护'],
  [/\/avatar$/, '头像'],
  [/\/backup\/restore$/, '备份预检或恢复'],
  [/\/backup\/parts$/, '备份截图分批上传'],
  [/\/import\/bangumi\/preview$/, '收藏导入预览'],
  [/\/import\/bangumi\/apply$/, '确认收藏导入'],
  [/\/bangumi\/connect$/, '发起 Bangumi 授权'],
  [/\/bangumi\//, 'Bangumi 同步'],
  [/\/notes\/[^/]+\/draft$/, '编辑草稿'],
  [/\/publish$/, '发布笔记'],
  [/\/unpublish$/, '撤回笔记'],
  [/\/restore$/, '恢复笔记'],
  [/\/notes$/, '新建笔记'],
  [/\/notes\//, '笔记操作'],
  [/\/preferences$/, '隐私设置'],
  [/\/following\//, '关注操作'],
  [/\/quick-record$/, '快速记录'],
  [/\/ratings/, '评分'],
  [/\/collection/, '收藏'],
  [/\/episodes\//, '观看记录'],
  [/\/replies/, '评论'],
  [/\/like/, '点赞'],
  [/\/auth\//, '账号验证'],
];
const actionNames = new Set([
  ...actions.map(([, name]) => name),
  '查看管理后台',
  '管理后台请求',
  '备份同步核对',
  '删除笔记',
  'Bangumi 授权回调',
  '接口请求',
]);
const methods = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
const knownRoutes = new Set([...routeTemplates, otherRoute]);
const httpStatus = (value) =>
  Number.isInteger(value) && value >= 100 && value <= 599 ? value : null;
// Rows can outlive the version that wrote them, so check every text column again on the way out.
const safeRow = (row) => ({
  ...row,
  action: actionNames.has(row.action) ? row.action : '其他操作',
  method: row.method === null || methods.has(row.method) ? row.method : 'OTHER',
  route: row.route === null || knownRoutes.has(row.route) ? row.route : otherRoute,
  code: fixedCode(row.code),
  upstream: httpStatus(row.upstream),
});
const outOfScope = `reason IN ('只支持动画条目','当前版本不导入 R18 详情')`;
const parked = `(reason='Bangumi 条目已重定向' OR reason LIKE 'Bangumi 请求失败（404）%' OR ${outOfScope})`;
export function monitor(db) {
  let last = sample(),
    metrics = {},
    cleanup = 0;
  // In-memory counters include successful reads and every autosave, independent of audit log merging.
  const dayStart = (now) => Math.floor((now + 28800000) / 86400000) * 86400000 - 28800000;
  const startedAt = Date.now();
  let rates;
  function counters(now) {
    const since = Math.max(startedAt, dayStart(now));
    if (rates?.since !== since)
      rates = {
        since,
        read: { ok: 0, total: 0 },
        write: { ok: 0, total: 0 },
        watched: { ok: 0, total: 0 },
        collection: { ok: 0, total: 0 },
        rating: { ok: 0, total: 0 },
        review: { ok: 0, total: 0 },
      };
    return rates;
  }
  function record(key, ok, status) {
    const row = counters(Date.now())[key];
    row.total++;
    if (ok) row.ok++;
    else if (Number.isInteger(status)) row.lastFailure = { status, at: Date.now() };
  }
  function observe(req, res, path) {
    let actor = null,
      draftTarget = null;
    const started = performance.now();
    const action =
      path === '/api/me/admin/dashboard' && req.method !== 'POST'
        ? '查看管理后台'
        : path === '/api/me/backup/sync'
          ? '备份同步核对'
          : req.method === 'DELETE' && /^\/api\/me\/notes\/[^/]+$/.test(path)
            ? '删除笔记'
            : actions.find(([pattern]) => pattern.test(path))?.[1];
    res.once('finish', () => {
      try {
        const now = Date.now(),
          status = res.statusCode;
        const read =
          req.method === 'GET' ||
          req.method === 'HEAD' ||
          watchlistRoute(req.method, path)?.write === false;
        const callback = path === bangumiCallbackPath && req.method === 'GET' && status === 303;
        if (
          path.startsWith('/api/') &&
          !(read && (path === '/api/health' || path === '/api/me/admin/dashboard'))
        )
          record(read ? 'read' : 'write', status < 400);
        if (
          actor &&
          !callback &&
          status < 400 &&
          !path.startsWith('/api/me/admin/') &&
          path !== '/api/me/account/delete'
        )
          db.prepare(
            `INSERT INTO activity VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET seen=excluded.seen WHERE seen<? OR date(seen/1000,'unixepoch','+8 hours')<>date(?/1000,'unixepoch','+8 hours')`,
          ).run(actor, now, now - 60000, now);
        if (
          status >= 400 ||
          callback ||
          (actor && req.method !== 'GET' && action && path !== '/api/me/companion')
        ) {
          const key =
            status < 400 && draftTarget
              ? createHash('sha256')
                  .update(
                    JSON.stringify([Math.floor((now + 28800000) / 86400000), actor, draftTarget]),
                  )
                  .digest('hex')
              : null;
          const route = callback
            ? bangumiCallbackPath
            : (routes.find(([re]) => re.test(path))?.[1] ?? otherRoute);
          db.prepare(
            `INSERT INTO operations(actor,action,status,at,method,route,code,upstream,elapsed,edit_key) VALUES(?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(actor,edit_key) DO UPDATE SET times=operations.times+1,at=excluded.at,elapsed=excluded.elapsed`,
          ).run(
            actor,
            callback ? 'Bangumi 授权回调' : (action ?? '接口请求'),
            status,
            now,
            methods.has(req.method) ? req.method : 'OTHER',
            route,
            fixedCode(res.operationCode),
            httpStatus(res.operationUpstream),
            Math.round(performance.now() - started),
            key,
          );
          if (now > cleanup) {
            db.prepare('DELETE FROM operations WHERE at<?').run(now - 30 * 86400000);
            cleanup = now + 3600000;
          }
        }
      } catch {
        console.warn('操作统计写入失败');
      }
    });
    return (id, target) => {
      actor = id;
      draftTarget = target;
    };
  }
  function dashboard(page, logPage, previous) {
    const now = Date.now(),
      current = sample(),
      seconds = (current.time - last.time) / 1000;
    if (seconds >= 1) {
      const rate = (k) =>
        current[k] === null || last[k] === null
          ? null
          : Math.max(0, current[k] - last[k]) / seconds;
      metrics = {
        rx: rate('rx'),
        tx: rate('tx'),
        cpu: 1 - (current.idle - last.idle) / (current.total - last.total),
      };
      last = current;
    }
    const start = dayStart(now);
    const list = db
      .prepare(
        `WITH published AS (
 SELECT r.id,r.title,r.body,n.user_id,r.created_at FROM notes n JOIN note_revisions r ON n.published_revision_id=r.id
 WHERE n.deleted_at IS NULL AND r.is_public=1 AND r.state='published' AND n.user_id<>'local-user')
 SELECT '笔记' kind,id,title,body,user_id actor,created_at stamp FROM published
 UNION ALL SELECT '评论',x.id,'',x.body,x.user_id,x.created_at FROM impression_replies x JOIN published p ON p.id=x.revision_id WHERE x.id NOT IN (SELECT id FROM hidden_replies)
 UNION ALL SELECT '头像',cast(updated AS TEXT),'','',user_id,datetime(updated/1000,'unixepoch') FROM avatars WHERE hidden=0 AND user_id<>'local-user'
 ORDER BY stamp DESC,id LIMIT 11 OFFSET ?`,
      )
      .all(page * 10);
    // Revisions and replies are immutable. Avoid resending unchanged public text on each poll.
    const tag = createHash('sha256')
      .update(JSON.stringify(list.map((x) => [x.kind, x.id, x.actor])))
      .digest('hex');
    // One read keeps the totals and the source breakdown on the same snapshot.
    const { webBatches, webRecords, desktopBatches, desktopRecords, ...companion } = db
      .prepare(
        `
      SELECT count(*) month, count(*) FILTER(WHERE at>=:day) today,
        count(DISTINCT actor) FILTER(WHERE at>=:day) users,
        coalesce(sum(items) FILTER(WHERE at>=:day),0) records,
        count(*) FILTER(WHERE at>=:day AND route='/api/me/companion') webBatches,
        coalesce(sum(items) FILTER(WHERE at>=:day AND route='/api/me/companion'),0) webRecords,
        count(*) FILTER(WHERE at>=:day AND route='/api/desktop/upload') desktopBatches,
        coalesce(sum(items) FILTER(WHERE at>=:day AND route='/api/desktop/upload'),0) desktopRecords
      FROM operations WHERE items IS NOT NULL AND status BETWEEN 200 AND 299
        AND action='陪看回传' AND at>=:since`,
      )
      .get({ day: start, since: now - 30 * 86400000 });
    const companionSources = {
      web: { batches: webBatches, records: webRecords },
      desktop: { batches: desktopBatches, records: desktopRecords },
    };
    // HTTP 303 means the browser was redirected, not that binding succeeded.
    const bangumiOAuth = {
      starts: 0,
      reused: 0,
      callbacks: 0,
      connected: 0,
      failed: 0,
      byCode: {},
    };
    const outcomes = db
      .prepare(
        `
      SELECT code,count(*) n FROM operations WHERE at>=? AND
      ((status=303 AND route=?) OR (status=200 AND code IN ('BGM_AUTH_STARTED','BGM_AUTH_REUSED')))
      GROUP BY code`,
      )
      .all(now - 30 * 86400000, bangumiCallbackPath);
    for (const { code, n } of outcomes) {
      if (code === 'BGM_AUTH_STARTED') bangumiOAuth.starts = n;
      else if (code === 'BGM_AUTH_REUSED') bangumiOAuth.reused = n;
      else {
        const key = code === null ? OTHER_CODE : fixedCode(code);
        bangumiOAuth.byCode[key] = (bangumiOAuth.byCode[key] ?? 0) + n;
        bangumiOAuth.callbacks += n;
        if (key === 'BGM_AUTH_CONNECTED') bangumiOAuth.connected = n;
        else bangumiOAuth.failed += n;
      }
    }
    const action = `CASE WHEN o.method IS NULL AND o.status>=400 AND o.action='转为私密' THEN '管理后台请求' ELSE o.action END`;
    // Accounts appear by ID only. Display names are free text.
    const logs = (failed) =>
      db
        .prepare(
          `SELECT o.id,${action} action,o.at,o.status,u.role,o.actor,o.method,o.route,o.code,o.upstream,o.elapsed,o.times,o.items FROM operations o LEFT JOIN users u ON u.id=o.actor WHERE ${failed ? 'status>=400 AND o.at>=?' : 'status<400'} ORDER BY o.at DESC,o.id DESC LIMIT 21 OFFSET ?`,
        )
        .all(...(failed ? [start, 0] : [logPage * 20]))
        .map(safeRow);
    // A rolling day, so problems from late evening are still there after midnight. Repeats are
    // merged before the limit and crashes come first, so scanners cannot push them out.
    // With a single max(), SQLite takes id and elapsed from the latest row of each group.
    const since = now - 86400000;
    const failures = {
      since,
      ...db
        .prepare(
          `SELECT count(*) total,count(*) FILTER(WHERE status=500) crashed,
        max(at) FILTER(WHERE status=500) crashedAt FROM operations WHERE at>=? AND status>=400`,
        )
        .get(since),
      groups: db
        .prepare(
          `SELECT o.id,${action} action,max(o.at) at,o.status,u.role,o.actor,o.method,o.route,o.code,o.upstream,o.elapsed,sum(o.times) times
      FROM operations o LEFT JOIN users u ON u.id=o.actor WHERE o.at>=? AND o.status>=400
      GROUP BY o.actor,o.action,o.method,o.route,o.status,o.code,o.upstream
      ORDER BY CASE WHEN o.status=500 THEN 0 WHEN o.status>500 OR o.status IN (408,413) THEN 1
        WHEN o.actor IS NOT NULL THEN 2 WHEN o.status IN (401,404,429) THEN 4 ELSE 3 END,
        max(o.at) DESC,o.id DESC LIMIT 100`,
        )
        .all(since)
        .map(safeRow),
    };
    return {
      ...metrics,
      rates: structuredClone(counters(now)),
      companion,
      companionSources,
      bangumiOAuth,
      openFeedback: db.prepare("SELECT count(*) n FROM feedback WHERE status='open'").get().n,
      brokenTerms: brokenTerms(db),
      catalogErrors: db
        .prepare(
          // Redirected and removed entries are retried weekly forever. Listed last, they
          // cannot hide a failure that may need attention.
          `SELECT bangumi_id subject,attempts,retry_at retry,CASE
             WHEN reason='Bangumi 条目已重定向' THEN '上游条目已重定向，保留原资料'
             WHEN reason LIKE 'Bangumi 请求失败（404）%' THEN '上游条目不可用（404）'
             WHEN ${outOfScope} THEN '条目不在收录范围，保留原资料'
             WHEN reason LIKE '无法连接%' THEN '连接失败' ELSE '目录更新失败'
           END reason,${parked} parked FROM detail_failures ORDER BY ${parked},attempts DESC,retry_at,bangumi_id LIMIT 5`,
        )
        .all(),
      syncQueues: db
        .prepare(
          `SELECT (SELECT count(*) FROM bangumi_collection_jobs) collections,
      (SELECT count(*) FROM bangumi_writes)+(SELECT count(*) FROM bangumi_rating_retries) writes,
      (SELECT count(*) FROM bangumi_watched_retries WHERE retry_at IS NOT NULL) progress`,
        )
        .get(),
      stalledAttempts: db
        .prepare('SELECT max(attempts) n FROM bangumi_watched_retries WHERE retry_at IS NULL')
        .get().n,
      now,
      disk: current.disk,
      memory: current.memory,
      ...db
        .prepare(
          `SELECT count(*) users,count(a.seen) FILTER(WHERE a.seen>=?) active FROM account_credentials c JOIN users u ON c.user_id=u.id LEFT JOIN activity a ON a.user_id=u.id WHERE u.role='member'`,
        )
        .get(start),
      ...db
        .prepare(
          `SELECT count(*) total,count(c.succeeded_at) FILTER(WHERE c.succeeded_at>?) fresh FROM subjects s LEFT JOIN catalog_refresh c ON c.subject_id=s.id WHERE s.nsfw=0`,
        )
        .get(now - 86400000),
      cooldown: db.prepare('SELECT until_at FROM detail_cooldown WHERE until_at>?').get(now)
        ?.until_at,
      failed: db.prepare('SELECT count(*) n FROM detail_failures').get().n,
      catalogParked: db.prepare(`SELECT count(*) n FROM detail_failures WHERE ${parked}`).get().n,
      watched: db
        .prepare('SELECT count(*) n FROM bangumi_watched_retries WHERE retry_at IS NULL')
        .get().n,
      list: previous === tag ? undefined : list,
      tag,
      failuresToday: db
        .prepare('SELECT count(*) n FROM operations WHERE at>=? AND status>=400')
        .get(start).n,
      logs: logs(false),
      errors: logs(true),
      failures,
    };
  }
  return {
    observe,
    dashboard,
    onDelivery: record,
    onWatched: (ok, status) => record('watched', ok, status),
  };
}

export function restrict(db, { kind, id, actor }) {
  if (typeof id !== 'string' || typeof actor !== 'string') return false;
  return transaction(db, () => {
    if (kind === '头像')
      return !!db
        .prepare(
          'UPDATE avatars SET hidden=1 WHERE hidden=0 AND user_id=? AND cast(updated AS TEXT)=?',
        )
        .run(actor, id).changes;
    if (kind === '评论')
      return !!db
        .prepare(
          `INSERT OR IGNORE INTO hidden_replies SELECT x.id FROM impression_replies x JOIN notes n ON n.published_revision_id=x.revision_id JOIN note_revisions r ON r.id=x.revision_id WHERE x.id=? AND x.user_id=? AND n.deleted_at IS NULL AND r.is_public=1`,
        )
        .run(id, actor).changes;
    if (kind !== '笔记') return false;
    const note = db
      .prepare(
        `SELECT n.id FROM notes n JOIN note_revisions r ON n.published_revision_id=r.id WHERE r.id=? AND n.user_id=? AND n.deleted_at IS NULL AND r.is_public=1`,
      )
      .get(id, actor);
    if (!note) return false;
    const t = new Date().toISOString();
    db.prepare(
      'UPDATE notes SET published_revision_id=NULL,version=version+1,updated_at=? WHERE id=?',
    ).run(t, note.id);
    db.prepare(
      'UPDATE note_drafts SET is_public=0,updated_at=? WHERE note_id=? AND is_public=1',
    ).run(t, note.id);
    db.prepare('UPDATE note_revisions SET is_public=0 WHERE id=?').run(id);
    return true;
  });
}
