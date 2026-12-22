import { useLayoutEffect, useRef, useState } from 'react';
import { ArrowDown, ChevronDown, Lightbulb, Scale } from 'lucide-react';
import { Poster } from './components/common';
import { Button } from './components/ui/button';
import { SeriesFeedback } from './SeriesFeedback';

export type HandbookPlan = {
  id: string;
  name: string;
  forWhom: string;
  why: string;
  cost: string;
  order: string[];
};
export type HandbookStep = {
  id: string;
  subjectId: string;
  subjectTitle: string;
  bgm: number;
  episodes: number[];
  title: string;
  line: string;
  range: string;
  need: string;
  why: string;
  loss: string;
  returnTo: string;
  requires: string;
};
export type Handbook = {
  version: number;
  intro: string;
  pick: string;
  defaultPlan: string;
  relations: { from: string; kind: string; to: string; why: string }[];
  plans: HandbookPlan[];
  steps: HandbookStep[];
};

/** 引用不完整的指南不展示，由调用方退回基础路线。 */
export function usableHandbook(book?: Handbook | null): book is Handbook {
  if (!book?.plans?.length || !book.steps?.length) return false;
  const ids = new Set(book.steps.map((s) => s.id));
  return (
    book.plans.some((p) => p.id === book.defaultPlan) &&
    book.plans.every((p) => p.order.length > 0 && p.order.every((id) => ids.has(id)))
  );
}

/** 24-26 → 第 24–26 话；SP:23 → 特别篇 23；整部作品为空。 */
export function rangeLabel(range: string) {
  const m = /^(SP:)?(\d+)(?:-(\d+))?$/.exec(range);
  if (!m) return range;
  const span = m[3] && m[3] !== m[2] ? `${m[2]}–${m[3]}` : m[2];
  return m[1] ? `特别篇 ${span}` : `第 ${span} 话`;
}

export function planSteps(book: Handbook, plan: HandbookPlan) {
  const index = new Map(book.steps.map((s) => [s.id, s]));
  return plan.order.flatMap((id) => index.get(id) ?? []);
}

/** 末尾连续的可选项不算在路线里，单独成组；至少留一步作为正文。 */
export function splitExtras(steps: HandbookStep[]) {
  let end = steps.length;
  while (end > 1 && steps[end - 1].need === '可选') end--;
  return { main: steps.slice(0, end), extras: steps.slice(end) };
}

/** 步骤太多时按连续相同的 line 分段，段名就是 line；短路线不分段。 */
export function splitStages(main: HandbookStep[]) {
  const stages: { name: string; start: number; steps: HandbookStep[] }[] = [];
  main.forEach((s, i) => {
    const last = stages.at(-1);
    if (last && (main.length <= 8 || last.name === s.line)) last.steps.push(s);
    else stages.push({ name: main.length > 8 ? s.line : '', start: i, steps: [s] });
  });
  return stages;
}

/** 除电影外都知道集数时报话数和电影数，否则只报部数；拆成多段的同一部作品只算一部。 */
export function planScale(steps: HandbookStep[]) {
  const { main, extras } = splitExtras(steps);
  const works = (list: HandbookStep[]) => new Set(list.map((s) => s.subjectId)).size;
  const whole = main.filter((s) => !s.episodes.length);
  const episodes = main.reduce((n, s) => n + s.episodes.length, 0);
  // 接口没有作品类型，靠编辑写的「电影 / 剧场版」识别；认不全就退回部数。
  const total = whole.every((s) => /电影|剧场版/.test(s.line))
    ? [episodes && `${episodes} 话`, whole.length && `${works(whole)} 部电影`]
        .filter(Boolean)
        .join('和 ')
    : `${works(main)} 部作品`;
  return `共 ${total}` + (extras.length ? `，另有 ${extras.length} 项可选` : '');
}

/** 同一起点的关系放在一起，分岔才看得出来。 */
export function groupRelations(relations: Handbook['relations']) {
  const groups = new Map<string, Handbook['relations']>();
  for (const r of relations) groups.set(r.from, [...(groups.get(r.from) ?? []), r]);
  return [...groups];
}

/** 当前作品被拆成多段时，只在每段连续出现的第一步标出来，也不猜读者看到哪一段。 */
export function currentMarks(steps: HandbookStep[], id: string) {
  const mine = steps.map((s) => s.subjectId === id);
  const single = mine.filter(Boolean).length === 1;
  return mine.map((m, i) => ({
    tag: m && !mine[i - 1],
    highlight: m && single,
  }));
}

/** 当前作品不在所选方案里时，告诉读者去哪里找它；在方案里则为空。 */
export function outsideNote(book: Handbook, plan: HandbookPlan, id: string) {
  const has = (p: HandbookPlan) => planSteps(book, p).some((s) => s.subjectId === id);
  if (has(plan)) return '';
  const other = book.plans.filter(has).map((p) => `「${p.name}」`);
  return other.length
    ? `本页作品不在此方案中，可以看${other.join('或')}。`
    : '各方案都没有安排本页作品，它和其他版本的关系见「比较路线与版本」。';
}

const planKey = (guide: string) => 'series-plan:' + guide;
export function pickPlan(book: Handbook, saved: string | null) {
  return book.plans.some((p) => p.id === saved) ? saved! : book.defaultPlan;
}
function savedPlan(guide: string) {
  try {
    return sessionStorage.getItem(planKey(guide));
  } catch {
    return null;
  }
}

function Step({
  step: s,
  number,
  current,
  tag,
  highlight,
  staged,
  onLeave,
}: {
  step: HandbookStep;
  /** 末尾的可选项没有编号。 */
  number?: number;
  current: boolean;
  tag: boolean;
  highlight: boolean;
  /** 段名已写出 line，副标题不再重复。 */
  staged: boolean;
  onLeave: () => void;
}) {
  const [open, setOpen] = useState(false);
  // 可暂缓又写了回补办法的步骤，正是读者要做决定的地方，另一种看法不收起。
  const decides = ['建议', '替代'].includes(s.need) && !!s.returnTo;
  const panel = 'sg-step-' + s.id;
  return (
    <li className={['可选', '替代'].includes(s.need) ? 'is-optional' : undefined}>
      <span className="sg-num" aria-hidden="true">
        {number ?? '+'}
      </span>
      <div className={'sg-card' + (highlight ? ' is-current' : '')}>
        <div className="sg-card-row">
          <a
            href={'#/subject/' + s.subjectId}
            aria-current={current ? 'page' : undefined}
            title={s.subjectTitle}
            onClick={onLeave}
          >
            <Poster bangumiId={s.bgm} className="sg-poster" />
            <span className="sg-step-text">
              <span className="sg-step-title">
                <strong>{s.title}</strong>
                {number && s.need !== '必看' && <span className="sg-tag">{s.need}</span>}
                {tag && <span className="sg-tag sg-here">本页作品</span>}
              </span>
              <small>
                {[!staged && s.line, s.range && rangeLabel(s.range)].filter(Boolean).join(' · ')}
              </small>
              <span className="sg-step-why">{s.why}</span>
            </span>
          </a>
          <button
            type="button"
            className="sg-toggle"
            aria-expanded={open}
            aria-controls={panel}
            aria-label={`${s.title}：${open ? '收起说明' : '展开说明'}`}
            onClick={() => setOpen((o) => !o)}
          >
            <ChevronDown size={18} aria-hidden="true" />
          </button>
        </div>
        {decides && <p className="sg-alt">{s.returnTo}</p>}
        {open && (
          <dl className="sg-step-more" id={panel}>
            <div>
              <dt>跳过的影响</dt>
              <dd>{s.loss}</dd>
            </div>
            {s.returnTo && !decides && (
              <div>
                <dt>其他情况</dt>
                <dd>{s.returnTo}</dd>
              </div>
            )}
          </dl>
        )}
      </div>
    </li>
  );
}

export function HandbookRoute({
  guide,
  book,
  id,
  comparing,
  onCompare,
  onBack,
  onLeave,
  onRefresh,
}: {
  guide: string;
  book: Handbook;
  id: string;
  comparing: boolean;
  onCompare: () => void;
  onBack: () => void;
  onLeave: () => void;
  onRefresh: () => void;
}) {
  const [saved, setSaved] = useState(() => savedPlan(guide));
  const planId = pickPlan(book, saved);
  const plan = book.plans.find((p) => p.id === planId)!;
  const recommended = planId === book.defaultPlan;
  const steps = planSteps(book, plan);
  const { main, extras } = splitExtras(steps);
  const stages = splitStages(main);
  const staged = stages.length > 1;
  const first = steps.findIndex((s) => s.subjectId === id);
  const outside = outsideNote(book, plan, id);
  const marks = currentMarks(steps, id);
  const row = (s: HandbookStep, i: number) => (
    <Step
      key={s.id}
      step={s}
      number={i < main.length ? i + 1 : undefined}
      current={s.subjectId === id}
      {...marks[i]}
      staged={staged && i < main.length}
      onLeave={onLeave}
    />
  );
  const root = useRef<HTMLElement>(null);
  const compareButton = useRef<HTMLButtonElement>(null);
  // 比较视图与顺序视图共用一个滚动区：离开时记下位置，返回时恢复。
  const returnTop = useRef<number | null>(null);
  useLayoutEffect(() => {
    const scroller = root.current?.parentElement;
    if (!scroller) return;
    if (comparing) scroller.scrollTop = 0;
    else if (returnTop.current !== null) {
      compareButton.current?.focus({ preventScroll: true });
      scroller.scrollTop = returnTop.current;
      returnTop.current = null;
    }
  }, [comparing]);
  function choose(next: string) {
    setSaved(next);
    try {
      sessionStorage.setItem(planKey(guide), next);
    } catch {
      /* 存储不可用时只在本次弹窗内生效 */
    }
  }
  return (
    <section className="sg-route" ref={root}>
      {/* 顺序视图只隐藏不卸载，保留已展开的步骤和反馈草稿 */}
      <div className="sg-route" hidden={comparing}>
        <div className="sg-why">
          <h3>
            <Lightbulb size={17} aria-hidden="true" />
            {recommended ? '团子推荐' : `为什么选「${plan.name}」`}
          </h3>
          <p>{recommended ? book.pick : plan.why}</p>
          <dl>
            <div>
              <dt>适合</dt>
              <dd>{plan.forWhom}</dd>
            </div>
            <div>
              <dt>取舍</dt>
              <dd>{plan.cost}</dd>
            </div>
            <div>
              <dt>篇幅</dt>
              <dd>{planScale(steps)}</dd>
            </div>
          </dl>
        </div>
        <div className="sg-plans">
          {book.plans.length > 1 && (
            <div className="choice-row compact" role="group" aria-label="观看方案">
              {book.plans.map((p) => (
                <button
                  type="button"
                  key={p.id}
                  aria-pressed={p.id === planId}
                  onClick={() => choose(p.id)}
                >
                  {p.name}
                </button>
              ))}
            </div>
          )}
          <button
            type="button"
            className="link-button sg-compare"
            ref={compareButton}
            onClick={() => {
              returnTop.current = root.current?.parentElement?.scrollTop ?? 0;
              onCompare();
            }}
          >
            <Scale size={16} aria-hidden="true" />
            比较路线与版本
          </button>
        </div>
        {staged && first > 2 && (
          <button
            type="button"
            className="link-button sg-jump"
            onClick={() => {
              const target = root.current?.querySelector<HTMLElement>('[aria-current="page"]');
              target?.focus({ preventScroll: true });
              target?.scrollIntoView({ block: 'center' });
            }}
          >
            <ArrowDown size={16} aria-hidden="true" />
            {first < main.length ? `本页作品在第 ${first + 1} 步` : '本页作品在可选部分'}
          </button>
        )}
        {outside && <p className="sg-auto">{outside}</p>}
        <div className="sg-order" key={'steps-' + planId}>
          {stages.map((stage) => (
            <section key={stage.start} aria-label={stage.name || '观看顺序'}>
              {stage.name && <h3 className="sg-stage">{stage.name}</h3>}
              <ol className="sg-steps sg-steps-book" start={stage.start + 1}>
                {stage.steps.map((s, i) => row(s, stage.start + i))}
              </ol>
            </section>
          ))}
          {extras.length > 0 && (
            <section className="sg-extras" aria-labelledby={'sg-extras-' + guide}>
              <h3 id={'sg-extras-' + guide}>可选，看完再补</h3>
              <ul className="sg-steps sg-steps-book">
                {extras.map((s, i) => row(s, main.length + i))}
              </ul>
            </section>
          )}
        </div>
        <SeriesFeedback
          key={planId}
          id={id}
          guide={guide}
          branch={plan.name}
          book={{
            version: book.version,
            planId,
            steps: steps.map((s, i) => ({
              id: s.id,
              title: (i < main.length ? `${i + 1}. ` : '可选 · ') + s.title,
            })),
          }}
          onRefresh={onRefresh}
        />
      </div>
      {comparing && (
        <div className="sg-compare-view">
          <p>{book.intro}</p>
          <section>
            <h3>选一条路线</h3>
            <div className="sg-plan-grid">
              {book.plans.map((p) => (
                <article key={p.id} className={p.id === planId ? 'is-selected' : undefined}>
                  <h4>
                    {p.name}
                    {p.id === book.defaultPlan && <span className="sg-pick">推荐</span>}
                  </h4>
                  <dl>
                    <dt>适合你，如果…</dt>
                    <dd>{p.forWhom}</dd>
                    <dt>能看到什么</dt>
                    <dd>{p.why}</dd>
                    <dt>取舍</dt>
                    <dd>{p.cost}</dd>
                    <dt>篇幅</dt>
                    <dd>{planScale(planSteps(book, p))}</dd>
                  </dl>
                  <Button
                    type="button"
                    variant={p.id === planId ? 'default' : 'outline'}
                    onClick={() => {
                      if (p.id !== planId) returnTop.current = 0;
                      choose(p.id);
                      onBack();
                    }}
                  >
                    {p.id === planId ? '继续看这条' : '看这条路线'}
                  </Button>
                </article>
              ))}
            </div>
          </section>
          <section>
            <h3>版本之间是什么关系</h3>
            <ul className="sg-relations">
              {groupRelations(book.relations).map(([from, links]) => (
                <li key={from}>
                  <strong>{from}</strong>
                  <ul>
                    {links.map((r) => (
                      <li key={r.kind + r.to}>
                        <span className="sg-kind">{r.kind}</span>
                        <div>
                          <strong>{r.to}</strong>
                          <p>{r.why}</p>
                        </div>
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          </section>
        </div>
      )}
    </section>
  );
}
