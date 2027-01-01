import { useRef, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { Poster } from './components/common';

export type Related = {
  id: string;
  bangumiId: number;
  title: string;
  airDate: string | null;
  kind: string;
  platform?: string | null;
};
type Tone = 'story' | 'film' | 'side' | 'version' | 'world' | 'far';
export type Shelf = { label: string; tone: Tone; works: Related[] };

/** 不超过这个数量时逐条列出；更多时改用海报书架。 */
const FEW = 5;
/** 书架每类先露出的数量：宽屏一排，手机两排。 */
const ROW = 6;

/** 顺序即展示顺序：先是故事前后，最后是联动等远亲。 */
const shelves: [label: string, tone: Tone, kinds: string[]][] = [
  ['前传', 'story', ['prequel']],
  ['续作', 'story', ['sequel']],
  ['本篇', 'story', ['parent', 'main']],
  ['剧场版', 'film', ['side:剧场版']],
  ['OVA', 'side', ['side:OVA']],
  ['番外', 'side', ['side']],
  ['总集', 'version', ['summary']],
  ['原作', 'version', ['original']],
  ['其他版本', 'version', ['alternateVersion']],
  ['改编', 'version', ['adaptation']],
  ['衍生', 'world', ['spinoff']],
  ['同一世界观', 'world', ['world']],
  ['平行世界', 'world', ['alternateWorld']],
  ['角色关联', 'far', ['character']],
  ['联动', 'far', ['collaboration']],
  ['相关', 'far', []],
];

const year = (x: Related) => x.airDate?.slice(0, 4) || '日期待定';
const byDate = (a: Related, b: Related) => (a.airDate || '9999').localeCompare(b.airDate || '9999');

/** 按关系归类，类内按首播时间。作品多时把番外里的剧场版和 OVA 单独拿出来。 */
export function shelve(items: Related[]): Shelf[] {
  const split = items.length > FEW;
  const find = (kind: string) => shelves.findIndex(([, , kinds]) => kinds.includes(kind));
  const found = shelves.map(([label, tone]): Shelf => ({ label, tone, works: [] }));
  for (const x of items) {
    let at = split ? find(x.kind + ':' + x.platform) : -1;
    if (at < 0) at = find(x.kind);
    found[at < 0 ? found.length - 1 : at].works.push(x);
  }
  return found
    .filter((s) => s.works.length)
    .map((s) => ({ ...s, works: [...s.works].sort(byDate) }));
}

const lead = (title: string) => title.match(/^(.{2,}?)[\s：:]+(?=\S)/)?.[1];

/** 多数作品共用的系列名，例如「名侦探柯南」；不够普遍时返回空串。 */
export function sharedName(items: Related[]) {
  const counts = new Map<string, number>();
  for (const x of items) {
    const name = lead(x.title);
    if (name) counts.set(name, (counts.get(name) || 0) + 1);
  }
  const [name, count] = [...counts].sort((a, b) => b[1] - a[1])[0] || ['', 0];
  return count >= 4 && count >= items.length * 0.4 ? name : '';
}

/** 省去重复的系列名。剩下的部分单独看不懂时（第二季、剧场版、VS…）保留全名。 */
export function shortTitle(title: string, names: string[]) {
  const name = lead(title);
  if (!name || !names.includes(name)) return title;
  const rest = title.slice(name.length).replace(/^[\s：:]+/, '');
  const unclear =
    /^(vs\b|第.{1,3}[季期部]|part|season|(剧场版|OVA|OAD|TV版?|SP|特别篇)?\s*[\dIVXⅠ-Ⅻ]*$)/i;
  return rest.length < 2 || unclear.test(rest) ? title : rest;
}

/** 整类作品很多时按年代分段。 */
export function decades(works: Related[]): [label: string, works: Related[]][] {
  if (works.length <= ROW * 2) return [['', works]];
  const map = new Map<string, Related[]>();
  for (const x of works) {
    const label = x.airDate ? x.airDate.slice(0, 3) + '0 年代' : '日期待定';
    map.set(label, [...(map.get(label) || []), x]);
  }
  return map.size > 1 ? [...map] : [['', works]];
}

export function RelatedWorks({
  items,
  original,
  onLeave,
}: {
  items: Related[];
  /** 本页作品的原名：没有译名的关联作品常以它开头。 */
  original: string;
  onLeave: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [picked, setPicked] = useState('');
  const groups = shelve(items);

  if (items.length <= FEW)
    return (
      <ul className="sg-few">
        {groups.flatMap((g) =>
          g.works.map((x) => (
            <li key={x.id}>
              <a href={'#/subject/' + x.id} onClick={onLeave}>
                <Poster bangumiId={x.bangumiId} subjectId={x.id} className="sg-poster" />
                <span className="sg-few-text">
                  <span className={'sg-label tone-' + g.tone}>{g.label}</span>
                  <strong>{x.title}</strong>
                  <small>{[x.platform, year(x)].filter(Boolean).join(' · ')}</small>
                </span>
                <ArrowRight size={18} className="sg-go" aria-hidden="true" />
              </a>
            </li>
          )),
        )}
      </ul>
    );

  const names = [sharedName(items), original];
  const large = groups.filter((g) => g.works.length > ROW);
  const whole = groups.length === 1 ? groups[0] : groups.find((g) => g.label === picked);
  const pick = (label: string) => {
    setPicked(label);
    // 「+N」点完就消失，焦点交给对应的分类按钮
    requestAnimationFrame(() => {
      root.current?.scrollIntoView({ block: 'start' });
      root.current
        ?.querySelector<HTMLElement>('.sg-filter [aria-pressed="true"]')
        ?.focus({ preventScroll: true });
    });
  };
  const card = (x: Related) => (
    <a
      key={x.id}
      className="sg-work"
      href={'#/subject/' + x.id}
      aria-label={x.title + '，' + year(x)}
      onClick={onLeave}
    >
      <Poster bangumiId={x.bangumiId} subjectId={x.id} className="sg-cover" />
      <strong>{shortTitle(x.title, names)}</strong>
      <small>{year(x)}</small>
    </a>
  );

  return (
    <div className="sg-shelves" ref={root}>
      {groups.length > 1 && large.length > 0 && (
        <div className="sg-filter" role="group" aria-label="作品分类">
          <button type="button" aria-pressed={!whole} onClick={() => pick('')}>
            全部
          </button>
          {large.map((g) => (
            <button
              type="button"
              key={g.label}
              className={'tone-' + g.tone}
              aria-pressed={whole === g}
              onClick={() => pick(g.label)}
            >
              {g.label} <span>{g.works.length}</span>
            </button>
          ))}
        </div>
      )}
      {whole ? (
        decades(whole.works).map(([label, works]) => (
          <section key={label} className="sg-decade">
            {label ? (
              <h3>{label}</h3>
            ) : (
              groups.length === 1 && (
                <h3 className={'sg-label tone-' + whole.tone}>{whole.label}</h3>
              )
            )}
            <div className="sg-works-grid">{works.map(card)}</div>
          </section>
        ))
      ) : (
        <div className="sg-works-grid sg-overview">
          {groups.map((g) => {
            const rest = g.works.length > ROW ? g.works.length - ROW + 1 : 0;
            return (
              <section
                key={g.label}
                className={'sg-shelf sg-span-' + Math.min(g.works.length, ROW)}
              >
                <h3 className={'sg-label tone-' + g.tone}>{g.label}</h3>
                <div>
                  {g.works.slice(0, rest ? ROW - 1 : ROW).map(card)}
                  {rest > 0 && (
                    <button
                      type="button"
                      className={'sg-rest tone-' + g.tone}
                      aria-label={'查看全部 ' + g.works.length + ' 部' + g.label}
                      onClick={() => pick(g.label)}
                    >
                      <b>+{rest}</b>
                      看全部
                    </button>
                  )}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
