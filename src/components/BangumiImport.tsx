import { useEffect, useLayoutEffect, useReducer, useRef, useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import {
  applyFailure,
  bindingChanged,
  previewFailure,
  sourceExample,
  sourceHopeless,
  sourceProblem,
  type AuthReturn,
  type Failure,
} from '../lib/bangumi';
import { useAccount } from './Account';
import { ErrorNotice } from './common';
import { Button } from './ui/button';
import {
  BangumiConnection,
  ConnectButton,
  ConnectNote,
  useBangumiLink,
  type BangumiLink,
} from './BangumiConnection';
import { SettingsSection } from './SettingsSection';

const labels = { collection: '追番状态', rating: '评分', comment: '收藏短评' };
const overwriteLabels = { collection: '追番状态', rating: '评分', comment: '短评' };
type Field = keyof typeof labels;
const fields = Object.keys(labels) as Field[];
const statuses: Record<string, string> = {
  wish: '想看',
  doing: '在看',
  done: '看过',
  hold: '搁置',
  dropped: '弃番',
};
const fieldStates = { absent: '无记录', new: '新增', same: '相同', conflict: '冲突' };
const progressStates = {
  pending: '补录后核对章节',
  keep: '保留本地逐集进度',
  approximate: '可按前几集正篇导入',
  unmatched: '章节资料不足，无法推算',
  exact: '确认后读取精确逐集状态',
};
type PreviewRow = {
  bangumiId: number;
  title: string;
  episodes: number | null;
  availability: 'local' | 'missing' | 'skipped';
  reason: string | null;
  invalidComment: boolean;
  private: boolean;
  progress: keyof typeof progressStates | null;
  watched: number;
  fields: Record<
    Field,
    {
      state: keyof typeof fieldStates;
      local: string | number | null;
      remote: string | number | null;
    }
  > | null;
};
type Preview = {
  token: string;
  username: string;
  authorized: boolean;
  bindingVersion?: string;
  rows: PreviewRow[];
};
/** version 是读取私密收藏时的绑定版本，绑定一变就作废，换回同一个账号也一样。公开收藏为 null。 */
type OwnedPreview = Preview & { version: string | null };
type ImportResult = {
  changed: number;
  collections: number;
  ratings: number;
  comments: number;
  episodes: number;
  unmatchedProgress: number;
  failed: { bangumiId: number; title: string }[];
  exactChanged: number;
  exactPreserved: number;
  exactUnmatched: number;
  exactFailed: { bangumiId: number; title: string }[];
};
type OwnedResult = ImportResult & { version: string | null };
type Source = 'public' | 'account';
const pageSize = 15;
const hasConflict = (row: PreviewRow) =>
  fields.some((key) => row.fields?.[key].state === 'conflict');
const hasNew = (row: PreviewRow) => fields.some((key) => row.fields?.[key].state === 'new');
function valueLabel(key: Field, value: string | number | null) {
  if (value === null || value === '') return '无';
  return key === 'collection' ? statuses[String(value)] || value : value;
}
/** 只说有内容的项，数字为 0 的不占位置。 */
const counted = (items: [string, number, string][], join: string) =>
  items
    .filter(([, n]) => n > 0)
    .map(([before, n, after]) => `${before} ${n} ${after}`.trim())
    .join(join);

/** 设置 → Bangumi。绑定状态只查一份，导入和账号绑定两段共用。切换站内账号时整块重建。 */
export function BangumiSettings({
  returned,
  onReturnSeen,
  focusImport,
  onChanged,
}: {
  returned: AuthReturn | null;
  onReturnSeen: () => void;
  focusImport: boolean;
  onChanged: () => void;
}) {
  const link = useBangumiLink();
  const [connectShown, setConnectShown] = useState(false);
  const [applying, setApplying] = useState(false);
  return (
    <>
      <BangumiImport
        link={link}
        returned={returned}
        onReturnSeen={onReturnSeen}
        focusImport={focusImport}
        onConnectShown={setConnectShown}
        onApplying={setApplying}
        onChanged={onChanged}
      />
      {/* 绑定一变就换成新的按钮。按下时还是旧账号、松开时已经换绑，这一下不会算到新账号上。 */}
      <BangumiConnection
        key={link.version}
        link={link}
        connectShown={connectShown}
        locked={applying}
      />
    </>
  );
}

/** 授权回来后的提示。结果以刚查到的绑定状态为准，地址里写的不算数。 */
function ReturnNotice({
  returned,
  link,
  onPublic,
}: {
  returned: AuthReturn;
  link: BangumiLink;
  onPublic: () => void;
}) {
  const { connection } = link;
  if (link.checking)
    return (
      <p className="inline-notice" role="status">
        正在确认绑定结果…
      </p>
    );
  if (!link.trusted) return null;
  if (connection)
    return (
      <p className="inline-notice" role="status">
        {returned.connected
          ? `已绑定 @${connection.username}。接下来预览收藏，确认后才会导入。`
          : `这次授权没有完成。现在绑定的是 @${connection.username}，可以直接预览收藏。`}
      </p>
    );
  if (!link.enabled) return null;
  return (
    <div className="alert bgm-return" role="alert">
      <p>{returned.connected ? '没有查到绑定结果，请重新绑定。' : returned.message}</p>
      {!returned.publicOnly && (
        <Button type="button" variant="outline" className="small" onClick={onPublic}>
          改用公开收藏
        </Button>
      )}
    </div>
  );
}

function BangumiImport({
  link,
  returned,
  onReturnSeen,
  focusImport,
  onConnectShown,
  onApplying,
  onChanged,
}: {
  link: BangumiLink;
  returned: AuthReturn | null;
  onReturnSeen: () => void;
  focusImport: boolean;
  onConnectShown: (shown: boolean) => void;
  onApplying: (applying: boolean) => void;
  onChanged: () => void;
}) {
  const { accountId } = useAccount();
  const { connection } = link;
  const { version } = link;
  const [choice, setChoice] = useState<Source | null>(null);
  const [username, setUsername] = useState('');
  const [fieldError, setFieldError] = useState('');
  const [failure, setFailure] = useState<Failure | null>(null);
  const [stored, setPreview] = useState<OwnedPreview | null>(null);
  const [imported, setResult] = useState<OwnedResult | null>(null);
  /** 绑定在别处变了，或换绑前的导入刚处理完，用一句话说明。 */
  const [notice, setNotice] = useState('');
  /** 这次读取只要哪些作品的进度，失败后重试时沿用 */
  const [wanted, setWanted] = useState<number[]>([]);
  const [overwrite, setOverwrite] = useState<Partial<Record<Field, boolean>>>({});
  const [approximate, setApproximate] = useState(false);
  const [exact, setExact] = useState(false);
  const [overwriteProgress, setOverwriteProgress] = useState(false);
  const [episodeSubjects, setEpisodeSubjects] = useState<number[]>([]);
  const [filter, setFilter] = useState('all');
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState<'preview' | 'apply' | null>(null);
  const [slow, setSlow] = useState(false);
  const [waitUntil, setWaitUntil] = useState(0);
  const waiting = useSecondsLeft(waitUntil);

  const run = useRef(0),
    working = useRef<'preview' | 'apply' | null>(null),
    reading = useRef<AbortController | null>(null),
    settled = useRef(false);
  const input = useRef<HTMLInputElement>(null),
    action = useRef<HTMLDivElement>(null),
    outcome = useRef<HTMLDivElement>(null);

  const failedReturn = !!returned && !returned.publicOnly && !connection;
  const source: Source = !link.enabled
    ? 'public'
    : (choice ?? (connection || failedReturn ? 'account' : 'public'));
  // 私密预览只有在绑定确认过、版本也对得上时才显示，确认按钮随它一起出现。
  // 重新读取时先收起，开始解绑就不再显示。
  const preview =
    stored &&
    busy !== 'preview' &&
    (!stored.authorized || (link.trusted && link.busy !== 'unlink' && stored.version === version))
      ? stored
      : null;
  const result =
    imported && busy !== 'preview' && (!imported.version || imported.version === version)
      ? imported
      : null;
  const connectShown = source === 'account' && (!connection || !!failure?.rebind);

  // 另一段的绑定按钮要在同一帧里让位，不能先出现两个。
  useLayoutEffect(() => onConnectShown(connectShown), [connectShown, onConnectShown]);
  useEffect(() => onApplying(busy === 'apply'), [busy, onApplying]);
  useEffect(
    () => () => {
      // 离开后，迟到的预览不再写回来。已经提交的导入照常在服务端完成。
      if (working.current === 'preview') run.current++;
      reading.current?.abort();
    },
    [],
  );
  useEffect(() => {
    if (busy !== 'preview') return setSlow(false);
    const timer = setTimeout(() => setSlow(true), 15_000);
    return () => clearTimeout(timer);
  }, [busy]);

  /** 丢掉这次读取和它的结果。填写的内容和服务端要求的等待时间保留。 */
  function clear(keepFailure = false) {
    run.current++;
    working.current = null;
    reading.current?.abort();
    setBusy(null);
    setPreview(null);
    setResult(null);
    setWanted([]);
    resetOptions(false);
    setFieldError('');
    setNotice('');
    if (!keepFailure) setFailure(null);
  }
  function resetOptions(authorized: boolean, episodes: number[] = []) {
    setOverwrite({});
    setApproximate(false);
    setExact(authorized);
    setOverwriteProgress(false);
    setEpisodeSubjects(episodes);
    setFilter('all');
    setPage(1);
  }
  // 绑定版本一变，原来的私密预览、选项、结果和提交资格一起作废。公开收藏不受影响。
  const last = useRef<{ version: string | null; id: number | undefined } | null>(null);
  useEffect(() => {
    if (!link.known) return;
    const before = last.current;
    last.current = { version, id: connection?.bangumiId };
    if (!before || before.version === version) return;
    // 授权回来的提示说的是之前的状态，绑定再变就不适用了。
    onReturnSeen();
    // 已经提交的导入等它自己的结果，不当作没发生。
    if (working.current === 'apply') return;
    const explained = link.isExplained();
    const told = explained || link.busy === 'unlink';
    if (!explained) link.dismiss();
    const lost =
      !!stored?.authorized ||
      !!imported?.version ||
      (working.current === 'preview' && source === 'account');
    if (source === 'account' || stored?.authorized) clear(explained);
    if (explained && failure?.changed) setFailure({ ...failure, message: failure.changed });
    // 解绑后不停在原账号的导入入口上，除非用户正要用它。
    if (version === null && !explained) setChoice(null);
    if (told || !before.version || (before.id === connection?.bangumiId && !lost)) return;
    setNotice(
      !connection
        ? 'Bangumi 绑定已经在别处解除。'
        : before.id === connection.bangumiId
          ? 'Bangumi 绑定信息已变化，之前的预览已经作废，请重新预览。'
          : `Bangumi 绑定信息已变化，现在绑定的是 @${connection.username}。请确认后重新操作。`,
    );
  }, [link.known, version]);
  // 用户开始改绑定后，上面的说明就过去了。
  useEffect(() => {
    if (link.busy) setNotice('');
    if (link.busy !== 'unlink') return;
    // 自己要解绑，在途的私密读取先撤掉。服务端也会中止它，但那个回应不该被当成别处换绑。
    // 已有的私密预览直接作废。解绑没有回应时请求可能还在路上，所以失败了也不放回来。
    if (stored?.authorized || (working.current === 'preview' && source === 'account')) clear();
  }, [link.busy]);

  // 读取时按钮不可点，键盘焦点会丢。结束后交给下一步要看的地方。
  useEffect(() => {
    if (busy || link.stale || !settled.current) return;
    settled.current = false;
    const confirm = outcome.current?.querySelector<HTMLElement>('.bgm-confirm');
    if (fieldError) input.current?.focus();
    else if (failure?.keep && confirm) confirm.focus();
    else if (outcome.current && !failure) outcome.current.querySelector('h3')?.focus();
    else if (!document.activeElement || document.activeElement === document.body)
      action.current?.querySelector<HTMLElement>('button:not(:disabled)')?.focus();
  }, [busy, link.stale]);
  // 从新手引导或授权页过来时，直接停在这一步的操作上。
  const arrived = useRef(!(focusImport || returned));
  useEffect(() => {
    if (arrived.current || link.checking) return;
    arrived.current = true;
    (source === 'public'
      ? input.current
      : action.current?.querySelector<HTMLElement>('button:not(:disabled)')
    )?.focus({ preventScroll: true });
  }, [link.checking]);
  // 重新发起授权后，上一次回跳的提示就过去了，但还停在账号这一边。
  useEffect(() => {
    if (!returned || link.busy !== 'connect') return;
    if (source === 'account') setChoice('account');
    onReturnSeen();
  }, [link.busy]);

  function pick(next: Source) {
    if (working.current) return;
    clear();
    setChoice(next);
    onReturnSeen();
  }

  async function read(from: Source, episodes: number[] = []) {
    if (working.current || waiting) return;
    if (from === 'public') {
      const problem = sourceProblem(username);
      if (problem) {
        setFieldError(problem);
        input.current?.focus();
        return;
      }
    }
    const authorized = from === 'account';
    // 用户点击时看到的绑定版本。对不上就由服务端拒绝，不在这里换成新的。
    if (authorized && (!link.trusted || !version)) return;
    const sent = authorized ? version : null;
    const mine = ++run.current,
      controller = new AbortController();
    working.current = 'preview';
    reading.current = controller;
    setBusy('preview');
    setChoice(from);
    setFieldError('');
    setFailure(null);
    setNotice('');
    setWanted(episodes);
    link.dismiss();
    onReturnSeen();
    try {
      const next = await api<Preview>('/api/me/import/bangumi/preview', {
        method: 'POST',
        accountId,
        signal: controller.signal,
        body: authorized
          ? { authorized: true, bindingVersion: sent }
          : { username: username.trim() },
      });
      if (mine !== run.current) return;
      if (
        authorized &&
        (!next.authorized || next.bindingVersion !== sent || !link.isCurrent(sent))
      ) {
        setPreview(null);
        setResult(null);
        fail({ recheck: true, message: bindingChanged }, from);
      } else {
        setPreview({ ...next, version: sent });
        setResult(null);
        resetOptions(authorized, episodes);
      }
    } catch (error) {
      if (mine !== run.current) return;
      const problem = previewFailure(error, authorized);
      // 服务端还没开始读时，手上原来的预览仍然有效，照原样放回去。
      if (!problem.keep) {
        setPreview(null);
        setResult(null);
      }
      if (problem.field) setFieldError(problem.message);
      else fail(problem, from);
    }
    working.current = null;
    settled.current = true;
    setBusy(null);
  }

  async function apply(plan: OwnedPreview) {
    if (working.current || waiting) return;
    if (plan.authorized && (!link.trusted || plan.version !== version)) return;
    const finish = plan.authorized ? link.holdForImport() : null;
    if (plan.authorized && !finish) return;
    let summary = { failed: true, message: '还不能确认导入结果，请到书架核对。' };
    const mine = ++run.current;
    working.current = 'apply';
    setBusy('apply');
    setFailure(null);
    setNotice('');
    link.dismiss();
    try {
      const response = await api<ImportResult>('/api/me/import/bangumi/apply', {
        method: 'POST',
        accountId,
        body: {
          token: plan.token,
          ...(plan.authorized ? { bindingVersion: plan.version } : {}),
          overwrite,
          approximate,
          exact,
          overwriteProgress,
          ...(episodeSubjects.length ? { episodeSubjects } : {}),
        },
        timeoutMs: 210_000,
      });
      const incomplete = response.failed.length || response.exactFailed.length;
      summary = {
        failed: !!incomplete,
        message:
          `导入完成，更新了 ${response.changed} 部作品。` +
          (incomplete ? '部分资料或进度未能读取，请稍后重新预览核对。' : ''),
      };
      onChanged();
      if (mine !== run.current) return;
      setPreview(null);
      // 导入已经写完，但绑定在途中变了。只说结果，不再列出原账号的内容。
      if (plan.authorized && !link.isCurrent(plan.version))
        setNotice(`绑定变化前确认的导入已经完成，更新了 ${response.changed} 部作品。`);
      else setResult({ ...response, version: plan.version });
    } catch (error) {
      const problem = applyFailure(error, plan.authorized);
      summary = { failed: true, message: problem.message };
      if (mine !== run.current) return;
      // 除了服务端明确没有开始的情况，这份预览都不能再提交一次。
      if (!problem.keep) {
        setPreview(null);
        onChanged();
      }
      fail(problem, plan.authorized ? 'account' : 'public');
    } finally {
      finish?.(summary);
    }
    working.current = null;
    settled.current = true;
    setBusy(null);
  }
  function fail(problem: Failure, from: Source) {
    setFailure(problem);
    if (problem.wait) setWaitUntil(Date.now() + problem.wait * 1000);
    if (problem.recheck) {
      setChoice(from);
      void link.recheck();
    }
  }

  const retrying = !!(failure || stored || imported);
  const readLabel = (first: string) =>
    busy === 'preview'
      ? '正在读取收藏…'
      : waiting
        ? `${waiting} 秒后可以重新预览`
        : retrying
          ? '重新预览'
          : first;
  const readVariant = preview || result?.changed ? 'outline' : 'default';

  return (
    <SettingsSection
      id="bangumi-import"
      className="bangumi-import"
      title="导入收藏"
      hint="先预览，确认后才会写入。短评存成私密总评。"
    >
      {returned && (
        <ReturnNotice
          returned={returned}
          link={link}
          onPublic={() => {
            pick('public');
            requestAnimationFrame(() => input.current?.focus());
          }}
        />
      )}
      {link.busy === 'import' && (
        <p className="bgm-reading" role="status">
          正在导入收藏，请稍候。
        </p>
      )}
      {link.outcome &&
        (link.outcome.failed ? (
          <ErrorNotice message={link.outcome.message} />
        ) : (
          <p className="inline-notice" role="status">
            {link.outcome.message}
          </p>
        ))}
      {notice && (
        <p className="inline-notice" role="status">
          {notice}
        </p>
      )}
      {link.unknown && (
        <ErrorNotice
          message={
            link.known
              ? '暂时查不到最新的绑定状态。确认之前，不能修改绑定或导入私密收藏。'
              : '暂时查不到绑定状态，公开收藏可以照常导入。'
          }
          retry={() => void link.refresh()}
        />
      )}
      {/* 绑定状态通常很快就回来，先占好位置，免得来源选项跳一下。 */}
      <div className={`bgm-panel${link.checking ? ' is-checking' : ''}`} ref={action}>
        {link.enabled ? (
          <fieldset className="bgm-source" disabled={!!busy}>
            <legend className="sr-only">从哪里导入</legend>
            {(
              [
                ['public', '公开收藏', '不用绑定账号'],
                [
                  'account',
                  '我的全部收藏',
                  connection ? `已绑定 @${connection.username}` : '含私密收藏，要先绑定',
                ],
              ] as const
            ).map(([value, title, note]) => (
              <label key={value}>
                <input
                  type="radio"
                  name="bangumi-source"
                  checked={source === value}
                  onChange={() => pick(value)}
                />
                <span>
                  <strong>{title}</strong>
                  <span>{note}</span>
                </span>
              </label>
            ))}
          </fieldset>
        ) : (
          (link.local || link.known) && (
            <p className="side-sub">
              {link.local ? '本机模式' : '本站暂时'}不能绑定 Bangumi 账号，公开收藏可以直接导入。
            </p>
          )
        )}
        {source === 'public' ? (
          <form
            className="bgm-form"
            noValidate
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              void read('public');
            }}
          >
            <label className="login-field">
              Bangumi 个人主页链接、用户名或数字 UID
              <input
                ref={input}
                value={username}
                onChange={(e) => {
                  setUsername(e.target.value);
                  clear();
                  // 输入法还在选字时先不判断。
                  if (!(e.nativeEvent as InputEvent).isComposing)
                    setFieldError(sourceHopeless(e.target.value));
                }}
                onCompositionEnd={(e) => setFieldError(sourceHopeless(e.currentTarget.value))}
                placeholder={sourceExample}
                maxLength={256}
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                disabled={!!busy}
                aria-invalid={!!fieldError}
                aria-describedby="bangumi-source-note"
              />
            </label>
            <p
              id="bangumi-source-note"
              className={fieldError ? 'bgm-field-error' : 'side-sub'}
              role={fieldError ? 'alert' : undefined}
            >
              {fieldError || '在 Bangumi 点自己的头像，就能复制主页链接。填昵称找不到。'}
            </p>
            <Button type="submit" variant={readVariant} disabled={!!busy || !!waiting}>
              {readLabel('预览收藏')}
            </Button>
          </form>
        ) : connection ? (
          <div className="bgm-actions" key={version}>
            {failure?.rebind && <ConnectButton link={link} label="重新授权" />}
            <Button
              type="button"
              variant={failure?.rebind ? 'outline' : readVariant}
              disabled={!!busy || !!waiting || !!link.busy || !link.trusted}
              onClick={() => void read('account', failure ? wanted : [])}
            >
              {readLabel('预览我的收藏')}
            </Button>
          </div>
        ) : (
          <div className="bgm-actions">
            <ConnectButton link={link} label="绑定 Bangumi" />
            <p className="side-sub">绑定后会回到这里，再预览和确认导入。</p>
          </div>
        )}
      </div>
      {connectShown && <ConnectNote link={link} />}
      {busy === 'apply' && !preview && (
        <p className="bgm-reading" role="status">
          绑定变化前确认的导入还在处理，请稍候。
        </p>
      )}
      <p className={busy === 'preview' ? 'bgm-reading' : 'sr-only'} role="status">
        {busy === 'preview' &&
          (slow ? '仍在读取收藏，请稍候。' : '正在读取 Bangumi 收藏，收藏较多时可能需要一些时间。')}
      </p>
      {failure && !preview && <ErrorNotice message={failure.message} />}
      {result && (
        <div className="bangumi-import-result" ref={outcome}>
          <ResultSummary result={result} />
          {result.exactFailed.length > 0 && (
            <details>
              <summary>{result.exactFailed.length} 部作品的精确进度暂未读取</summary>
              <ul>
                {result.exactFailed.map((row) => (
                  <li key={row.bangumiId}>{row.title}</li>
                ))}
              </ul>
              {connection && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={!!busy || !!waiting || !!link.busy || !link.trusted}
                  onClick={() =>
                    void read(
                      'account',
                      result.exactFailed.map((row) => row.bangumiId),
                    )
                  }
                >
                  重新预览并重试这批进度
                </Button>
              )}
            </details>
          )}
          {result.changed > 0 && (
            <Button asChild>
              <a href="#/library">去书架看看</a>
            </Button>
          )}
        </div>
      )}
      {preview && (
        <div className="bangumi-import-preview" ref={outcome}>
          <PreviewBody
            preview={preview}
            busy={busy}
            waiting={waiting}
            locked={preview.authorized && !!link.busy}
            failure={failure}
            options={{ overwrite, approximate, exact, overwriteProgress, episodeSubjects }}
            setOverwrite={setOverwrite}
            setApproximate={setApproximate}
            setExact={setExact}
            setOverwriteProgress={setOverwriteProgress}
            setEpisodeSubjects={setEpisodeSubjects}
            filter={filter}
            setFilter={(value) => {
              setFilter(value);
              setPage(1);
            }}
            page={page}
            setPage={setPage}
            onApply={() => void apply(preview)}
            other={
              link.enabled && {
                label: preview.authorized ? '改用公开收藏' : '改为导入我的全部收藏',
                go: () => pick(preview.authorized ? 'public' : 'account'),
              }
            }
          />
        </div>
      )}
    </SettingsSection>
  );
}

function ResultSummary({ result }: { result: ImportResult }) {
  const written = counted(
    [
      ['', result.collections, '条收藏'],
      ['', result.ratings, '条评分'],
      ['', result.comments, '条短评'],
      ['', result.exactChanged, '集逐集进度'],
      ['', result.episodes, '集推算进度'],
    ],
    '、',
  );
  const left = counted(
    [
      ['有', result.unmatchedProgress, '部作品对不上连续正篇，没有写入进度'],
      ['保留了', result.exactPreserved, '集和 Bangumi 不同的本地进度'],
      ['有', result.exactUnmatched, '集在本站缺少对应章节'],
    ],
    '，',
  );
  return (
    <>
      <h3 tabIndex={-1}>
        {result.changed
          ? `导入完成，更新了 ${result.changed} 部作品`
          : '导入完成，没有内容需要更新'}
      </h3>
      {written && <p>写入 {written}。</p>}
      {left && <p className="side-sub">{left}。</p>}
      {result.failed.length > 0 && (
        <details>
          <summary>{result.failed.length} 部作品资料暂未补齐，可稍后重新预览</summary>
          <ul>
            {result.failed.map((row) => (
              <li key={row.bangumiId}>{row.title}</li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

type Options = {
  overwrite: Partial<Record<Field, boolean>>;
  approximate: boolean;
  exact: boolean;
  overwriteProgress: boolean;
  episodeSubjects: number[];
};
/** 预览：先汇总和确认，逐部明细放在后面。 */
function PreviewBody({
  preview,
  busy,
  waiting,
  locked,
  failure,
  options: { overwrite, approximate, exact, overwriteProgress, episodeSubjects },
  setOverwrite,
  setApproximate,
  setExact,
  setOverwriteProgress,
  setEpisodeSubjects,
  filter,
  setFilter,
  page,
  setPage,
  onApply,
  other,
}: {
  preview: Preview;
  busy: 'preview' | 'apply' | null;
  waiting: number;
  /** 正在改绑定，先不能确认私密收藏 */
  locked: boolean;
  failure: Failure | null;
  options: Options;
  setOverwrite: (value: Options['overwrite']) => void;
  setApproximate: (value: boolean) => void;
  setExact: (value: boolean) => void;
  setOverwriteProgress: (value: boolean) => void;
  setEpisodeSubjects: (value: number[]) => void;
  filter: string;
  setFilter: (value: string) => void;
  page: number;
  setPage: (value: number) => void;
  onApply: () => void;
  other: false | { label: string; go: () => void };
}) {
  const { rows } = preview;
  const conflicts = rows.filter(hasConflict);
  const additions = rows.filter(hasNew);
  const missing = rows.filter((row) => row.availability === 'missing');
  const skipped = rows.filter((row) => row.availability === 'skipped');
  const same = rows.filter(
    (row) => row.availability === 'local' && !hasNew(row) && !hasConflict(row),
  );
  const listed =
    filter === 'conflict' ? conflicts : filter === 'unavailable' ? [...missing, ...skipped] : rows;
  // 汇总里每部只算一次，加起来就是总数，归类和下面每一行的标签一致。
  const fresh = additions.filter((row) => row.availability === 'local' && !hasConflict(row));
  const canExact = preview.authorized && rows.some((row) => row.progress === 'exact');
  const canGuess = rows.some((row) => row.progress === 'approximate' || row.progress === 'pending');
  const canImport =
    additions.length ||
    missing.length ||
    conflicts.some((row) =>
      fields.some((key) => overwrite[key] && row.fields?.[key].state === 'conflict'),
    ) ||
    (approximate && rows.some((row) => row.progress === 'approximate')) ||
    (exact && canExact);

  if (!rows.length)
    return (
      <>
        <h3 tabIndex={-1}>@{preview.username} 没有可以导入的动画收藏</h3>
        {other && (
          <>
            <p className="side-sub">
              {preview.authorized
                ? '收藏在另一个账号里的话，可以填那个账号的主页链接。'
                : '收藏设成仅自己可见时，这里读不到，要从绑定的账号导入。'}
            </p>
            <Button type="button" variant="outline" onClick={other.go}>
              {other.label}
            </Button>
          </>
        )}
      </>
    );
  return (
    <>
      <div>
        <h3 tabIndex={-1}>
          @{preview.username} 的 {rows.length} 部{preview.authorized ? '收藏' : '公开收藏'}
        </h3>
        <p>
          {counted(
            [
              ['', fresh.length, '部有新内容'],
              ['', missing.length, '部要先补录资料'],
              ['', conflicts.length, '部和本地不同'],
              ['', same.length, '部已经一样'],
              ['跳过', skipped.length, '部'],
            ],
            '，',
          )}
          。
        </p>
      </div>
      {conflicts.length > 0 && (
        <fieldset className="bangumi-import-options" disabled={!!busy}>
          <legend>和本地不同的内容，默认保留本地</legend>
          {fields
            .filter((key) => conflicts.some((row) => row.fields?.[key].state === 'conflict'))
            .map((key) => (
              <label key={key}>
                <input
                  type="checkbox"
                  checked={!!overwrite[key]}
                  onChange={(e) => setOverwrite({ ...overwrite, [key]: e.target.checked })}
                />
                用 Bangumi 的{overwriteLabels[key]}数据覆盖团子手记数据
              </label>
            ))}
          {conflicts.some((row) => row.fields?.rating.state === 'conflict') && (
            <p className="side-sub">覆盖前的评分可以在作品的「评分历史」里找到。</p>
          )}
          {conflicts.some((row) => row.fields?.comment.state === 'conflict') && (
            <p className="side-sub">
              覆盖前的私密总评可以在该笔记的「版本历史」里找到。公开或仅关注者可见的总评会保留，Bangumi
              短评另存为私密总评。
            </p>
          )}
        </fieldset>
      )}
      {canExact && (
        <fieldset className="bangumi-import-options" disabled={!!busy}>
          <legend>逐集观看进度</legend>
          <label>
            <input type="checkbox" checked={exact} onChange={(e) => setExact(e.target.checked)} />
            导入每一集的精确进度
          </label>
          <label>
            <input
              type="checkbox"
              checked={overwriteProgress}
              disabled={!exact}
              onChange={(e) => setOverwriteProgress(e.target.checked)}
            />
            用 Bangumi 的逐集状态覆盖冲突的本地进度
          </label>
          <p className="side-sub">
            {episodeSubjects.length > 0
              ? `这次只读取已选的 ${episodeSubjects.length} 部作品进度。`
              : '默认读取全部作品，也可以展开下面的作品单独选。'}
          </p>
        </fieldset>
      )}
      {canGuess && (
        <div>
          <label className="bangumi-import-check">
            <input
              type="checkbox"
              checked={approximate}
              disabled={!!busy}
              onChange={(e) => setApproximate(e.target.checked)}
            />
            对没有本地进度且章节连续的作品，按 Bangumi 的已看集数标记前几集正篇
          </label>
          <p className="side-sub">
            公开收藏只提供已看集数，跳着看的话会不准。已有的本地进度会保留。
          </p>
        </div>
      )}
      <div className="bgm-confirm" tabIndex={-1}>
        {failure && <ErrorNotice message={failure.message} />}
        {canImport ? (
          <Button type="button" disabled={!!busy || !!waiting || locked} onClick={onApply}>
            {busy === 'apply' ? '正在导入…' : waiting ? `${waiting} 秒后可以确认` : '确认导入'}
          </Button>
        ) : (
          <p className="side-sub">
            {conflicts.length
              ? '没有新增内容。需要改用 Bangumi 的数据时，先勾选上面的覆盖选项。'
              : '本地已经是最新的，不需要导入。'}
          </p>
        )}
        <p className={busy === 'apply' ? 'side-sub' : 'sr-only'} role="status">
          {busy === 'apply' && '正在导入。补录番剧资料可能需要几分钟，请不要关闭此页面。'}
        </p>
      </div>
      <div className="bgm-rows">
        <label className="bangumi-import-filter">
          逐部查看
          <select value={filter} onChange={(e) => setFilter(e.target.value)}>
            <option value="all">全部作品</option>
            <option value="conflict">有冲突</option>
            <option value="unavailable">待补录或跳过</option>
          </select>
        </label>
        {listed.length === 0 && <p className="side-sub">没有符合条件的作品。</p>}
        {listed.slice((page - 1) * pageSize, page * pageSize).map((row) => (
          <details className="bangumi-import-row" key={row.bangumiId}>
            <summary>
              <strong>{row.title}</strong>
              {row.private && <span>仅自己可见</span>}
              <span>
                {row.reason ||
                  (row.availability === 'missing'
                    ? '待补录'
                    : hasConflict(row)
                      ? '有冲突'
                      : hasNew(row)
                        ? '有新增'
                        : '无新字段')}
              </span>
            </summary>
            <dl>
              {fields.map((key) => {
                const value = row.fields?.[key];
                return (
                  value &&
                  value.state !== 'absent' && (
                    <div key={key}>
                      <dt>
                        {labels[key]} · {fieldStates[value.state]}
                      </dt>
                      <dd>Bangumi：{valueLabel(key, value.remote)}</dd>
                      {value.state === 'conflict' && <dd>本地：{valueLabel(key, value.local)}</dd>}
                    </div>
                  )
                );
              })}
              {row.progress && (
                <div>
                  <dt>观看进度</dt>
                  <dd>
                    {row.episodes !== null && `Bangumi 已看 ${row.episodes} 集 · `}
                    {progressStates[row.progress]}
                    {row.progress === 'keep' && `（本地已看 ${row.watched} 集）`}
                  </dd>
                </div>
              )}
              {preview.authorized && exact && row.progress === 'exact' && (
                <div>
                  <dt>
                    <label>
                      <input
                        type="checkbox"
                        checked={episodeSubjects.includes(row.bangumiId)}
                        disabled={!!busy}
                        onChange={(e) =>
                          setEpisodeSubjects(
                            e.target.checked
                              ? [...episodeSubjects, row.bangumiId]
                              : episodeSubjects.filter((id) => id !== row.bangumiId),
                          )
                        }
                      />
                      只读取选中作品的精确进度
                    </label>
                  </dt>
                </div>
              )}
              {row.invalidComment && (
                <div>
                  <dt>短评已跳过</dt>
                  <dd>正文超过本站长度限制。</dd>
                </div>
              )}
            </dl>
          </details>
        ))}
        {listed.length > pageSize && (
          <div className="data-actions">
            <Button
              type="button"
              variant="outline"
              disabled={page === 1}
              onClick={() => setPage(page - 1)}
            >
              上一页
            </Button>
            <span>
              第 {page} / {Math.ceil(listed.length / pageSize)} 页
            </span>
            <Button
              type="button"
              variant="outline"
              disabled={page * pageSize >= listed.length}
              onClick={() => setPage(page + 1)}
            >
              下一页
            </Button>
          </div>
        )}
      </div>
    </>
  );
}

/** 距离某个时刻还有几秒。只用于服务端明确要求的等待。 */
function useSecondsLeft(until: number) {
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (until <= Date.now()) return;
    const timer = setInterval(() => {
      tick();
      if (Date.now() >= until) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [until]);
  return Math.max(0, Math.ceil((until - Date.now()) / 1000));
}
