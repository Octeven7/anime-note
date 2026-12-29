import { useEffect, useRef, useState } from 'react';
import { Check } from 'lucide-react';
import { useAccount } from '../components/Account';
import { ErrorNotice } from '../components/common';
import { Button } from '../components/ui/button';
import { formatDate } from '../lib/api';
import type { Plan, WatchlistSummary } from '../lib/watchlistsApi';
import { localOnlyText } from '../RestoreReview';
import { useWatchlists } from '../watchlists/context';
import { NAME_MAX, listUrl } from '../watchlists/model';
import { ConfirmRestore, ConflictRows } from './ConflictRows';
import {
  copyProblem,
  finalChoices,
  insertedText,
  listContents,
  personalContents,
  type Loaded,
  type Range,
} from './model';
import type { Result, Review, ScopedRestore, Stage } from './useScopedRestore';

export function Steps({ labels, step }: { labels: string[]; step: number }) {
  return (
    <ol className="steps">
      {labels.map((label, i) => (
        <li
          key={label}
          className={step > i + 1 ? 'is-done' : step === i + 1 ? 'is-current' : ''}
          aria-current={step === i + 1 ? 'step' : undefined}
        >
          <span>{step > i + 1 ? '✓' : i + 1}</span>
          {label}
        </li>
      ))}
    </ol>
  );
}

const stepOf = (stage: Stage) =>
  stage.at === 'choose' || stage.at === 'checking' ? 1 : stage.at === 'review' ? 2 : 3;

export function ScopedRestorePanel({
  restore,
  onClose,
}: {
  restore: ScopedRestore;
  onClose: () => void;
}) {
  const { file, stage } = restore;
  const box = useRef<HTMLDivElement>(null);
  // 选好文件和换到下一步时，把视线和焦点一起带过去。
  // 读屏和键盘用户不会停在已经消失的按钮上，手机上也不用自己往下找。
  const step = file && stage.at !== 'checking' && stage.at !== 'saving' ? stage.at : '';
  useEffect(() => {
    if (!step) return;
    box.current?.focus({ preventScroll: true });
    box.current?.scrollIntoView({ block: 'start' });
  }, [step]);
  if (!file) return null;
  return (
    <div
      className="restore-plan drop-in"
      ref={box}
      tabIndex={-1}
      role="group"
      aria-label="恢复备份"
    >
      <Steps labels={['选择内容', '核对', '恢复']} step={stage.at === 'done' ? 4 : stepOf(stage)} />
      <Source file={file} />
      {(stage.at === 'choose' || stage.at === 'checking') && (
        <Choose restore={restore} file={file} onClose={onClose} />
      )}
      {(stage.at === 'review' || stage.at === 'saving') && (
        <Checked
          key={stage.review.expiresAt ?? 'missing'}
          restore={restore}
          file={file}
          review={stage.review}
          busy={stage.at === 'saving'}
        />
      )}
      {stage.at === 'unknown' && <Unknown restore={restore} stage={stage} onClose={onClose} />}
      {stage.at === 'done' && <Done result={stage.result} onClose={onClose} />}
    </div>
  );
}

function useOwner(file: Loaded) {
  const { accountId, user } = useAccount();
  return {
    mine: file.archive.owner === (accountId ?? 'local-user'),
    me: user?.username ? `@${user.username}` : '这台设备上的记录',
  };
}
function Source({ file }: { file: Loaded }) {
  const { mine } = useOwner(file);
  return (
    <p className="rs-source">
      <strong>{file.name}</strong>
      <span>
        备份于 {formatDate(file.archive.exportedAt)} · {mine ? '来自当前账号' : '来自另一个账号'}
      </span>
    </p>
  );
}

function Choose({
  restore,
  file,
  onClose,
}: {
  restore: ScopedRestore;
  file: Loaded;
  onClose: () => void;
}) {
  const { range, stage, problem } = restore;
  const { phase } = useWatchlists();
  const { mine, me } = useOwner(file);
  const [agreed, agree] = useState(false);
  const checking = stage.at === 'checking';
  const closed = phase === 'off' || phase === 'readOnly' || phase === 'absent';
  const lists = listContents(file.archive);
  const records = file.personal ? personalContents(file.personal.data) || '草稿和其他记录' : '';
  const options: [Range, string, string, string][] = [
    ['all', '恢复全部', `${records}、${lists}`, ''],
    ['personal', '只恢复个人记录', records, '现有片单不会改变'],
    ['watchlists', '只恢复片单', lists, '追番、笔记和评分不会改变'],
  ];
  return (
    <>
      {file.personal ? (
        <fieldset className="rs-ranges" disabled={checking}>
          <legend>要恢复哪些内容？</legend>
          {options.map(([value, title, contents, effect]) => {
            const off = closed && value !== 'personal';
            return (
              <label key={value} className={range === value ? 'is-picked' : ''}>
                <input
                  type="radio"
                  name="restore-range"
                  checked={range === value}
                  disabled={off}
                  onChange={() => restore.pickRange(value)}
                />
                <span>
                  <strong>{title}</strong>
                  <span>{contents}</span>
                  {(off || effect) && <small>{off ? '片单暂时不能恢复' : effect}</small>}
                </span>
              </label>
            );
          })}
        </fieldset>
      ) : (
        <p>
          这份文件只有片单：{lists}。追番、笔记和评分不会改变。
          {closed && '片单暂时不能恢复，请保留文件。'}
        </p>
      )}
      {!mine && (
        <label className="rs-agree">
          <input
            type="checkbox"
            checked={agreed}
            disabled={checking}
            onChange={(e) => agree(e.target.checked)}
          />
          <span>这份备份来自另一个账号，我确认把内容恢复到 {me}</span>
        </label>
      )}
      {problem && <ErrorNotice message={problem} />}
      {checking && (
        <p role="status">正在核对，尚未写入任何内容。文件较大时可能需要几分钟，请不要关闭页面。</p>
      )}
      <div className="data-actions">
        <Button
          type="button"
          disabled={checking || !range || (!mine && !agreed) || (closed && range !== 'personal')}
          onClick={() => restore.check()}
        >
          {checking ? '正在核对…' : problem ? '重新核对' : '核对内容'}
        </Button>
        <Button type="button" variant="ghost" onClick={checking ? restore.back : onClose}>
          取消
        </Button>
      </div>
    </>
  );
}

const clock = (value: string) =>
  new Date(value).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });

function Checked({
  restore,
  file,
  review,
  busy,
}: {
  restore: ScopedRestore;
  file: Loaded;
  review: Review;
  busy: boolean;
}) {
  const { personal, lists, skipped, canConfirm, expiresAt } = review;
  const { choices, listChoices } = restore;
  const [expired, expire] = useState(false);
  useEffect(() => {
    if (!expiresAt) return;
    const timer = setTimeout(() => expire(true), Math.max(0, Date.parse(expiresAt) - Date.now()));
    return () => clearTimeout(timer);
  }, [expiresAt]);
  const picked = lists ? finalChoices(listChoices, lists, file.archive) : [];
  const left =
    choices.split('?').length -
    1 +
    (lists?.conflicts.filter((c) => !listChoices[c.sourceId]?.action).length ?? 0);
  const added = personal && insertedText(personal.inserted);
  return (
    <>
      {personal && (
        <section className="rs-part">
          <h3>个人记录</h3>
          <p>
            {added ? `将新增${added}。恢复的笔记都是私密的。` : '没有要新增的内容，站内已经有了。'}
          </p>
          <ConflictRows
            rows={personal.conflicts}
            choices={choices}
            set={restore.setChoices}
            busy={busy}
          />
        </section>
      )}
      {lists && (
        <section className="rs-part">
          <h3>片单</h3>
          <p>{listSummary(lists)}</p>
          {canConfirm && <ListConflicts restore={restore} file={file} plan={lists} busy={busy} />}
          {lists.missing.length > 0 && <Missing file={file} plan={lists} skipped={!!skipped} />}
        </section>
      )}
      {personal ? (
        <p>{localOnlyText}</p>
      ) : (
        <p>只恢复片单，不改动追番、笔记和评分，也不会同步到 Bangumi。</p>
      )}
      {!canConfirm && lists ? (
        <div className="data-actions">
          <Button
            type="button"
            onClick={() =>
              restore.check(lists.missing.map((m) => m.bangumiId).sort((a, b) => a - b))
            }
          >
            跳过这 {lists.missing.length} 部，继续核对
          </Button>
          <Button type="button" variant="outline" onClick={restore.back}>
            返回修改
          </Button>
        </div>
      ) : expired && !busy ? (
        <>
          <ErrorNotice message="核对已经超过 15 分钟，没有写入任何内容，请重新核对。" />
          <div className="data-actions">
            <Button type="button" onClick={() => restore.check(skipped)}>
              重新核对
            </Button>
            <Button type="button" variant="outline" onClick={restore.back}>
              返回修改
            </Button>
          </div>
        </>
      ) : (
        <>
          <p className="rs-hint" role="status">
            {busy
              ? '正在恢复，请不要关闭页面。'
              : left
                ? `还有 ${left} 处没有选择。`
                : !picked
                  ? '有片单名称需要修改。'
                  : expiresAt && `请在 ${clock(expiresAt)} 前确认，过后需要重新核对。`}
          </p>
          <div className="data-actions">
            <ConfirmRestore
              overwrites={choices.split('1').length - 1}
              disabled={left > 0 || !picked}
              busy={busy}
              onConfirm={() => restore.confirm(picked ?? [])}
            />
            <Button type="button" variant="outline" disabled={busy} onClick={restore.back}>
              返回修改
            </Button>
          </div>
        </>
      )}
    </>
  );
}

function listSummary({ create, unchanged, conflicts, missing }: Plan) {
  const parts = [
    create && `将新建 ${create} 张`,
    unchanged && `${unchanged} 张和站内一样，不重复添加`,
    conflicts.length && `${conflicts.length} 张和站内现有片单冲突`,
  ].filter(Boolean);
  if (parts.length) return parts.join('，') + '。';
  return missing.length ? '' : '文件里没有片单，站内片单不会改变。';
}

const reasons = {
  name: '站内已有同名片单，内容不一样',
  id: '站内这张片单改过名',
  both: '站内这张片单的内容改过',
};
function ListConflicts({
  restore,
  file,
  plan,
  busy,
}: {
  restore: ScopedRestore;
  file: Loaded;
  plan: Plan;
  busy: boolean;
}) {
  const { listChoices, setListChoice, setAllLists } = restore;
  if (!plan.conflicts.length) return null;
  return (
    <>
      <p>现有片单不会被覆盖。可以保留现有的，或把备份里的另存成一张新片单。</p>
      {plan.conflicts.length > 1 && (
        <div className="data-actions">
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => setAllLists('keep')}
          >
            全部保留现有
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => setAllLists('copy')}
          >
            全部另存
          </Button>
        </div>
      )}
      {plan.conflicts.map((c) => {
        const choice = listChoices[c.sourceId] ?? { name: c.suggestedName };
        const problem = copyProblem(listChoices, c.sourceId, plan, file.archive);
        const id = 'rs-name-' + c.sourceId;
        return (
          <fieldset key={c.sourceId} className="rs-conflict" disabled={busy}>
            <legend>{c.incoming.name}</legend>
            <p>{reasons[c.reason]}。</p>
            <label className="rs-choice">
              <input
                type="radio"
                name={'list-' + c.sourceId}
                checked={choice.action === 'keep'}
                onChange={() => setListChoice(c.sourceId, { ...choice, action: 'keep' })}
              />
              <span>
                <b>保留现有</b>　{c.current.name} · {c.current.total} 部 · 更新于{' '}
                {formatDate(c.current.updatedAt)}
              </span>
            </label>
            <label className="rs-choice">
              <input
                type="radio"
                name={'list-' + c.sourceId}
                checked={choice.action === 'copy'}
                onChange={() => setListChoice(c.sourceId, { ...choice, action: 'copy' })}
              />
              <span>
                <b>另存一张</b>　备份里有 {c.incoming.total} 部 · 更新于{' '}
                {formatDate(c.incoming.updatedAt)}
              </span>
            </label>
            {choice.action === 'copy' && (
              <div className="rs-name">
                <label htmlFor={id}>新片单的名称</label>
                <input
                  id={id}
                  value={choice.name}
                  maxLength={NAME_MAX * 2}
                  aria-invalid={!!problem}
                  aria-describedby={problem ? id + '-note' : undefined}
                  onChange={(e) =>
                    setListChoice(c.sourceId, { action: 'copy', name: e.target.value })
                  }
                />
                {problem && (
                  <small id={id + '-note'} role="alert">
                    {problem}
                  </small>
                )}
              </div>
            )}
          </fieldset>
        );
      })}
    </>
  );
}

function Missing({ file, plan, skipped }: { file: Loaded; plan: Plan; skipped: boolean }) {
  const [all, showAll] = useState(false);
  const names = new Map(file.archive.data.watchlists.map((w) => [w.id, w.name]));
  const places = plan.missing.reduce((n, m) => n + m.sourceIds.length, 0);
  const shown = all ? plan.missing : plan.missing.slice(0, 8);
  return (
    <div className="rs-missing">
      <p>
        <strong>
          {skipped
            ? `将跳过 ${plan.missing.length} 部番，共 ${places} 处收录。`
            : `有 ${plan.missing.length} 部番因资料缺失或访问受限，暂时无法加入片单。`}
        </strong>{' '}
        {skipped
          ? '片单里的其他番照常恢复，跳过的以后不会自动补上，请保留备份文件。'
          : '可以保留备份以后再试，也可以先跳过这些番。'}
      </p>
      <ul>
        {shown.map((m) => (
          <li key={m.bangumiId}>
            <span>{m.name || `名称未提供（Bangumi 编号 ${m.bangumiId}）`}</span>
            <small>
              {m.sourceIds
                .map((id) => names.get(id))
                .filter(Boolean)
                .join('、')}
            </small>
          </li>
        ))}
      </ul>
      {plan.missing.length > shown.length && (
        <Button type="button" variant="outline" className="small" onClick={() => showAll(true)}>
          显示全部 {plan.missing.length} 部
        </Button>
      )}
    </div>
  );
}

function Unknown({
  restore,
  stage,
  onClose,
}: {
  restore: ScopedRestore;
  stage: Extract<Stage, { at: 'unknown' }>;
  onClose: () => void;
}) {
  return (
    <div className="rs-unknown" role="alert">
      <p>
        <strong>还没确认恢复是否成功。</strong>
        {stage.note} 内容可能已经写入，请先核对结果，不要直接再恢复一次。
      </p>
      <p>
        也可以重新核对文件：已经恢复的内容不会重复写入。如果看到刚才另存的片单，说明上次已经成功。
      </p>
      <div className="data-actions">
        {stage.canCheck && (
          <Button type="button" disabled={stage.working} onClick={() => restore.resolve('check')}>
            {stage.working ? '正在核对…' : '核对结果'}
          </Button>
        )}
        {stage.canRetry && (
          <Button
            type="button"
            variant="outline"
            disabled={stage.working}
            onClick={() => restore.resolve('retry')}
          >
            按原内容重试
          </Button>
        )}
        <Button type="button" variant="outline" disabled={stage.working} onClick={restore.back}>
          重新核对文件
        </Button>
        <Button type="button" variant="ghost" disabled={stage.working} onClick={onClose}>
          关闭
        </Button>
      </div>
    </div>
  );
}

function listResult(s: WatchlistSummary) {
  return (
    [
      s.created && `新建 ${s.created} 张`,
      s.copied && `另存 ${s.copied} 张`,
      s.kept && `保留现有 ${s.kept} 张`,
      s.unchanged && `${s.unchanged} 张原本就一样`,
    ]
      .filter(Boolean)
      .join('，') || '没有变化'
  );
}
export function Done({ result, onClose }: { result: Result; onClose: () => void }) {
  const lists: WatchlistSummary | undefined =
    result.scope === 'watchlists' ? result : result.watchlists;
  return (
    <div className="rs-done" role="status">
      <p className="rs-done-title">
        <Check size={20} strokeWidth={3} aria-hidden="true" />
        <strong>
          {result.scope === 'all'
            ? '恢复完成'
            : result.scope === 'personal'
              ? '个人记录恢复完成'
              : '片单恢复完成'}
        </strong>
      </p>
      {result.scope !== 'watchlists' && (
        <p>
          个人记录：已按你的选择恢复，备份里共 {result.notes} 篇笔记
          {result.replaced > 0 && `，覆盖 ${result.replaced} 项`}
          {result.kept > 0 && `，保留现有 ${result.kept} 项`}。
        </p>
      )}
      {lists && (
        <p>
          片单：{listResult(lists)}。
          {lists.subjectsSkipped > 0 &&
            `跳过了 ${lists.subjectsSkipped} 部番，共 ${lists.membersSkipped} 处收录，请保留备份文件。`}
        </p>
      )}
      {!lists && <p>没有恢复片单，现有片单没有改变。</p>}
      <div className="data-actions">
        {lists && (
          <Button asChild variant="outline">
            <a href={listUrl()}>去看片单</a>
          </Button>
        )}
        <Button type="button" variant="outline" onClick={onClose}>
          完成
        </Button>
      </div>
    </div>
  );
}
