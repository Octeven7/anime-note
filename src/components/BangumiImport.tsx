import { useState, type FormEvent } from 'react';
import { api, isApiCode } from '../lib/api';
import { ErrorNotice } from './common';
import { Button } from './ui/button';
import { useBangumiConnection } from './BangumiConnection';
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
type Preview = { token: string; username: string; authorized: boolean; rows: PreviewRow[] };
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
const pageSize = 15;
const hasConflict = (row: PreviewRow) =>
  fields.some((key) => row.fields?.[key].state === 'conflict');
const hasNew = (row: PreviewRow) => fields.some((key) => row.fields?.[key].state === 'new');
function valueLabel(key: Field, value: string | number | null) {
  if (value === null || value === '') return '无';
  return key === 'collection' ? statuses[String(value)] || value : value;
}

export function BangumiImport({
  accountId,
  onChanged,
}: {
  accountId: string | null;
  onChanged: () => void;
}) {
  const [username, setUsername] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [overwrite, setOverwrite] = useState<Partial<Record<Field, boolean>>>({});
  const [approximate, setApproximate] = useState(false);
  const [exact, setExact] = useState(false);
  const [overwriteProgress, setOverwriteProgress] = useState(false);
  const [episodeSubjects, setEpisodeSubjects] = useState<number[]>([]);
  const connected = useBangumiConnection().data?.connection;
  const [filter, setFilter] = useState('all');
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState<'preview' | 'apply' | null>(null);
  const [error, setError] = useState('');
  const rows = preview?.rows || [];
  const conflicts = rows.filter(hasConflict);
  const additions = rows.filter(hasNew);
  const missing = rows.filter((row) => row.availability === 'missing');
  const skipped = rows.filter((row) => row.availability === 'skipped');
  const duplicates = rows.filter(
    (row) => row.availability === 'local' && !hasNew(row) && !hasConflict(row),
  );
  const listed =
    filter === 'conflict' ? conflicts : filter === 'unavailable' ? [...missing, ...skipped] : rows;
  const canImport =
    additions.length ||
    missing.length ||
    conflicts.some((row) =>
      fields.some((key) => overwrite[key] && row.fields?.[key].state === 'conflict'),
    ) ||
    (approximate && rows.some((row) => row.progress === 'approximate')) ||
    (exact && rows.some((row) => row.progress === 'exact'));

  async function load(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    await loadPreview(false);
  }

  async function loadPreview(authorized: boolean, retryEpisodes: number[] = []) {
    if (busy) return;
    setBusy('preview');
    setError('');
    setPreview(null);
    setResult(null);
    setOverwrite({});
    setApproximate(false);
    setExact(authorized);
    setOverwriteProgress(false);
    setEpisodeSubjects(retryEpisodes);
    setFilter('all');
    setPage(1);
    try {
      setPreview(
        await api<Preview>('/api/me/import/bangumi/preview', {
          method: 'POST',
          accountId,
          body: authorized ? { authorized: true } : { username: username.trim() },
        }),
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function apply(plan: Preview) {
    if (busy) return;
    setBusy('apply');
    setError('');
    try {
      const response = await api<ImportResult>('/api/me/import/bangumi/apply', {
        method: 'POST',
        accountId,
        body: {
          token: plan.token,
          overwrite,
          approximate,
          exact,
          overwriteProgress,
          ...(episodeSubjects.length ? { episodeSubjects } : {}),
        },
        timeoutMs: 210_000,
      });
      setResult(response);
      setPreview(null);
      onChanged();
    } catch (e) {
      if (isApiCode(e, 'IMPORT_PREVIEW_STALE')) setPreview(null);
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <SettingsSection
      id="bangumi-import"
      className="bangumi-import"
      title="导入收藏"
      hint="先预览再导入，短评保存为私密总评。"
    >
      <form className="bangumi-import-form" onSubmit={load}>
        <label className="login-field">
          Bangumi 个人主页链接、用户名或数字 UID
          <input
            value={username}
            onChange={(e) => {
              setUsername(e.target.value);
              setPreview(null);
              setResult(null);
              setError('');
            }}
            required
            maxLength={256}
            autoCapitalize="none"
            spellCheck={false}
            disabled={!!busy}
          />
        </label>
        <Button type="submit" disabled={!!busy || !username.trim()}>
          {busy === 'preview' ? '正在读取收藏…' : '预览导入'}
        </Button>
      </form>
      {connected && (
        <Button
          type="button"
          variant="outline"
          disabled={!!busy}
          onClick={() => void loadPreview(true)}
        >
          预览已绑定账号 @{connected.username} 的收藏
        </Button>
      )}
      {error && <ErrorNotice message={error} />}
      {result && (
        <div className="bangumi-import-result" role="status">
          <p>
            已更新 {result.changed} 部作品，写入 {result.collections} 条收藏、{result.ratings}{' '}
            条评分、{result.comments} 条短评及 {result.episodes} 集推算进度。
          </p>
          {result.unmatchedProgress > 0 && (
            <p>另有 {result.unmatchedProgress} 部作品无法对应连续正篇，未写入进度。</p>
          )}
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
          {(result.exactChanged > 0 || result.exactPreserved > 0 || result.exactUnmatched > 0) && (
            <p>
              精确进度更新 {result.exactChanged} 集，保留本地冲突 {result.exactPreserved}{' '}
              集，缺少章节对应 {result.exactUnmatched} 集。
            </p>
          )}
          {result.exactFailed.length > 0 && (
            <details>
              <summary>{result.exactFailed.length} 部作品的精确进度暂未读取</summary>
              <ul>
                {result.exactFailed.map((row) => (
                  <li key={row.bangumiId}>{row.title}</li>
                ))}
              </ul>
              {connected && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={!!busy}
                  onClick={() =>
                    void loadPreview(
                      true,
                      result.exactFailed.map((row) => row.bangumiId),
                    )
                  }
                >
                  重新预览并重试这批进度
                </Button>
              )}
            </details>
          )}
        </div>
      )}
      {preview && (
        <div className="bangumi-import-preview">
          <p role="status">
            @{preview.username} · {rows.length} 部
            {preview.authorized ? '收藏（含仅自己可见）' : '公开收藏'} · 含新增字段{' '}
            {additions.length} 部 · 冲突 {conflicts.length} 部 · 相同或无新字段 {duplicates.length}{' '}
            部 · 待补录 {missing.length} 部 · 跳过 {skipped.length} 部
          </p>
          {conflicts.length > 0 && (
            <fieldset className="bangumi-import-options" disabled={!!busy}>
              <legend>冲突默认保留本地</legend>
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
          {preview.authorized && rows.some((row) => row.progress === 'exact') && (
            <fieldset className="bangumi-import-options" disabled={!!busy}>
              <legend>逐集观看进度</legend>
              <label>
                <input
                  type="checkbox"
                  checked={exact}
                  onChange={(e) => setExact(e.target.checked)}
                />
                按 Bangumi 章节 ID 导入精确进度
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
              <p>
                {episodeSubjects.length > 0
                  ? `此次只读取已选的 ${episodeSubjects.length} 部作品进度。`
                  : '默认读取全部作品的逐集进度。展开作品可指定要读取的作品。'}
              </p>
            </fieldset>
          )}
          {rows.some((row) => row.progress === 'approximate' || row.progress === 'pending') && (
            <label className="bangumi-import-check">
              <input
                type="checkbox"
                checked={approximate}
                disabled={!!busy}
                onChange={(e) => setApproximate(e.target.checked)}
              />
              对没有本地进度且章节连续的作品，按 Bangumi 的已看集数标记前几集正篇
            </label>
          )}
          {rows.some((row) => row.episodes) && (
            <p className="side-sub">
              公开收藏只提供已看集数。推算进度可能和跳集记录不同，已有本地进度会保留。
            </p>
          )}
          {rows.length > 0 && (
            <>
              <label className="bangumi-import-filter">
                显示
                <select
                  value={filter}
                  onChange={(e) => {
                    setFilter(e.target.value);
                    setPage(1);
                  }}
                >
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
                            {value.state === 'conflict' && (
                              <dd>本地：{valueLabel(key, value.local)}</dd>
                            )}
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
            </>
          )}
          {!rows.length && <p>未读取到可导入的动画收藏。</p>}
          {busy === 'apply' && (
            <p role="status">正在导入。补录番剧资料可能需要几分钟，请耐心等待并保持此页面打开。</p>
          )}
          <Button type="button" disabled={!!busy || !canImport} onClick={() => void apply(preview)}>
            {busy === 'apply' ? '正在导入…' : '确认导入'}
          </Button>
        </div>
      )}
    </SettingsSection>
  );
}
