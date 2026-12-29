import { failureWindow, type FailureSource } from './adminFailures';

// Turns raw dashboard counters into three plain-language rows for the admin page.
export type Counts = { ok: number; total: number; lastFailure?: { status: number; at: number } };
export type CatalogError = {
  subject: number;
  attempts: number;
  retry: number;
  reason: string;
  parked?: number;
};
export type HealthInput = FailureSource & {
  now: number;
  rates?: {
    since: number;
    read: Counts;
    write: Counts;
    watched: Counts;
    collection?: Counts;
    rating?: Counts;
    review?: Counts;
  };
  syncQueues?: { collections: number; writes: number; progress: number };
  watched: number;
  cooldown?: number;
  failed: number;
  /** Entries that Bangumi redirected or removed. Retried weekly, never expected to recover. */
  catalogParked?: number;
  catalogErrors: CatalogError[];
};
export type HealthRow = {
  key: 'site' | 'bangumi' | 'catalog';
  name: string;
  level: 'ok' | 'wait' | 'bad';
  label: string;
  text: string;
  notes: string[];
};

const shift = 8 * 3600000;
const day = (time: number) => Math.floor((time + shift) / 86400000);
// Today shows only the clock, other days add the date. Always Beijing time.
export function shortTime(time: number, now: number) {
  const iso = new Date(time + shift).toISOString();
  const clock = iso.slice(11, 16);
  return day(time) === day(now)
    ? clock
    : `${Number(iso.slice(5, 7))} 月 ${Number(iso.slice(8, 10))} 日 ${clock}`;
}

const none: Counts = { ok: 0, total: 0 };
const low = ({ ok, total }: Counts) => ok * 100 < 95 * total;
const tally = (name: string, { ok, total }: Counts) =>
  `${name} ${total} 次，${ok === total ? '全部成功' : `成功 ${ok} 次`}`;
function cause(status: number) {
  if (!status) return '连不上 Bangumi';
  if (status === 401 || status === 403) return '用户的 Bangumi 授权失效';
  if (status === 429) return 'Bangumi 限制了访问频率';
  if (status >= 500) return `Bangumi 服务出错（${status}）`;
  return `请求没有被接受（${status}）`;
}
// Connection failures are retried within about 15 minutes, so 20 in a row is hours of failure.
// Entries that Bangumi redirected or removed only ever count up, so they never count as stuck.
export const isStuck = (x: CatalogError) => x.attempts >= 20 && !x.parked;

export function adminHealth(data: HealthInput): HealthRow[] {
  const rates = data.rates;
  const read = rates?.read ?? none,
    write = rates?.write ?? none;
  const requests = read.total + write.total,
    missed = requests - read.ok - write.ok;
  const { crashed, crashedAt, period } = failureWindow(data);
  const siteLow = low(read) || low(write);
  const site: HealthRow = {
    key: 'site',
    name: '网站访问',
    level: crashed || siteLow ? 'bad' : 'ok',
    label: crashed ? '有程序出错' : siteLow ? '失败偏多' : '正常',
    text: !requests
      ? '还没有请求。'
      : missed
        ? `${requests} 次请求，${missed} 次没成功。`
        : `${requests} 次请求，全部成功。`,
    notes: [
      ...(crashed
        ? [
            `${period}程序出错 ${crashed} 次${crashedAt ? `，最近一次 ${shortTime(crashedAt, data.now)}` : ''}。`,
          ]
        : []),
      ...(missed
        ? [`其中保存等操作 ${write.total - write.ok} 次。密码输错、登录过期也算在内。`]
        : []),
    ],
  };

  const kinds: [string, Counts][] = [
    ['观看进度', rates?.watched ?? none],
    ['收藏', rates?.collection ?? none],
    ['评分', rates?.rating ?? none],
    ['总评', rates?.review ?? none],
  ];
  const used = kinds.filter(([, count]) => count.total);
  const queues = data.syncQueues;
  const queued = queues ? queues.collections + queues.writes + queues.progress : 0;
  // Failed progress stays queued until it succeeds. The other kinds may be dropped after failing.
  const dropped = kinds.slice(1).some(([, count]) => low(count));
  const last = used
    .flatMap(([name, { lastFailure }]) => (lastFailure ? [{ name, ...lastFailure }] : []))
    .sort((a, b) => b.at - a.at)[0];
  const failures = used.some(([, count]) => count.ok < count.total);
  const bangumi: HealthRow = {
    key: 'bangumi',
    name: '用户记录同步到 Bangumi',
    level: data.watched || dropped ? 'bad' : queued ? 'wait' : 'ok',
    label: data.watched
      ? '有进度卡住'
      : dropped
        ? '失败偏多'
        : queued
          ? '排队中'
          : failures
            ? '没有积压'
            : '正常',
    text: used.length
      ? used.map(([name, count]) => tally(name, count)).join('；') + '。'
      : '还没有同步过。',
    notes: [
      ...(data.watched
        ? [
            `${data.watched} 条观看进度已停止自动重试，需要用户重新授权，或把番剧加入 Bangumi 收藏后补同步。`,
          ]
        : []),
      queued ? `还有 ${queued} 条在排队，会自动处理。` : '现在没有排队的记录。',
      ...(last
        ? [`最近一次失败是 ${shortTime(last.at, data.now)} 的${last.name}，${cause(last.status)}。`]
        : []),
    ],
  };

  const stuck = data.catalogErrors.filter(isStuck);
  const parked = data.catalogParked ?? 0;
  const pending = data.failed - parked;
  const catalog: HealthRow = {
    key: 'catalog',
    name: '番剧资料更新',
    level: stuck.length ? 'bad' : data.cooldown || data.failed ? 'wait' : 'ok',
    label: stuck.length
      ? '有番剧一直失败'
      : data.cooldown
        ? '暂停中'
        : pending
          ? '等待重试'
          : parked
            ? '有条目失效'
            : '正常',
    text: data.cooldown
      ? `从 Bangumi 获取资料时出错，已暂停，${shortTime(data.cooldown, data.now)} 后自动继续。`
      : pending
        ? `${pending} 部番剧没更新成功，会自动重试。`
        : parked
          ? '其余番剧更新正常。'
          : '没有更新失败的番剧。',
    notes: [
      ...(data.cooldown && pending
        ? [`${pending} 部没更新成功，恢复后会重试。已有资料照常显示。`]
        : data.cooldown || pending
          ? ['已有资料照常显示。']
          : []),
      ...(parked
        ? [`${parked} 部在 Bangumi 上已合并、下架或不在收录范围，保留原资料，每周再查一次。`]
        : []),
      ...(stuck.length
        ? [
            `${stuck.map((x) => `#${x.subject} 已连续失败 ${x.attempts} 次`).join('，')}，光靠重试可能好不了，需要排查。`,
          ]
        : []),
    ],
  };
  return [site, bangumi, catalog];
}

/** The first line of the card: whether anything needs doing. */
export function healthSummary(rows: HealthRow[]) {
  const names = (level: HealthRow['level']) =>
    rows
      .filter((row) => row.level === level)
      .map((row) => row.name)
      .join('、');
  if (names('bad')) return `需要看看：${names('bad')}`;
  return names('wait') ? `不用马上处理，可以留意：${names('wait')}` : '目前不用处理';
}
