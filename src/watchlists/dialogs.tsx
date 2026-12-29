import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Check, FolderPlus, LockKeyhole, Trash2, X } from 'lucide-react';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
} from '../components/ui/dialog';
import { Button } from '../components/ui/button';
import { ErrorNotice, LoadingIndicator, Poster } from '../components/common';
import type { Memberships, Watchlist, WatchStatus } from '../lib/watchlistsApi';
import { undoOf, useList, useWatchlists, type Panel } from './context';
import { MascotArt, Pager, SearchBox, Unsettled } from './parts';
import {
  MASCOTS,
  NAME_MAX,
  TEXT_MAX,
  changedFields,
  draftOf,
  explain,
  listUrl,
  nameProblem,
  rebase,
  statusLabel,
  textLength,
  titleOf,
  type Draft,
  type Failure,
  type Subject,
} from './model';

function Shell({
  title,
  wide,
  children,
  actions,
}: {
  title: string;
  wide?: boolean;
  children: ReactNode;
  actions?: ReactNode;
}) {
  const { open, working, giveBack } = useWatchlists();
  return (
    <Dialog open onOpenChange={(v) => !v && !working && open(null)}>
      <DialogPortal>
        <DialogOverlay className="dialog-overlay" />
        <DialogContent
          className={`wl-dialog${wide ? ' is-wide' : ''}`}
          aria-describedby={undefined}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            giveBack();
          }}
          onEscapeKeyDown={(e) => {
            // 正在选字时按 Esc 是取消拼音，不是关窗。
            if (e.isComposing) e.preventDefault();
          }}
        >
          <header className="wl-dialog-head">
            <DialogTitle className="drawer-title wl-dialog-title">{title}</DialogTitle>
            <DialogClose asChild>
              <button type="button" className="wl-round" aria-label="关闭" disabled={working}>
                <X size={18} aria-hidden="true" />
              </button>
            </DialogClose>
          </header>
          {children}
          <Unsettled />
          {actions && <footer className="wl-dialog-actions">{actions}</footer>}
        </DialogContent>
      </DialogPortal>
    </Dialog>
  );
}
function Cancel({ also }: { also?: () => void }) {
  const { open, working } = useWatchlists();
  return (
    <Button
      type="button"
      variant="ghost"
      disabled={working}
      onClick={() => {
        also?.();
        open(null);
      }}
    >
      取消
    </Button>
  );
}

/**
 * 结果可能在弹窗关掉之后才回来，例如用户按了后退，或结果不明时先关了窗。
 * 这时不能再替用户关别的弹窗或换页，失败也要改在页面上说，不能悄悄丢掉。
 */
function useOutcome() {
  const { open, say } = useWatchlists();
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const here = useCallback(() => alive.current, []);
  return {
    here,
    close: () => {
      if (here()) open(null);
    },
    refused: (show: (e: Failure) => void) => (e: Failure) =>
      here() ? show(e) : say(explain(e), { failed: true }),
  };
}

type Kept = { draft: Draft; base?: Draft };
const blank: Draft = { name: '', description: '', mascot: 'soda' };
function EditDialog({ list, subjects = [] }: { list?: Watchlist; subjects?: Subject[] }) {
  const { client, write, open, say, settleBulk, locked, working, views } = useWatchlists();
  const { here, close, refused } = useOutcome();
  // 误触关窗不丢内容：没保存的填写留在内存里，再打开时接着写。点「取消」或保存成功才清掉。
  // 连同当时对照的版本一起记，期间别处改过也只接回自己动过的字段。
  const keep = 'draft:' + (list?.id ?? 'new');
  const [kept] = useState(() => views.get(keep) as Kept | undefined);
  const forget = () => views.delete(keep);
  // base 是对照用的最新已保存版本。只提交自己动过的字段，别处改的其他字段不会被盖掉。
  const [base, setBase] = useState(list),
    [draft, setDraft] = useState<Draft>(() =>
      list
        ? kept?.base
          ? rebase(kept.draft, kept.base, list)
          : draftOf(list)
        : (kept?.draft ?? blank),
    ),
    [rereading, setRereading] = useState(false),
    [problem, setProblem] = useState(''),
    [message, setMessage] = useState('');
  // 保存中、结果不明和读回最新版本时不接受新输入：看到的就是正在处理的那一份，
  // 迟到的结果没有机会盖掉或丢掉后来写的字。
  const frozen = locked || rereading;
  const nameInput = useRef<HTMLInputElement>(null);
  const update = (next: Draft, from: Watchlist | undefined) => {
    views.set(keep, { draft: next, ...(from ? { base: draftOf(from) } : {}) } satisfies Kept);
    setDraft(next);
  };
  const change = (patch: Partial<Draft>) => {
    if (!frozen) update({ ...draft, ...patch }, base);
  };
  function refuse(e: Failure) {
    if (e.code === 'WL_NAME_EXISTS') {
      setProblem(explain(e));
      nameInput.current?.focus();
      return;
    }
    if (e.code === 'WL_STALE' && base && client) {
      setRereading(true);
      setMessage('片单刚在别处改过，正在读取最新内容…');
      client
        .detail(base.id)
        .then(
          (latest) => {
            if (!here()) return;
            setBase(latest);
            update(rebase(draft, base, latest), latest);
            setMessage(
              `片单刚在别处改过，本次没有保存。现在的名称是「${latest.name}」。你改过的内容还在，请核对后再保存。`,
            );
          },
          (failed: Failure) =>
            setMessage(
              failed.code === 'NOT_FOUND'
                ? explain(failed)
                : '片单刚在别处改过，本次没有保存，也没能读到最新内容。你填写的还在，请稍后再点一次保存。',
            ),
        )
        .finally(() => setRereading(false));
      return;
    }
    setMessage(explain(e));
  }
  function save(e: FormEvent) {
    e.preventDefault();
    if (!client || frozen) return;
    setMessage('');
    const wrong = nameProblem(draft.name);
    setProblem(wrong);
    if (wrong) return nameInput.current?.focus();
    if (textLength(draft.description.trim()) > TEXT_MAX) return;
    if (base) {
      const patch = changedFields(draft, base);
      if (!Object.keys(patch).length) {
        forget();
        return open(null);
      }
      void write(() => client.edit(base.id, { expectedVersion: base.version, patch }), {
        saved: () => {
          forget();
          close();
          say('已保存片单');
        },
        refused: refused(refuse),
      });
      return;
    }
    const ids = subjects.map((s) => s.id);
    const input = { name: draft.name.trim(), description: draft.description.trim() };
    void write(
      () =>
        client.create({
          ...input,
          mascot: draft.mascot,
          ...(ids.length ? { subjectIds: ids } : {}),
        }),
      {
        saved: (r) => {
          forget();
          settleBulk(ids);
          const made = r.affected[0];
          // 用户已经离开这个弹窗，就只告诉他结果，不替他换页。
          if (ids.length || !here()) {
            close();
            say(ids.length ? `已新建片单并加入 ${made.added} 部` : '已新建片单', {
              jump: { label: '查看片单', href: listUrl(made.listId) },
            });
            return;
          }
          location.hash = listUrl(made.listId);
          open({
            kind: 'add',
            list: { id: made.listId, name: input.name, version: made.version },
          });
        },
        refused: refused(refuse),
      },
    );
  }
  const left = TEXT_MAX - textLength(draft.description.trim());
  return (
    <Shell title={list ? '编辑片单' : '新建片单'}>
      <form className="wl-form" onSubmit={save}>
        <div className="wl-dialog-body">
          {kept && <p className="wl-sub">已接着上次没保存的内容。</p>}
          <label>
            <span className="wl-field-head">
              片单名称
              <small>
                {textLength(draft.name.trim())} / {NAME_MAX}
              </small>
            </span>
            <input
              ref={nameInput}
              autoFocus
              value={draft.name}
              readOnly={frozen}
              placeholder="例如，周五下班后看"
              aria-invalid={!!problem}
              aria-describedby={problem ? 'wl-name-problem' : undefined}
              onChange={(e) => {
                change({ name: e.target.value });
                setProblem('');
              }}
            />
          </label>
          {problem && (
            <p id="wl-name-problem" className="filter-error" role="alert">
              {problem}
            </p>
          )}
          <label>
            <span className="wl-field-head">
              简介（选填）
              <small className={left < 0 ? 'wl-danger' : ''}>
                {TEXT_MAX - left} / {TEXT_MAX}
              </small>
            </span>
            <textarea
              rows={2}
              value={draft.description}
              readOnly={frozen}
              placeholder="把什么样的番放进来？"
              aria-invalid={left < 0}
              onChange={(e) => change({ description: e.target.value })}
            />
          </label>
          <fieldset className="wl-mascots" disabled={frozen}>
            <legend>挑一只封面团子</legend>
            {MASCOTS.map((m) => (
              <label key={m.id} style={{ background: m.tint }}>
                <input
                  type="radio"
                  name="wl-mascot"
                  value={m.id}
                  aria-label={m.label}
                  checked={draft.mascot === m.id}
                  onChange={() => change({ mascot: m.id })}
                />
                <img src={m.art} alt="" />
                {draft.mascot === m.id && <Check size={14} strokeWidth={3} aria-hidden="true" />}
              </label>
            ))}
          </fieldset>
          <p className="wl-sub">
            <LockKeyhole size={14} aria-hidden="true" /> 仅自己可见
            {subjects.length > 0 && ` · 同时加入 ${subjects.length} 部番剧`}
          </p>
          {base && (
            <button
              type="button"
              className="link-button wl-danger"
              disabled={frozen}
              onClick={() => open({ kind: 'delete', list: base })}
            >
              <Trash2 size={15} aria-hidden="true" /> 删除片单
            </button>
          )}
          {message && (
            <p className="filter-error" role="alert">
              {message}
            </p>
          )}
        </div>
        <footer className="wl-dialog-actions">
          <Cancel also={forget} />
          <Button type="submit" disabled={frozen || left < 0}>
            {working
              ? '正在保存…'
              : rereading
                ? '正在读取…'
                : list
                  ? '保存修改'
                  : subjects.length
                    ? '创建并加入'
                    : '创建并选番'}
          </Button>
        </footer>
      </form>
    </Shell>
  );
}

function DeleteDialog({ list }: { list: Extract<Panel, { kind: 'delete' }>['list'] }) {
  const { client, write, say, locked, working } = useWatchlists();
  const { here, close, refused } = useOutcome();
  const [target, setTarget] = useState(list),
    [rereading, setRereading] = useState(false),
    [message, setMessage] = useState('');
  return (
    <Shell
      title={`删除「${target.name}」？`}
      actions={
        <>
          <Cancel />
          <Button
            disabled={locked || rereading}
            onClick={() =>
              client &&
              void write(() => client.delete(target.id, target.version), {
                saved: (r) => {
                  close();
                  if (location.hash.startsWith(listUrl(target.id))) location.hash = listUrl();
                  say('片单已删除', { undo: undoOf(r) });
                },
                refused: refused((e) => {
                  setMessage(explain(e));
                  if (e.code !== 'WL_STALE') return;
                  setRereading(true);
                  client
                    .detail(target.id)
                    .then(
                      (latest) => {
                        setTarget(latest);
                        setMessage(
                          `片单刚在别处改过，现在收录 ${latest.total} 部，本次没有删除。确认后请再点一次。`,
                        );
                      },
                      (failed: Failure) =>
                        setMessage(
                          failed.code === 'NOT_FOUND'
                            ? explain(failed)
                            : '片单刚在别处改过，本次没有删除，也没能读到最新内容。请稍后再试。',
                        ),
                    )
                    .finally(() => here() && setRereading(false));
                }),
              })
            }
          >
            {working ? '正在删除…' : '确认删除'}
          </Button>
        </>
      }
    >
      <div className="wl-dialog-body">
        <p>
          只删除这张片单，追番状态、笔记和评分都会保留。删除后{' '}
          {client?.capabilities.undoSeconds ?? 10} 秒内可以撤销。
        </p>
        {message && (
          <p className="filter-error" role="alert">
            {message}
          </p>
        )}
      </div>
    </Shell>
  );
}

/** 「部分收录」用原生的半选状态表示，读屏也能读出来。 */
function Tick({
  checked,
  partial,
  ...rest
}: { checked: boolean; partial?: boolean } & Omit<
  React.InputHTMLAttributes<HTMLInputElement>,
  'type' | 'checked'
>) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = !!partial && !checked;
  }, [partial, checked]);
  return <input ref={ref} type="checkbox" checked={checked} {...rest} />;
}

export function AssignDialog({ subjects: given }: { subjects: Subject[] }) {
  const { client, write, open, say, settleBulk, locked, working } = useWatchlists();
  const { close, refused } = useOutcome();
  const [subjects, setSubjects] = useState(given),
    // 只记用户改动过的片单，重新读取后仍能对上；没碰过的片单不会提交。
    [wanted, setWanted] = useState<Map<string, boolean>>(() => new Map()),
    [message, setMessage] = useState(''),
    [missing, setMissing] = useState<string[]>([]);
  const ids = subjects.map((s) => s.id),
    one = given.length === 1;
  const { data, error, loading, reload } = useList<Memberships>(
    'assign:' + given.map((s) => s.id).join(),
    ids.join(),
    (c, signal) => c.memberships({ subjectIds: ids, limit: 100 }, signal),
  );
  const max = client?.capabilities.maxLists ?? 20;
  const rows = (data?.items ?? []).map(({ list, included }) => {
    const count = included.filter((id) => ids.includes(id)).length;
    const full = count === ids.length;
    return { list, included, count, full, want: wanted.get(list.id) ?? full };
  });
  const changes = rows.filter((r) => r.want !== r.full);
  function save() {
    if (!client || !changes.length) return;
    setMessage('');
    setMissing([]);
    void write(
      () =>
        client.changes(
          changes.map(({ list, want, included }) => ({
            listId: list.id,
            expectedVersion: list.version,
            ...(want ? { add: ids.filter((id) => !included.includes(id)) } : { remove: ids }),
          })) as Parameters<typeof client.changes>[0],
        ),
      {
        saved: (r) => {
          close();
          settleBulk(ids);
          const joined = changes.filter((c) => c.want);
          say(one ? '已更新所属片单' : `已加入 ${joined.length} 张片单`, {
            undo: undoOf(r),
            ...(joined.length === 1
              ? { jump: { label: '查看片单', href: listUrl(joined[0].list.id) } }
              : {}),
          });
        },
        refused: refused((e) => {
          setMessage(explain(e));
          if (e.code === 'WL_SUBJECT_UNAVAILABLE')
            setMissing((e.details?.subjectIds ?? []).filter((id) => ids.includes(id)));
          else if (e.code === 'WL_STALE' || e.code === 'NOT_FOUND') reload();
        }),
      },
    );
  }
  return (
    <Shell
      title={one ? '管理所属片单' : '加入片单'}
      actions={
        <>
          <Cancel />
          <Button
            disabled={locked || loading || !changes.length || changes.length > max}
            onClick={save}
          >
            {working
              ? '正在保存…'
              : one || !changes.length
                ? '保存修改'
                : `加入 ${changes.length} 张片单`}
          </Button>
        </>
      }
    >
      <div className="wl-dialog-body">
        <p>
          <strong>{one ? `《${given[0].title}》` : `已选择 ${subjects.length} 部番剧`}</strong>
        </p>
        <p className="wl-sub">
          {one ? '取消勾选就会移出片单，追番状态不变。' : '已收录的会自动跳过。'}
        </p>
        <button
          type="button"
          className="link-button"
          disabled={locked}
          onClick={() => open({ kind: 'edit', subjects })}
        >
          <FolderPlus size={17} aria-hidden="true" /> 新建片单并加入
        </button>
        {error && !data ? (
          <ErrorNotice message={explain(error)} retry={reload} />
        ) : !data ? (
          <LoadingIndicator />
        ) : (
          <div className="wl-rows">
            {rows.map(({ list, count, full, want }) => (
              <label className="wl-row" key={list.id}>
                <MascotArt id={list.mascot} size={42} />
                <span className="wl-row-text">
                  <b>{list.name}</b>
                  <small>
                    {list.total} 部
                    {full ? ' · 已收录' : count > 0 ? ` · 已收录其中 ${count} 部` : ''}
                  </small>
                </span>
                <Tick
                  checked={want}
                  partial={count > 0 && !full}
                  disabled={locked || (!one && full)}
                  aria-label={list.name}
                  onChange={(e) => setWanted(new Map(wanted).set(list.id, e.currentTarget.checked))}
                />
              </label>
            ))}
            {!rows.length && <p className="wl-sub">还没有片单，先新建一张吧。</p>}
          </div>
        )}
        {changes.length > max && (
          <p className="filter-error" role="alert">
            一次最多修改 {max} 张片单，请分几次保存。
          </p>
        )}
        {message && (
          <p className="filter-error" role="alert">
            {message}
          </p>
        )}
        {missing.length > 0 && missing.length < ids.length && (
          <div className="wl-missing">
            <p className="wl-sub">
              {subjects
                .filter((s) => missing.includes(s.id))
                .map((s) => `《${s.title}》`)
                .join('')}
            </p>
            <Button
              variant="outline"
              disabled={locked}
              onClick={() => {
                setSubjects((all) => all.filter((s) => !missing.includes(s.id)));
                setMissing([]);
                setMessage('已去掉不可用的番剧，请核对后再保存。');
              }}
            >
              去掉这 {missing.length} 部
            </Button>
          </div>
        )}
      </div>
    </Shell>
  );
}

const GROUPS: [WatchStatus | '', string][] = [
  ['wish', '想看'],
  ['doing', '在看'],
  ['done', '看完'],
  ['', '全部番剧'],
];
const ROWS = 50;
function AddDialog({ list }: { list: Extract<Panel, { kind: 'add' }>['list'] }) {
  const { client, write, say, locked, working } = useWatchlists();
  const { close, refused } = useOutcome();
  const [q, setQ] = useState(''),
    [status, setStatus] = useState<WatchStatus | ''>('wish'),
    [page, setPage] = useState(1),
    [picked, setPicked] = useState<Map<string, string>>(() => new Map()),
    [message, setMessage] = useState('');
  const { data, error, loading, reload } = useList(
    'add:' + list.id,
    JSON.stringify([q, status, page]),
    (c, signal) =>
      c.candidates(
        list.id,
        {
          ...(q.trim() ? { q: q.trim() } : {}),
          ...(status ? { status } : {}),
          page,
          limit: ROWS,
        },
        signal,
      ),
  );
  const max = client?.capabilities.maxSubjects ?? 100;
  const free = (data?.items ?? []).filter((r) => !r.inList);
  const all = free.length > 0 && free.every((r) => picked.has(r.item.id));
  function choose(rows: typeof free, on: boolean) {
    const next = new Map(picked);
    for (const { item } of rows)
      if (!on) next.delete(item.id);
      else if (next.size < max) next.set(item.id, titleOf(item));
    setMessage(on && rows.some((r) => !next.has(r.item.id)) ? `一次最多加入 ${max} 部。` : '');
    setPicked(next);
  }
  const scroller = useRef<HTMLDivElement>(null);
  const turn = (to: number) => {
    setPage(to);
    scroller.current?.scrollTo(0, 0);
  };
  function save() {
    if (!client || !data || !picked.size) return;
    setMessage('');
    void write(
      () =>
        client.changes([
          { listId: list.id, expectedVersion: data.version, add: [...picked.keys()] },
        ]),
      {
        saved: (r) => {
          close();
          say(`已加入 ${r.affected[0].added} 部番剧`, { undo: undoOf(r) });
        },
        refused: refused((e) => {
          const gone = e.details?.subjectIds;
          if (e.code === 'WL_SUBJECT_UNAVAILABLE' && gone?.length) {
            const names = gone.filter((id) => picked.has(id)).map((id) => `《${picked.get(id)}》`);
            setPicked(new Map([...picked].filter(([id]) => !gone.includes(id))));
            setMessage(`${names.join('')}暂时不能加入，已从选择中去掉。请核对后再保存。`);
          } else setMessage(explain(e));
          if (e.code === 'WL_STALE') reload();
        }),
      },
    );
  }
  return (
    <Shell
      wide
      title={`添加到「${list.name}」`}
      actions={
        <>
          <Cancel />
          <Button disabled={locked || loading || !picked.size} onClick={save}>
            {working ? '正在保存…' : `加入 ${picked.size} 部`}
          </Button>
        </>
      }
    >
      <div className="wl-tools">
        <SearchBox
          label="搜索番名、别名或标签"
          value={q}
          onSearch={(v) => {
            setQ(v);
            setPage(1);
          }}
        />
        <div className="wl-chips" role="group" aria-label="选番范围">
          {GROUPS.map(([value, label]) => (
            <button
              type="button"
              className="wl-chip"
              key={label}
              aria-pressed={status === value}
              onClick={() => {
                setStatus(value);
                setPage(1);
              }}
            >
              {label}
            </button>
          ))}
          <button
            type="button"
            className="link-button"
            disabled={!free.length || locked}
            onClick={() => choose(free, !all)}
          >
            {all ? '取消本页' : '全选本页'}
          </button>
        </div>
      </div>
      <div className="wl-dialog-body" ref={scroller} aria-busy={loading}>
        {error && !data ? (
          <ErrorNotice message={explain(error)} retry={reload} />
        ) : !data ? (
          <LoadingIndicator />
        ) : data.items.length ? (
          <div className="wl-rows">
            {data.items.map(({ item, inList }) => (
              <label className={`wl-row${inList ? ' is-in' : ''}`} key={item.id}>
                <span className="wl-thumb">
                  <Poster
                    url={item.image_url}
                    bangumiId={item.bangumi_id}
                    subjectId={item.id}
                    title={titleOf(item)}
                  />
                </span>
                <span className="wl-row-text">
                  <b>{titleOf(item)}</b>
                  <small>
                    {[item.air_date?.slice(0, 4), item.platform, statusLabel(item.status)]
                      .filter(Boolean)
                      .join(' · ')}
                  </small>
                </span>
                {inList && <small>已收录</small>}
                <Tick
                  checked={inList || picked.has(item.id)}
                  disabled={inList || locked}
                  aria-label={titleOf(item)}
                  onChange={(e) => choose([{ item, inList }], e.currentTarget.checked)}
                />
              </label>
            ))}
          </div>
        ) : (
          <p className="wl-sub">
            没有匹配的作品。{' '}
            {(q || status) && (
              <button
                type="button"
                className="link-button"
                onClick={() => {
                  setQ('');
                  setStatus('');
                  setPage(1);
                }}
              >
                浏览全部番剧
              </button>
            )}
          </p>
        )}
        {data && <Pager page={page} size={ROWS} total={data.total} onPage={turn} />}
      </div>
      {message && (
        <p className="filter-error wl-dialog-note" role="alert">
          {message}
        </p>
      )}
    </Shell>
  );
}

export function WatchlistDialogs() {
  const { panel } = useWatchlists();
  if (!panel) return null;
  if (panel.kind === 'edit')
    return <EditDialog key={panel.list?.id ?? 'new'} list={panel.list} subjects={panel.subjects} />;
  if (panel.kind === 'delete') return <DeleteDialog key={panel.list.id} list={panel.list} />;
  if (panel.kind === 'assign') return <AssignDialog subjects={panel.subjects} />;
  return <AddDialog key={panel.list.id} list={panel.list} />;
}
