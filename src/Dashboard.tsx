import { useEffect, useState } from 'react';
import { useAccount } from './components/Account';
import { api } from './lib/api';
import { Button } from './components/ui/button';
import './dashboard.css';

type Entry = {
  id: number;
  name: string;
  actor: string;
  action: string;
  status: number;
  at: number;
};
type Post = { id: string; actor: string; kind: string; title: string; body: string };
type Snapshot = {
  tag: string;
  failuresToday: number;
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
function events(rows: Entry[]) {
  return rows.length ? (
    rows.slice(0, 20).map((row) => (
      <div key={row.id} className="ops-row">
        <span title={row.actor}>
          {row.name || '未识别账号'}
          <small>{row.actor?.slice(-8)}</small>
        </span>
        <span>{row.action}</span>
        <b>
          {row.status}{' '}
          <small>
            {
              (
                {
                  400: '请求有误',
                  401: '登录失效',
                  403: '权限不足',
                  404: '未找到',
                  409: '版本冲突',
                  413: '数据过大',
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
        <h1 className="font-display">管理后台</h1>
        <span>每 5 秒更新 · 北京时间 {date(data.now)}</span>
        <a href="#/admin/invites">管理邀请码 ↗</a>
      </header>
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
        <h2>异常与同步</h2>
        <p>
          Bangumi {data.cooldown ? '退避至 ' + date(data.cooldown) : '当前未退避'} · 目录失败{' '}
          {data.failed} 部 · 进度未排期 {data.watched} 条
        </p>
        <details>
          <summary>今日接口失败 {data.failuresToday} 次 · 查看最近 20 条</summary>
          {events(data.errors)}
        </details>
      </article>
      <article className="card">
        <h2>操作记录</h2>
        <p className="side-sub">最近 30 天 · 仅记录操作类型和结果，不显示私密笔记内容。</p>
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
              <img width="72" alt="公开头像" src={'/api/avatars/' + item.actor + '?v=' + item.id} />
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
