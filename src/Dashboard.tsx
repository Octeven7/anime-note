import { useEffect, useState, useRef } from 'react';
import { useAccount } from './components/Account';
import { api } from './lib/api';
import { Button } from './components/ui/button';
import { BangumiAuthOverview } from './components/BangumiAuthOverview';
import {
  bangumiAuthDetail,
  bangumiErrorLabels,
  type BangumiAuthStats,
} from './lib/bangumiAuthStats';
import './dashboard.css';

type Entry = {
  id: number;
  name: string;
  actor: string;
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
type Counts = { ok: number; total: number; lastFailure?: { status: number; at: number } };
type Snapshot = {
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
  companionSources?:Record<'web'|'desktop',{batches:number;records:number}>;
  bangumiOAuth?: BangumiAuthStats;
  catalogErrors: { subject: number; attempts: number; retry: number; reason: string }[];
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
  errors: Entry[];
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
const reasons: Record<string, string> = {
  AUTH_REQUIRED: '未登录或会话已失效',
  SESSION_INVALID: '会话无效或已过期',
  SESSION_MISSING: '请求未携带登录会话',
  ROUTE_NOT_FOUND: '接口地址或请求方法不匹配',
  INVALID_CREDENTIALS: '登录凭据不匹配',
  EXPECTED_USER_REQUIRED: '缺少账号标识',
  ACCOUNT_CHANGED: '账号已切换',
  VALIDATION_ERROR: '提交数据未通过校验',
  FORBIDDEN: '权限不足',
  ORIGIN_FORBIDDEN: '请求来源不允许',
  RATE_LIMITED: '请求过于频繁',
  BGM_USER_MISSING: '公开用户未找到',
  BGM_PAGE_MISSING: '上游收藏分页缺失',
  BGM_LINK_MISSING: '绑定账号收藏不可用',
  BGM_THROTTLED: 'Bangumi 限流',
  IMPORT_BUSY: '同账号另有导入',
  IMPORT_CAPACITY: '站内导入队列已满',
  NOT_FOUND: '请求的资源或接口不存在',
  FEATURE_DISABLED: '功能未开启',
};
function events(rows: Entry[]) {
  return rows.length ? (
    rows.slice(0, 20).map((row) => (
      <div key={row.id} className="ops-row">
        <span>
          {row.name || '未识别账号'}
          <small>{row.actor?.slice(-8)}</small>
        </span>
        <span>
          {row.action}
          {row.times > 1 && <b className="ops-count"> ×{row.times}</b>}
          {row.items != null && <small>{row.items} 条记录</small>}
          {bangumiAuthDetail(row.action, row.code) && (
            <small>{bangumiAuthDetail(row.action, row.code)}</small>
          )}
        </span>
        <b>
          {row.status}{' '}
          <small>
            {
              (
                {
                  303: '已跳转',
                  400: '请求有误',
                  401: '未通过身份验证',
                  403: '权限不足',
                  404: '未找到',
                  409: '版本冲突',
                  413: '数据过大',
                  422: '输入无法匹配',
                  429: '请求过快',
                  500: '服务异常',
                  502: '上游异常',
                  503: '暂不可用',
                } as Record<number, string>
              )[row.status]
            }
          </small>
        </b>
        <time>{date(row.at)}</time>
        {row.status >= 400 && (
          <small className="ops-diagnostic">
            {row.method ? (
              <>
                <code>
                  {row.method} {row.route}
                </code>{' '}
                · {row.elapsed} ms{' '}
                {row.code && (
                  <>
                    {' '}
                    · {reasons[row.code] ?? bangumiErrorLabels.get(row.code) ?? '错误码'}（
                    {row.code}）
                  </>
                )}
                {row.upstream && <> · 上游 HTTP {row.upstream}</>}
              </>
            ) : (
              '历史记录未采集接口及错误详情'
            )}
          </small>
        )}
      </div>
    ))
  ) : (
    <p>暂无记录</p>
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
          {data.companionSources&&<>今日网页接收 {data.companionSources.web.batches} 批、{data.companionSources.web.records} 条，桌面直传 {data.companionSources.desktop.batches} 批、{data.companionSources.desktop.records} 条。</>}
          按北京时间统计。首次成功接收计一次，重试、备份恢复和仅打开插件不计入。旧版本漏记的批次未补算。
        </p>
      </article>
      <article className="card">
        <h2>异常与同步</h2>
        {data.rates && (
          <div>
            <small>自 {date(data.rates.since)} 起 · 北京时间每日或服务重启后重计</small>
            {(
              [
                ['接口读取', data.rates.read],
                ['接口写入', data.rates.write],
                ['Bangumi 进度回读', data.rates.watched],
                ['收藏回写', data.rates.collection ?? { ok: 0, total: 0 }],
                ['评分回写', data.rates.rating ?? { ok: 0, total: 0 }],
                ['总评回写', data.rates.review ?? { ok: 0, total: 0 }],
              ] as const
            ).map(([name, { ok, total, lastFailure }]) => (
              <div key={name}>
                {name}　
                {total ? (
                  <>
                    {ok}/{total} · {((ok / total) * 100).toFixed(2)}%{' '}
                    {ok * 100 < 95 * total && <strong>低于 95%</strong>}
                    {lastFailure && (
                      <small>
                        {' '}
                        · 最近失败 {date(lastFailure.at)} · {lastFailure.status || '连接异常'}
                      </small>
                    )}
                  </>
                ) : (
                  '暂无样本'
                )}
              </div>
            ))}
            <small>
              接口按已完成响应统计，含
              4xx，不含健康检查和后台轮询。回写按任务尝试统计，重试另计。收藏导入和目录刷新不计入回写。
            </small>
          </div>
        )}
        <p>
          Bangumi {data.cooldown ? '退避至 ' + date(data.cooldown) : '当前未退避'} · 目录失败{' '}
          {data.failed} 部 · 进度未排期 {data.watched} 条
        </p>
        {data.syncQueues && (
          <small>
            待回写 · 收藏 {data.syncQueues.collections} · 评分及总评 {data.syncQueues.writes} ·
            已排期进度 {data.syncQueues.progress}
          </small>
        )}
        {data.catalogErrors.map((x) => (
          <small key={x.subject}>
            Bangumi #{x.subject} · {x.reason} · 已尝试 {x.attempts} 次 · 计划重试 {date(x.retry)}
          </small>
        ))}
        {data.watched > 0 && (
          <small>已看进度最多尝试 {data.stalledAttempts} 次，尚未安排重试。</small>
        )}
        <BangumiAuthOverview stats={data.bangumiOAuth} />
        <details>
          <summary>今日接口失败 {data.failuresToday} 次 · 查看最近 20 条</summary>
          {events(data.errors)}
        </details>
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
