import { useEffect, useState, useRef } from 'react';
import { useAccount } from './components/Account';
import { api } from './lib/api';
import { adminHealth, healthSummary, isStuck, shortTime } from './lib/adminHealth';
import type { CatalogError, Counts } from './lib/adminHealth';
import {
  accountLabel,
  failureGroups,
  failureWindow,
  isExplained,
  knownRoute,
  levelNames,
} from './lib/adminFailures';
import type { Failure, FailureGroup, FailureSource, Level } from './lib/adminFailures';
import { Button } from './components/ui/button';
import { BangumiAuthOverview } from './components/BangumiAuthOverview';
import { bangumiAuthDetail, type BangumiAuthStats } from './lib/bangumiAuthStats';
import './dashboard.css';

type Entry = {
  id: number;
  actor: string | null;
  role?: string | null;
  action: string;
  status: number;
  at: number;
  times: number;
  method: string | null;
  route: string | null;
  code: string | null;
  elapsed: number | null;
  upstream: number | null;
  items: number | null;
};
type Post = { id: string; actor: string; kind: string; title: string; body: string };
export type Snapshot = {
  rates?: {
    since: number;
    read: Counts;
    write: Counts;
    watched: Counts;
    collection: Counts;
    rating: Counts;
    review: Counts;
  };
  tag: string;
  syncQueues?: { collections: number; writes: number; progress: number };
  failuresToday: number;
  openFeedback: number;
  brokenTerms?: number;
  companion: { today: number; month: number; records: number; users: number };
  companionSources?: Record<'web' | 'desktop', { batches: number; records: number }>;
  bangumiOAuth?: BangumiAuthStats;
  catalogErrors: CatalogError[];
  catalogParked?: number;
  stalledAttempts: number | null;
  now: number;
  users: number;
  active: number;
  cpu?: number;
  memory: number;
  disk: number | null;
  rx?: number;
  tx?: number;
  total: number;
  fresh: number;
  cooldown?: number;
  failed: number;
  watched: number;
  logs: Entry[];
  errors: Failure[];
  failures?: FailureSource['failures'];
  list: Post[];
};
const path = '/api/me/admin/dashboard';
const date = (time: number) =>
  new Date(time).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
const rate = (value?: number) => (value == null ? '—' : (value / 1024).toFixed(1) + ' KiB/s');
function ReviewImage({ src }: { src: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  return (
    <>
      <button
        type="button"
        className="ops-thumb"
        aria-label="放大公开头像"
        onClick={() => dialog.current?.showModal()}
      >
        <img width="72" alt="公开头像" src={src} />
      </button>
      <dialog
        aria-label="公开头像预览"
        className="ops-preview"
        ref={dialog}
        onClick={(e) => {
          if (e.target === e.currentTarget) dialog.current?.close();
        }}
      >
        <img alt="放大的公开头像" src={src} />
        <Button onClick={() => dialog.current?.close()}>关闭</Button>
      </dialog>
    </>
  );
}
function events(rows: Entry[]) {
  return rows.length ? (
    rows.slice(0, 20).map((row) => (
      <div key={row.id} className="ops-row">
        <span>{accountLabel(row.actor, row.role)}</span>
        <span>
          {row.action}
          {row.times > 1 && <b className="ops-count"> ×{row.times}</b>}
          {row.items != null && <small>{row.items} 条记录</small>}
          {bangumiAuthDetail(row.action, row.code) && (
            <small>{bangumiAuthDetail(row.action, row.code)}</small>
          )}
        </span>
        <time>{date(row.at)}</time>
      </div>
    ))
  ) : (
    <p>暂无记录</p>
  );
}
function FailureList({ groups }: { groups: FailureGroup[] }) {
  return (
    <ul className="ops-failures">
      {groups.map(({ row, times, operation, reason, level, who }) => (
        <li key={row.id}>
          <b>
            {operation}
            {times > 1 && <span className="ops-count"> ×{times}</span>}
          </b>
          <span className={'ops-state is-' + level}>{levelNames[level]}</span>
          <p>{reason}</p>
          <small>
            {who} · {times > 1 && '最近一次 '}
            {date(row.at)}
          </small>
          <small>
            HTTP {row.status}
            {row.method && ` · ${row.method} ${knownRoute(row.route)} · ${row.elapsed ?? '—'} 毫秒`}
            {row.code && isExplained(row.code) && ` · ${row.code}`}
          </small>
        </li>
      ))}
    </ul>
  );
}
function Failures({ data }: { data: Snapshot }) {
  const { rows, total, hidden, period } = failureWindow(data);
  if (!total) return null;
  const groups = failureGroups(rows);
  const count = (level: Level) =>
    groups.reduce((sum, x) => sum + (x.level === level ? x.times : 0), 0);
  const notable = groups.filter((x) => x.level !== 'ok');
  const routine = groups.filter((x) => x.level === 'ok');
  return (
    <details>
      <summary>
        {period}没成功的请求 {total} 次：
        {[
          ...(['bad', 'wait', 'ok'] as const)
            .filter(count)
            .map((level) => `${levelNames[level]} ${count(level)} 次`),
          ...(hidden ? [`未列出 ${hidden} 次`] : []),
        ].join('，')}
      </summary>
      {notable.length > 0 && <FailureList groups={notable} />}
      {routine.length > 0 && (
        <details>
          <summary>一般不用管的 {count('ok')} 次</summary>
          <FailureList groups={routine} />
        </details>
      )}
    </details>
  );
}
export function Health({ data }: { data: Snapshot }) {
  const rows = adminHealth(data);
  const since = data.rates?.since;
  // Counters restart with the service, so say so when they do not cover the whole day.
  const restarted = since != null && shortTime(since, data.now) !== '00:00';
  return (
    <article className="card ops-health">
      <header>
        <h2>运行状况</h2>
        <p className={rows.some((row) => row.level === 'bad') ? 'is-bad' : ''}>
          {healthSummary(rows)}
        </p>
      </header>
      {rows.map((row) => (
        <section key={row.key}>
          <h3>
            {row.name}
            <span className={'ops-state is-' + row.level}>{row.label}</span>
          </h3>
          <div>
            <p>{row.text}</p>
            {row.notes.map((note) => (
              <small key={note}>{note}</small>
            ))}
            {row.key === 'site' && <Failures data={data} />}
            {row.key === 'catalog' && data.catalogErrors.length > 0 && (
              <details>
                <summary>
                  没更新成功的番剧
                  {data.failed > data.catalogErrors.length
                    ? `（${data.failed} 部中的 ${data.catalogErrors.length} 部）`
                    : ''}
                </summary>
                <ul>
                  {data.catalogErrors.map((x) => (
                    <li key={x.subject}>
                      <a
                        href={'https://bgm.tv/subject/' + x.subject}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Bangumi #{x.subject} ↗
                      </a>
                      <span>{x.reason}</span>
                      <span className={isStuck(x) ? 'is-bad' : ''}>
                        {x.attempts > 1 ? `连续失败 ${x.attempts} 次` : '失败 1 次'}
                      </span>
                      <span>
                        {shortTime(Math.max(x.retry, data.cooldown ?? 0), data.now)} 后重试
                      </span>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        </section>
      ))}
      <small>
        {restarted ? `次数从 ${shortTime(since, data.now)} 服务重启后算起` : '次数从今天 0 点算起'}
        ，每次重试单独计数。时间均为北京时间。
      </small>
    </article>
  );
}
function pages(page: number, set: (n: number) => void, next: boolean) {
  return (
    <div className="ops-bar">
      <Button variant="outline" disabled={!page} onClick={() => set(page - 1)}>
        上一页
      </Button>
      第 {page + 1} 页
      <Button variant="outline" disabled={!next} onClick={() => set(page + 1)}>
        下一页
      </Button>
    </div>
  );
}
export function Dashboard() {
  const { user, accountId, mode } = useAccount();
  const allowed = user?.role === 'admin' && mode === 'invite';
  const [data, set] = useState<Snapshot>(),
    [error, fail] = useState(''),
    [page, change] = useState(0),
    [log, history] = useState(0),
    [reload, refresh] = useState(0),
    [notice, say] = useState(''),
    [busy, lock] = useState(false);
  useEffect(() => {
    if (!allowed) return;
    const controller = new AbortController();
    let timer: number;
    let last: Snapshot | undefined;
    const poll = async () => {
      try {
        const result = await api<Snapshot>(
          path + '?page=' + page + '&log=' + log + '&tag=' + (last?.tag ?? ''),
          {
            accountId,
            signal: controller.signal,
            timeoutMs: 10000,
          },
        );
        if (!controller.signal.aborted) {
          last = { ...result, list: result.list ?? last?.list ?? [] };
          set(last);
          fail('');
        }
      } catch {
        if (!controller.signal.aborted) {
          set(undefined);
          fail('暂时无法更新，请检查登录状态和网络。');
        }
      }
      if (!controller.signal.aborted) timer = window.setTimeout(poll, 5000);
    };
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [accountId, allowed, page, log, reload]);
  async function hide({ kind, id, actor }: Post) {
    if (!window.confirm('确认将这条公开' + kind + '转为私密？其他用户将无法再看到它。')) return;
    lock(true);
    try {
      await api(path, { method: 'POST', accountId, body: { kind, id, actor } });
      say('已转为私密');
      window.dispatchEvent(new Event('avatar-change'));
    } catch {
      say('操作失败，内容可能已变更。');
    } finally {
      lock(false);
      refresh((v) => v + 1);
    }
  }
  if (!allowed) return <p>仅管理员可访问</p>;
  if (!data) return <p role="status">{error || '正在读取服务器状态…'}</p>;
  return (
    <section className="ops">
      <header className="ops-bar">
        <h1 className="page-title">管理后台</h1>
        <span>每 5 秒更新 · 北京时间 {date(data.now)}</span>
      </header>
      <nav className="ops-nav" aria-label="管理功能">
        {(
          [
            ['messages', '反馈与公告', data.openFeedback, '条待处理', '没有待处理'],
            ['search-terms', '搜索词', data.brokenTerms, '个搜不到', '一切正常'],
            ['series', '系列维护', 0, '', '补番路线与系列反馈'],
            ['invites', '邀请码', 0, '', '生成与撤销'],
          ] as const
        ).map(([page, name, count, problem, calm]) => (
          <a key={page} href={'#/admin/' + page} className={count ? 'is-alert' : ''}>
            <b>{name}</b>
            <span>{count ? `${count} ${problem}` : calm}</span>
          </a>
        ))}
      </nav>
      <Health data={data} />
      <div className="ops-grid">
        {[
          ['普通账号', data.users],
          ['今日活跃', data.active],
          ['入站流量', rate(data.rx)],
          ['出站流量', rate(data.tx)],
        ].map(([label, value]) => (
          <article className="card" key={label}>
            <small>{label}</small>
            <strong>{value}</strong>
          </article>
        ))}
      </div>
      <p className="side-sub">
        活跃按今日登录、加载会话或使用个人接口的普通账号去重。流量为整机网卡速率。
      </p>
      <div className="ops-grid">
        {Object.entries({
          处理器: data.cpu,
          内存: data.memory,
          系统盘: data.disk,
          '番剧 24 小时刷新': data.total ? data.fresh / data.total : null,
        }).map(([label, v]) => (
          <article className="card" key={label}>
            {label} <b>{v == null ? '—' : (v * 100).toFixed(1) + '%'}</b>
            <progress max={1} value={v ?? 0} />
          </article>
        ))}
      </div>
      <article className="card">
        <h2>团子陪看</h2>
        <div className="ops-grid">
          {[
            ['今日回传', data.companion.today],
            ['今日使用人数', data.companion.users],
            ['今日记录条数', data.companion.records],
            ['近 30 天回传', data.companion.month],
          ].map(([name, value]) => (
            <div key={name}>
              <small>{name}</small>
              <strong>{value}</strong>
            </div>
          ))}
        </div>
        <p className="side-sub">
          {data.companionSources && (
            <>
              今日网页接收 {data.companionSources.web.batches} 批、
              {data.companionSources.web.records} 条，桌面直传{' '}
              {data.companionSources.desktop.batches} 批、{data.companionSources.desktop.records}{' '}
              条。
            </>
          )}
          按北京时间统计。首次成功接收计一次，重试、备份恢复和仅打开插件不计入。旧版本漏记的批次未补算。
        </p>
      </article>
      <article className="card">
        <BangumiAuthOverview stats={data.bangumiOAuth} />
      </article>
      <article className="card">
        <h2>操作记录</h2>
        <p className="side-sub">
          最近 30 天 · 同一账号同一集的草稿保存按北京时间自然日合并，显示最后保存时间。
        </p>
        {events(data.logs)}
        {pages(log, history, data.logs.length > 20)}
      </article>
      <article className="card">
        <h2>公开内容审核</h2>
        <p role="status">{notice}</p>
        {!data.list.length && <p>暂无公开内容</p>}
        {data.list.slice(0, 10).map((item) => (
          <div className="ops-post" key={item.kind + item.actor + item.id}>
            <div className="ops-bar">
              <small>
                {item.kind} · {item.actor}
              </small>
              <Button disabled={busy} variant="outline" onClick={() => void hide(item)}>
                转为私密
              </Button>
            </div>
            {item.kind === '头像' ? (
              <ReviewImage src={'/api/avatars/' + item.actor + '?v=' + item.id} />
            ) : (
              <details>
                <summary>{item.title || '查看公开' + item.kind}</summary>
                <p>{item.body}</p>
              </details>
            )}
          </div>
        ))}
        {pages(page, change, data.list.length > 10)}
      </article>
    </section>
  );
}
