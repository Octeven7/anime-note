import { useState, useEffect } from 'react';
import { useAccount, usePersonalScope } from './components/Account';
import { api, useRemote } from './lib/api';
import './series-admin.css';
type Step = {
  id: string;
  bgm: number;
  title: string;
  line: string;
  range: string;
  need: string;
  why: string;
  loss: string;
  returnTo: string;
  requires: string;
};
type Plan = {
  id: string;
  name: string;
  forWhom: string;
  why: string;
  cost: string;
  order: string[];
};
type Book = {
  intro: string;
  pick: string;
  defaultPlan: string;
  internal: string;
  pending: string;
  relations: { from: string; kind: string; to: string; why: string }[];
  steps: Step[];
  plans: Plan[];
};
type Action = 'draft' | 'paused' | 'active';
type Data = {
  revision: number;
  version: number;
  history: { version: number; action: Action; created: string }[];
  works: { bgm: number; title: string }[];
  document: Book;
  baseline: Book | null;
  reference?: number;
};
const base = '/api/me/admin/handbooks';
const states = { draft: '草稿', active: '启用', paused: '暂停' };
function diff(a: unknown, b: unknown, path = ''): string[] {
  if (JSON.stringify(a) === JSON.stringify(b)) return [];
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const aa = a as Record<string, unknown>,
      bb = b as Record<string, unknown>;
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((k) =>
      diff(aa[k], bb[k], path + ' / ' + k),
    );
  }
  return [path + '　' + (JSON.stringify(a) ?? '空') + ' → ' + (JSON.stringify(b) ?? '空')];
}
export function AdminHandbooks() {
  const account = useAccount();
  if (account.mode !== 'local' && account.user?.role !== 'admin') return <p>仅管理员可访问</p>;
  return <Desk />;
}
function Desk() {
  const scope = usePersonalScope();
  const list = useRemote<{ items: { key: string; name: string; source: string }[] }>(
    'books',
    (signal, c) => api(base, { signal, accountId: c.accountId }),
    scope,
  );
  const [key, select] = useState(''),
    [dirty, mark] = useState(false);
  const current = list.data?.items.find((i) => i.key === key) ?? list.data?.items[0];
  useEffect(() => {
    if (!dirty) return;
    function guard(e: BeforeUnloadEvent) {
      e.preventDefault();
      e.returnValue = true;
    }
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [dirty]);
  return (
    <div className="sa">
      <div className="sa-line">
        <h1 className="page-title">补番指南维护</h1>
        <a
          href="#/admin/series"
          onClick={(e) => {
            if (dirty && !confirm('放弃未保存修改？')) e.preventDefault();
          }}
        >
          基础路线与反馈 ↗
        </a>
      </div>
      <div className="sa-line">
        {list.data?.items.map((i) => (
          <button
            key={i.key}
            aria-pressed={current?.key === i.key}
            onClick={() => {
              if (current !== i && (!dirty || confirm('放弃未保存修改？'))) {
                mark(false);
                select(i.key);
              }
            }}
          >
            {i.name}
          </button>
        ))}
      </div>
      {list.error || (list.data && !current ? '暂无试点指南' : '')}
      {current?.source === 'paused' && <p role="alert">基础路线已暂停，指南暂不可见。</p>}
      {current && (
        <Loader key={current.key} url={base + '/' + current.key} dirty={dirty} mark={mark} />
      )}
    </div>
  );
}
type Props = { url: string; dirty: boolean; mark: (x: boolean) => void };
function Loader(props: Props) {
  const scope = usePersonalScope();
  const data = useRemote<Data>(
    props.url,
    (signal, c) => api(props.url, { signal, accountId: c.accountId }),
    scope,
  );
  return data.data ? <Editor {...props} initial={data.data} /> : <p>{data.error || '正在读取…'}</p>;
}
function Editor({ initial, url, dirty, mark }: Props & { initial: Data }) {
  const scope = usePersonalScope();
  const [data, set] = useState(initial),
    [d, edit] = useState(initial.document),
    [msg, tell] = useState(''),
    [busy, lock] = useState(false),
    [tab, show] = useState('概览与关系'),
    [chosen, choose] = useState('');
  const live = data.history.find((h) => h.action !== 'draft');
  const plan = d.plans.find((x) => x.id === (chosen || d.defaultPlan)) ?? d.plans[0];
  const step = (id: string) => d.steps.find((x) => x.id === id);
  const changes = diff(data.baseline, d);
  function change(fn: (v: Book) => void) {
    const next = structuredClone(d);
    fn(next);
    edit(next);
    mark(true);
    tell('');
  }
  async function request(action?: Action, version?: number) {
    if (busy) return;
    if (!action && dirty && !confirm('放弃未保存修改并加载版本？')) return;
    if (
      action &&
      action !== 'draft' &&
      !confirm(action === 'active' ? '审核通过并启用当前内容？' : '暂停指南，保留基础路线？')
    )
      return;
    lock(true);
    try {
      const result = await api<Data>(url + (version ? '?version=' + version : ''), {
        accountId: scope.accountId,
        ...(action
          ? { method: 'PUT', body: { revision: data.revision, action, document: d } }
          : {}),
      });
      set(result);
      edit(result.document);
      choose('');
      mark(false);
      tell(action ? '已保存 v' + result.version : '已读取 v' + result.version);
    } catch (e) {
      tell(String(e));
    } finally {
      lock(false);
    }
  }
  function field(label: string, value: string, fn: (v: Book, s: string) => void, multi = false) {
    const props = {
      value,
      onChange: (e: { target: { value: string } }) => change((v) => fn(v, e.target.value)),
    };
    return (
      <label>
        {label}
        {multi ? <textarea rows={3} {...props} /> : <input {...props} />}
      </label>
    );
  }
  const options = d.steps.map((s) => (
    <option key={s.id} value={s.id}>
      {s.title} · {s.id}
    </option>
  ));
  return (
    <fieldset disabled={busy}>
      <div className="sa-line">
        <span>
          {live?.action === 'active' ? '已启用 v' + live.version : '未启用'} · 最新 v{data.revision}{' '}
          {dirty ? ' · 未保存' : ''}
        </span>
        <select
          aria-label="历史版本"
          value={data.version}
          onChange={(e) => request(undefined, +e.target.value)}
        >
          {data.history.map((h) => (
            <option key={h.version} value={h.version}>
              v{h.version} {states[h.action]} · {new Date(h.created).toLocaleString()}
            </option>
          ))}
        </select>
        <button onClick={() => request()}>重新读取</button>
      </div>
      <div className="sa-line">
        <button onClick={() => request('draft')}>保存草稿</button>
        <button className="sa-main" disabled={!!d.pending.trim()} onClick={() => request('active')}>
          {data.version === data.revision ? '审核并启用' : '恢复为新版本并启用'}
        </button>
        <button
          disabled={dirty || live?.action !== 'active' || data.version !== data.revision}
          onClick={() => request('paused')}
        >
          暂停指南
        </button>
      </div>
      {msg && <p role="status">{msg}</p>}
      {d.pending.trim() && <p role="alert">仍有待核事项，暂不能启用。</p>}
      <div className="sa-line">
        {['概览与关系', '观看步骤', '方案排序', '审核与差异', '读者预览'].map((t) => (
          <button key={t} aria-pressed={tab === t} onClick={() => show(t)}>
            {t}
          </button>
        ))}
      </div>
      {tab === '概览与关系' && (
        <section>
          {field('系列构成', d.intro, (v, x) => (v.intro = x), true)}
          {field('团子推荐', d.pick, (v, x) => (v.pick = x), true)}
          <h2>故事关系</h2>
          <p>这里描述作品之间的关系。观看先后在「方案排序」中设置。</p>
          {d.relations.map((r, i) => (
            <article key={i}>
              <div className="sa-line">
                {field('从', r.from, (v, x) => (v.relations[i].from = x))}
                {field('关系', r.kind, (v, x) => (v.relations[i].kind = x))}
                {field('到', r.to, (v, x) => (v.relations[i].to = x))}
              </div>
              {field('怎样理解', r.why, (v, x) => (v.relations[i].why = x))}
              <button
                disabled={d.relations.length === 1}
                onClick={() => change((v) => v.relations.splice(i, 1))}
              >
                移除关系
              </button>
            </article>
          ))}
          <button
            onClick={() => change((v) => v.relations.push({ from: '', to: '', why: '', kind: '' }))}
          >
            添加关系
          </button>
        </section>
      )}
      {tab === '观看步骤' && (
        <section>
          <p>集段留空代表整部。普通集填 1-24，特别篇填 SP:23。修改步骤会影响所有引用它的方案。</p>
          {d.steps.map((s, i) => (
            <details className="sa-item" key={s.id}>
              <summary>
                {s.line} · {s.title} {s.range} · {s.need}　{s.id}
              </summary>
              <div className="sa-line">
                <select
                  aria-label="绑定作品"
                  value={s.bgm}
                  onChange={(e) => change((v) => (v.steps[i].bgm = +e.target.value))}
                >
                  {data.works.map((w) => (
                    <option key={w.bgm} value={w.bgm}>
                      {w.title} #{w.bgm}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="必要性"
                  value={s.need}
                  onChange={(e) => change((v) => (v.steps[i].need = e.target.value))}
                >
                  {['必看', '建议', '可选', '替代'].map((n) => (
                    <option key={n}>{n}</option>
                  ))}
                </select>
                <select
                  aria-label="前置步骤"
                  value={s.requires}
                  onChange={(e) => change((v) => (v.steps[i].requires = e.target.value))}
                >
                  <option value="">无前置</option>
                  {options}
                </select>
              </div>
              {field('标题', s.title, (v, x) => (v.steps[i].title = x))}
              {field('故事线', s.line, (v, x) => (v.steps[i].line = x))}
              {field('集段', s.range, (v, x) => (v.steps[i].range = x))}
              {field('观看理由', s.why, (v, x) => (v.steps[i].why = x))}
              {field('跳过损失', s.loss, (v, x) => (v.steps[i].loss = x))}
              {field('替代与回接', s.returnTo, (v, x) => (v.steps[i].returnTo = x))}
              <button
                disabled={
                  d.steps.length === 1 ||
                  d.plans.some((p) => p.order.includes(s.id)) ||
                  d.steps.some((x) => x.requires === s.id)
                }
                onClick={() => change((v) => v.steps.splice(i, 1))}
              >
                移除未引用步骤
              </button>
            </details>
          ))}
          <button
            disabled={!data.works.length}
            onClick={() =>
              change((v) =>
                v.steps.push({
                  id: crypto.randomUUID(),
                  bgm: data.works[0].bgm,
                  line: '主线',
                  title: '新步骤',
                  range: '',
                  why: '',
                  loss: '',
                  returnTo: '',
                  need: '必看',
                  requires: '',
                }),
              )
            }
          >
            添加步骤
          </button>
        </section>
      )}

      {tab === '方案排序' &&
        d.plans.map((p, i) => (
          <section key={p.id}>
            <div className="sa-line">
              <h2>{p.name}</h2>
              <button
                aria-pressed={d.defaultPlan === p.id}
                onClick={() => change((v) => (v.defaultPlan = p.id))}
              >
                {d.defaultPlan === p.id ? '默认推荐' : '设为默认'}
              </button>
              <button
                onClick={() =>
                  change((v) =>
                    v.plans.push({
                      ...structuredClone(p),
                      id: crypto.randomUUID(),
                      name: p.name + ' 副本',
                    }),
                  )
                }
              >
                复制方案
              </button>
              <button
                disabled={d.defaultPlan === p.id}
                onClick={() => confirm('移除此方案？') && change((v) => v.plans.splice(i, 1))}
              >
                移除方案
              </button>
            </div>
            {field('名称', p.name, (v, x) => (v.plans[i].name = x))}
            {field('适合谁', p.forWhom, (v, x) => (v.plans[i].forWhom = x))}
            {field('推荐理由', p.why, (v, x) => (v.plans[i].why = x))}
            {field('取舍', p.cost, (v, x) => (v.plans[i].cost = x))}
            {p.order.map((id, j) => {
              function move(n: number) {
                change((v) => {
                  const a = v.plans[i].order;
                  a.splice(j, 1);
                  a.splice(j + n, 0, id);
                });
              }
              return (
                <div className="sa-line" key={id}>
                  <span>
                    {j + 1} · {step(id)?.title} {step(id)?.range}
                  </span>
                  <button disabled={!j} onClick={() => move(-1)}>
                    上移
                  </button>
                  <button disabled={j === p.order.length - 1} onClick={() => move(1)}>
                    下移
                  </button>
                  <button onClick={() => change((v) => v.plans[i].order.splice(j, 1))}>移出</button>
                </div>
              );
            })}
            <select
              aria-label="追加步骤"
              value=""
              onChange={(e) => change((v) => v.plans[i].order.push(e.target.value))}
            >
              <option value="" disabled>
                追加步骤…
              </option>
              {options.filter((o) => !p.order.includes(o.props.value))}
            </select>
          </section>
        ))}
      {tab === '审核与差异' && (
        <section>
          {field('内部依据与争议（不公开）', d.internal, (v, x) => (v.internal = x), true)}
          {field('待核事项（清空后方可启用）', d.pending, (v, x) => (v.pending = x), true)}
          <h2>
            与最近启用版 v{data.reference} 比较 · {changes.length} 项
          </h2>
          {changes.map((x, i) => (
            <p key={i} className="sa-item">
              {x}
            </p>
          ))}
        </section>
      )}
      {tab === '读者预览' && (
        <section>
          <h2>团子推荐</h2>
          <strong>{d.pick}</strong>
          <p>{d.intro}</p>
          {d.relations.map((r, i) => (
            <div className="sa-item" key={i}>
              {r.from} · {r.kind} · {r.to}
              <p>{r.why}</p>
            </div>
          ))}
          <div className="sa-line">
            {d.plans.map((p) => (
              <button key={p.id} aria-pressed={p === plan} onClick={() => choose(p.id)}>
                {p.name}
                {p.id === d.defaultPlan ? ' · 推荐' : ''}
              </button>
            ))}
          </div>
          <h3>{plan.forWhom}</h3>
          {plan.why}
          <p>取舍 · {plan.cost}</p>
          {plan.order.map((id, i) => {
            const s = step(id);
            return (
              s && (
                <article key={id}>
                  <small>
                    {s.line} · {s.need}
                  </small>
                  <h3>
                    {i + 1}　{s.title} {s.range}
                  </h3>
                  {s.why}
                  <p>跳过会怎样？{s.loss}</p>
                  {s.returnTo}
                </article>
              )
            );
          })}
        </section>
      )}
    </fieldset>
  );
}
