// Explains failed requests on the admin page: what was attempted, why it failed, whether to act.
// Everything shown comes from the tables below. Unknown codes and routes get a general sentence.
import { bangumiAuthLabels, bangumiErrorLabels } from './bangumiAuthStats.ts';

export type Failure = {
  id: number;
  actor: string | null;
  role?: string | null;
  action: string;
  status: number;
  at: number;
  method: string | null;
  route: string | null;
  code: string | null;
  elapsed: number | null;
  upstream: number | null;
  /** Repeats already merged by the server. */
  times?: number;
};
export type Level = 'bad' | 'wait' | 'ok';
export type FailureGroup = {
  row: Failure;
  times: number;
  operation: string;
  reason: string;
  level: Level;
  who: string;
};
export type FailureSource = {
  /** Last 24 hours. Older servers only send today's latest rows in `errors`. */
  failures?: { total: number; crashed: number; crashedAt: number | null; groups: Failure[] };
  errors?: Failure[];
  failuresToday?: number;
};

const bangumiLink = {
  GET: '查看 Bangumi 绑定',
  PUT: '修改 Bangumi 同步设置',
  DELETE: '解绑 Bangumi',
};
// Route templates come from server/operations.mjs. A string covers every method.
export const operations: Record<string, string | Record<string, string>> = {
  '/api/auth/session': '检查登录状态',
  '/api/auth/login': '登录',
  '/api/auth/logout': '退出登录',
  '/api/auth/redeem': '用邀请码注册',
  '/api/auth/email/status': '检查邮箱注册是否开放',
  '/api/auth/register/request': '邮箱注册，发送确认邮件',
  '/api/auth/register/confirm': '邮箱注册，打开确认链接',
  '/api/auth/register/:action': '邮箱注册',
  '/api/auth/password-reset/request': '找回密码，发送邮件',
  '/api/auth/password-reset/confirm': '找回密码，设置新密码',
  '/api/auth/password-reset/:action': '找回密码',
  '/api/integrations/bangumi/oauth/callback': 'Bangumi 授权返回',
  '/api/desktop/start': 'PotPlayer 客户端申请连接',
  '/api/desktop/state': 'PotPlayer 客户端检查连接',
  '/api/desktop/upload': 'PotPlayer 客户端上传陪看记录',
  '/api/desktop/status': 'PotPlayer 客户端核对保存结果',
  '/api/desktop/disconnect': 'PotPlayer 客户端断开连接',
  '/api/me/desktop/approve': '填写客户端连接码',
  '/api/calendar': '打开放送表',
  '/api/calendar/refresh': '刷新放送表',
  '/api/catalog': '搜索或浏览番剧',
  '/api/catalog/tags': '搜索标签',
  '/api/catalog/companion': '陪看搜索番剧',
  '/api/catalog/:subject': '打开番剧详情',
  '/api/catalog/:subject/series': '查看系列关联',
  '/api/catalog/:subject/impressions': '查看公开感想',
  '/api/catalog/:subject/community-rating': '查看站内评分',
  '/api/integrations/bangumi/subjects/:subject': '从 Bangumi 载入番剧',
  '/api/integrations/bangumi/subjects/:subject/refresh': '手动刷新番剧资料',
  '/api/users/:user': '打开用户主页',
  '/api/avatars/:user': '加载头像',
  '/api/posters/:poster': '加载海报',
  '/api/posters/prefetch': '预加载海报',
  '/api/posters/diagnostics': '查看海报诊断',
  '/api/impressions/:note/replies': '查看感想回复',
  '/api/me/avatar': '更换头像',
  '/api/me/preferences': { GET: '读取隐私设置', '*': '保存隐私设置' },
  '/api/me/following': '查看关注列表',
  '/api/me/following/:user': { DELETE: '取消关注', '*': '关注用户' },
  '/api/me/notifications': '查看通知',
  '/api/me/notifications/:id': '标记通知已读',
  '/api/me/impressions/:note/like': { DELETE: '取消点赞', '*': '点赞感想' },
  '/api/me/impressions/:note/replies': '回复感想',
  '/api/me/impressions/:note/replies/:reply': '删除回复',
  '/api/me/announcements': { GET: '读取公告', '*': '标记公告已读' },
  '/api/me/feedback': { GET: '查看自己的反馈', '*': '提交反馈' },
  '/api/me/series-feedback': '提交系列反馈',
  '/api/me/share-card': '生成分享卡片',
  '/api/me/collections': '打开追番列表',
  '/api/me/stats': '查看观看统计',
  '/api/me/trash': '打开回收站',
  '/api/me/notes': { GET: '打开笔记列表', '*': '新建笔记' },
  '/api/me/notes/:note': { GET: '打开笔记', DELETE: '删除笔记', '*': '修改笔记' },
  '/api/me/notes/:note/draft': '保存笔记草稿',
  '/api/me/notes/:note/publish': '保存为正式笔记',
  '/api/me/notes/:note/unpublish': '撤回笔记',
  '/api/me/notes/:note/restore': '从回收站恢复笔记',
  '/api/me/notes/:note/history': '查看笔记历史版本',
  '/api/me/notes/:note/images': '加载笔记名场面',
  '/api/me/subjects/:subject/ratings': '给番剧评分',
  '/api/me/subjects/:subject/collection': '修改收藏状态',
  '/api/me/subjects/:subject/progress': '修改观看进度',
  '/api/me/subjects/:subject/notebook': '打开番剧手记',
  '/api/me/subjects/:subject/episodes/:episode': '标记单集看过',
  '/api/me/subjects/:subject/episodes/:episode/quick-record': '快速记录单集',
  '/api/me/watchlists': { GET: '打开片单总览', '*': '新建片单' },
  '/api/me/watchlists/query': '查找片单作品',
  '/api/me/watchlists/memberships': '查看作品所属片单',
  '/api/me/watchlists/changes': '修改片单作品',
  '/api/me/watchlists/undo': '撤销片单修改',
  '/api/me/watchlists/receipts': '核对片单保存结果',
  '/api/me/watchlists/capabilities': '检查片单是否开放',
  '/api/me/watchlists/:list': { GET: '打开片单', DELETE: '删除片单', '*': '编辑片单' },
  '/api/me/watchlists/:list/items': '读取片单作品',
  '/api/me/watchlists/:list/pick': '片单随机选番',
  '/api/me/watchlists/:list/candidates': '查找可加入片单的作品',
  '/api/me/companion': '浏览器插件上传陪看记录',
  '/api/me/companion/:note/images': '加载陪看截图',
  '/api/me/bangumi': 'Bangumi 绑定',
  '/api/me/bangumi/connection': bangumiLink,
  '/api/me/bangumi/connect': '发起 Bangumi 绑定',
  '/api/me/bangumi/writes/:id': '查询 Bangumi 同步结果',
  '/api/me/bangumi/reviews/:id': '同步总评到 Bangumi',
  '/api/me/bangumi/ratings/:id': '同步评分到 Bangumi',
  '/api/me/bangumi/episodes/:id': '同步观看进度到 Bangumi',
  '/api/me/bangumi/:action': 'Bangumi 绑定或设置',
  '/api/me/bangumi/:action/:id': '同步到 Bangumi',
  '/api/me/import/bangumi/preview': '预览 Bangumi 收藏导入',
  '/api/me/import/bangumi/apply': '确认 Bangumi 收藏导入',
  '/api/me/import/bangumi/:action': 'Bangumi 收藏导入',
  '/api/me/account/password': '修改密码',
  '/api/me/account/delete': '注销账号',
  '/api/me/account/email': '查看找回邮箱',
  '/api/me/account/email/request': '绑定找回邮箱，发送邮件',
  '/api/me/account/email/confirm': '绑定找回邮箱，打开确认链接',
  '/api/me/account/:action': '账号设置',
  '/api/me/backup': '下载个人备份',
  '/api/me/backup/status': '查看自动备份状态',
  '/api/me/backup/parts': '恢复备份，上传截图',
  '/api/me/backup/restore': '恢复备份',
  '/api/me/backup/sync': '恢复备份后同步 Bangumi',
  '/api/me/backup/watchlists': '下载片单备份',
  '/api/me/backup/watchlists/preview': '恢复片单，核对内容',
  '/api/me/backup/watchlists/confirm': '恢复片单，确认写入',
  '/api/me/admin/dashboard': { GET: '打开管理后台', '*': '后台：把公开内容转为私密' },
  '/api/me/admin/invites': { GET: '后台：查看邀请码', '*': '后台：生成邀请码' },
  '/api/me/admin/invites/:invite': '后台：撤销邀请码',
  '/api/me/admin/announcements': { GET: '后台：查看公告', '*': '后台：发布公告' },
  '/api/me/admin/announcements/:id': '后台：修改公告',
  '/api/me/admin/feedback': '后台：查看反馈',
  '/api/me/admin/feedback/:id': '后台：处理反馈',
  '/api/me/admin/handbooks': '后台：补番指南',
  '/api/me/admin/handbooks/:id': '后台：编辑补番指南',
  '/api/me/admin/search-terms': { GET: '后台：查看搜索词', '*': '后台：新增搜索词' },
  '/api/me/admin/search-terms/preview': '后台：预览搜索词',
  '/api/me/admin/search-terms/:term': '后台：编辑搜索词',
  '/api/me/admin/series/search': '后台：搜索系列番剧',
  '/api/me/admin/series/guides': '后台：系列路线',
  '/api/me/admin/series/feedback': '后台：系列反馈',
  '/api/me/admin/series/:subject': '后台：系列维护',
  '/api/me/admin/series/:subject/:target': '后台：编辑系列关联',
};

const reasons: Record<string, [string, Level]> = {
  SESSION_INVALID: ['登录已过期或已在别处退出，重新登录即可', 'ok'],
  SESSION_MISSING: ['还没登录就访问了需要登录的内容', 'ok'],
  AUTH_REQUIRED: ['没有登录或登录已过期', 'ok'],
  INVALID_CREDENTIALS: ['用户名或密码输错了', 'ok'],
  INVALID_OLD_PASSWORD: ['旧密码输错了', 'ok'],
  PASSWORD_MISMATCH: ['两次输入的密码不一样', 'ok'],
  INVALID_INVITE: ['邀请码无效、过期或已经用过', 'ok'],
  INVALID_EMAIL_TOKEN: ['邮件里的链接过期或已经用过', 'ok'],
  USERNAME_TAKEN: ['用户名已被别人使用', 'ok'],
  EMAIL_ALREADY_BOUND: ['这个账号已经绑过邮箱', 'ok'],
  EMAIL_UNAVAILABLE: ['这个邮箱不能绑定', 'ok'],
  EMAIL_BIND_ACCOUNT_MISMATCH: ['打开链接时登录的不是发起绑定的账号', 'ok'],
  ACCOUNT_CHANGED: ['页面打开后切换了账号，已拦下，防止写错账号', 'ok'],
  EPISODE_ALREADY_WATCHED: ['这一集已经标记看过', 'ok'],
  RATE_LIMITED: ['短时间内请求太多，已被限制', 'ok'],
  IMPORT_BUSY: ['同一账号还有一项导入没完成', 'ok'],
  IMPORT_CAPACITY: ['同时导入的人太多，队列满了', 'wait'],
  IMPORT_PREVIEW_STALE: ['导入预览过期，需要重新预览', 'ok'],
  BGM_USER_MISSING: ['Bangumi 上找不到这个用户', 'ok'],
  BGM_LINK_MISSING: ['绑定的 Bangumi 账号读不到收藏', 'wait'],
  BGM_PAGE_MISSING: ['Bangumi 返回的收藏缺了一页', 'wait'],
  BGM_THROTTLED: ['Bangumi 限制了访问频率', 'wait'],
  ROUTE_NOT_FOUND: ['地址不存在，多半是扫描程序在试探', 'ok'],
  METHOD_NOT_ALLOWED: ['请求方式不对，常见于扫描程序或没刷新的旧页面', 'ok'],
  ORIGIN_FORBIDDEN: ['请求来自其他网站，已拦下', 'wait'],
  EXPECTED_USER_REQUIRED: ['页面没带上账号标识，可能是没刷新的旧页面', 'wait'],
  HOST_FORBIDDEN: ['访问用的域名不对，已拦下', 'wait'],
  PAYLOAD_TOO_LARGE: ['提交的内容超过大小上限', 'wait'],
  REQUEST_TIMEOUT: ['上传太慢，超时了', 'wait'],
  SERVICE_UNAVAILABLE: ['服务暂时不可用', 'wait'],
  CONFLICT: ['内容已在别处改过，或已有相同内容', 'ok'],
  FORBIDDEN: ['没有权限', 'ok'],
  FEATURE_DISABLED: ['这项功能没有开启', 'ok'],
  NOT_FOUND: ['要找的内容不存在或已删除', 'ok'],
  BGM_AUTH_BUSY: ['上一次 Bangumi 授权还在处理', 'ok'],
  BGM_BINDING_CHANGED: ['操作途中 Bangumi 绑定变了，已拦下，刷新后重试即可', 'ok'],
  BGM_REAUTH_REQUIRED: ['Bangumi 授权已失效，需要用户重新授权', 'ok'],
  BGM_SOURCE_INVALID: ['填写的 Bangumi 用户格式不对', 'ok'],
  BGM_LINK_REQUIRED: ['还没有绑定 Bangumi 账号', 'ok'],
  WL_DAILY_PENDING: ['还有未完成的同步，暂时不能恢复', 'ok'],
  WL_LIMIT_REACHED: ['片单数量或作品数到上限了', 'ok'],
  WL_NAME_EXISTS: ['已有同名片单', 'ok'],
  WL_PLAN_STALE: ['恢复预览过期，需要重新核对', 'ok'],
  WL_READ_ONLY: ['片单目前只能查看，不能修改', 'wait'],
  WL_RECEIPT_UNKNOWN: ['没有查到这次片单操作的结果', 'wait'],
  WL_REQUEST_REUSED: ['重试时内容和上次不一样，已拦下', 'wait'],
  WL_SCOPE_REQUIRED: ['恢复时没有选择范围', 'ok'],
  WL_STALE: ['片单已在别处改过', 'ok'],
  WL_STORAGE_UNAVAILABLE: ['片单写不进数据库，请查磁盘空间和数据库', 'bad'],
  WL_SUBJECT_UNAVAILABLE: ['作品不存在或暂不可用', 'ok'],
  WL_TOO_LARGE: ['片单内容超过大小上限', 'wait'],
  WL_UNDO_EXPIRED: ['超过可撤销的时间', 'ok'],
  WL_UNSUPPORTED: ['页面版本与片单服务不匹配', 'wait'],
  WL_UPLOAD_EXPIRED: ['上传的片单备份过期，需要重新选择', 'ok'],
};
const crashes: Record<string, string> = {
  INTERNAL_CODE: '程序代码出错',
  INTERNAL_DB: '数据库操作出错',
  INTERNAL_DB_BUSY: '数据库正忙，没能写入',
  INTERNAL_DB_FULL: '磁盘或数据库已满，写不进去',
};
const byStatus: Record<number, string> = {
  400: '提交的内容不符合要求',
  401: '没有通过登录验证',
  403: '没有权限',
  404: '要找的内容不存在',
  408: '上传太慢，超时了',
  409: '内容已在别处改过，或状态有冲突',
  413: '提交的内容超过大小上限',
  422: '填写的内容对不上',
  429: '短时间内请求太多，已被限制',
  503: '服务暂时不可用',
};
/** Whether a code has its own sentence, or is meant to fall back to the HTTP status. */
export const isExplained = (code: string) =>
  code in reasons ||
  code in crashes ||
  bangumiErrorLabels.has(code) ||
  bangumiAuthLabels.has(code) ||
  ['VALIDATION_ERROR', 'UPSTREAM_ERROR', 'INTERNAL_ERROR', 'OTHER_CODE'].includes(code);

export const knownRoute = (route: string | null) =>
  route && operations[route] ? route : '其他接口';
export function operationName({ method, route, action }: Failure) {
  // Rows from before routes were recorded only have the action, which the server checks.
  if (!route) return action;
  const entry = operations[route];
  if (!entry) return '访问未登记的接口';
  return typeof entry === 'string' ? entry : (entry[method ?? ''] ?? entry['*']);
}

export function explain(row: Failure): { reason: string; level: Level } {
  const { status, code, upstream, route } = row;
  if (status === 500)
    return {
      reason: `${(code && crashes[code]) || '程序出错'}，需要查服务器日志`,
      level: 'bad',
    };
  // Scanners guess addresses. A signed-in user or a real feature hitting one means a mismatch.
  if (code === 'ROUTE_NOT_FOUND' && (row.actor || (route && operations[route])))
    return { reason: '页面请求了服务器没有的地址，可能是没刷新的旧页面', level: 'wait' };
  const known = code ? reasons[code] : undefined;
  if (known) return { reason: known[0], level: known[1] };
  const bangumi = code && (bangumiErrorLabels.get(code) ?? bangumiAuthLabels.get(code));
  if (bangumi) return { reason: bangumi, level: 'wait' };
  const poster = route?.startsWith('/api/posters/');
  if (upstream)
    return {
      reason: `${poster ? '海报来源' : 'Bangumi '}返回错误（HTTP ${upstream}）`,
      level: 'wait',
    };
  if (status === 502 || status === 504)
    return { reason: poster ? '海报来源连不上' : '连不上 Bangumi', level: 'wait' };
  // Typing mistakes on sign-in and account forms are routine.
  const form = route?.startsWith('/api/auth/') || route?.startsWith('/api/me/account/');
  const level =
    status === 408 || status === 413 || status > 500 || (status === 400 && !form) ? 'wait' : 'ok';
  return { reason: byStatus[status] ?? '没有成功，原因未分类', level };
}

/** Rows to explain, how many failures they stand for, and the period they cover. */
export function failureWindow({ failures, errors = [], failuresToday = 0 }: FailureSource) {
  const rows = failures?.groups ?? errors.slice(0, 20);
  const total = failures?.total ?? failuresToday;
  const listed = rows.reduce((sum, row) => sum + (row.times ?? 1), 0);
  return {
    rows,
    total,
    hidden: Math.max(0, total - listed),
    period: failures ? '最近 24 小时' : '今天',
    crashed: failures?.crashed ?? rows.filter((row) => row.status === 500).length,
    crashedAt: failures?.crashedAt ?? rows.find((row) => row.status === 500)?.at ?? null,
  };
}

const order: Level[] = ['bad', 'wait', 'ok'];
export const levelNames = { bad: '需要排查', wait: '留意', ok: '一般不用管' };
/** Accounts are shown by role and the end of their ID, never by name. */
export const accountLabel = (actor: string | null, role?: string | null) =>
  actor ? `${role === 'admin' ? '管理员' : '账号'} …${actor.slice(-8)}` : '未登录访客';
/** Merges repeats of one failure by one account and puts what needs attention first. */
export function failureGroups(rows: Failure[]): FailureGroup[] {
  const groups = new Map<string, FailureGroup>();
  for (const row of rows) {
    const operation = operationName(row),
      { reason, level } = explain(row);
    // The sentence alone is not enough: different failures can share one.
    const key = JSON.stringify([
      row.actor,
      operation,
      row.method,
      row.route,
      row.status,
      row.code,
      row.upstream,
    ]);
    const times = row.times ?? 1;
    const group = groups.get(key);
    if (group) {
      group.times += times;
      if (row.at > group.row.at) group.row = row;
    } else
      groups.set(key, {
        row,
        times,
        operation,
        reason,
        level,
        who: accountLabel(row.actor, row.role),
      });
  }
  return [...groups.values()].sort(
    (a, b) =>
      order.indexOf(a.level) - order.indexOf(b.level) || b.row.at - a.row.at || b.row.id - a.row.id,
  );
}
