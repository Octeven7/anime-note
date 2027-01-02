import { SeriesGuide } from './SeriesGuide';
import { Avatar } from './Avatar';
import { useEffect, useRef, useState } from 'react';
import { SyncNotice } from './components/SyncNotice';
import {
  PenLine,
  Check,
  Bookmark,
  RefreshCw,
  ShieldAlert,
  ExternalLink,
  ArrowLeft,
  Heart,
  MessageCircle,
  ChevronDown,
  Share2,
} from 'lucide-react';
import { api, useRemote, formatDate, isApiCode } from './lib/api';
import { Button } from './components/ui/button';
import { Poster, Feel, Empty, ErrorNotice, DetailSkeleton } from './components/common';
import { NoteList } from './NotesPage';
import { NoteBody } from './Markdown';
import { SubjectRating } from './components/SubjectRating';
import { FeelingCurve, type EpisodeSummary } from './components/FeelingCurve';
import { CurveRecord } from './components/CurveRecord';
import { FinishCard } from './components/FinishCard';
import {
  celebrated,
  finalEpisode,
  justFinished,
  setCelebrated,
  type FinalState,
} from './lib/finished';
import { afterDialog } from './motion/dialogs';
import { flyToShelf } from './motion/extras';
import { Roll } from './motion/hooks';
import { logoMood, shake, stampOn } from './motion/moods';
import { ImpressionReplies } from './components/ImpressionReplies';
import { FeedbackDialog } from './components/Inbox';
import { SubjectLists } from './watchlists/SubjectLists';
import type { ReportTarget } from './lib/messages';
import { useAccount, usePersonalScope } from './components/Account';
import { useBangumiConnection } from './components/BangumiConnection';
import { StatusMenu } from './components/Dropdown';
import { ShareCardFeature, shareCardsEnabled } from './components/ShareCardFeature';
import { profileUrl } from './lib/community';
import { useSubject } from './lib/useSubject';
import { moveSeen } from './lib/seenLists';
import { cleanTags } from './components/tags';
import type { Subject, Episode, Feeling, Note, Progress, Impression, Page } from './types';

const refreshLabels = {
  all: '全部资料',
  ratings: '评分人数与分布',
  episodes: '章节信息',
  characters: '角色与声优',
  staff: '制作人员',
  metadata: '简介与基础资料',
};
const STATUS: [string, string][] = [
  ['wish', '想看'],
  ['doing', '在看'],
  ['done', '看完'],
  ['hold', '搁置'],
  ['dropped', '弃番'],
];
const TABS: [Tab, string][] = [
  ['summary', '概览'],
  ['episodes', '章节'],
  ['cast', '角色与声优'],
  ['notes', '我的笔记'],
];
type Tab = 'summary' | 'episodes' | 'cast' | 'notes';
const TAG_COLORS = [
  'var(--pink-soft)',
  'var(--green-soft)',
  'var(--yellow-soft)',
  'var(--blue-soft)',
  'var(--purple-soft)',
];

/** 详情页标签：在通用去噪之外，再去掉与作品名、别名、平台和制作公司重复的项。 */
function subjectTags(s: Subject, studio: string) {
  return cleanTags(s.tags, [
    s.platform,
    s.name,
    s.name_cn,
    ...(s.aliases || []),
    ...studio.split(' / '),
  ]);
}

export default function Detail({
  id,
  revision,
  onChanged,
  onRecord,
  onEdit,
}: {
  id: string;
  revision: number;
  onChanged: () => void;
  onRecord: (s: Subject, e?: Episode, n?: Note, f?: Feeling) => void;
  onEdit: (n: Note) => void;
}) {
  const account = useAccount();
  const scope = usePersonalScope();
  const [preview, setPreview] = useState<Feeling | null>(null),
    [cheering, setCheering] = useState(false);
  const [tab, setTab] = useState<Tab>('summary'),
    [extras, setExtras] = useState(false),
    [visible, setVisible] = useState(50),
    [castLimit, setCastLimit] = useState(12),
    [message, setMessage] = useState(''),
    [busy, setBusy] = useState(false),
    [refreshOpen, setRefreshOpen] = useState(false),
    [selectedId, setSelectedId] = useState<string | undefined>(),
    [watchBusy, setWatchBusy] = useState<string | null>(null),
    [sharing, setSharing] = useState(false);
  const extrasBox = useRef<HTMLInputElement>(null);
  const detail = useSubject(id);
  const bangumi = useBangumiConnection();
  const personal = useRemote<{ progress: Progress; summary: { episodes: EpisodeSummary[] } }>(
    `${id}:${revision}`,
    async (signal, ctx) => {
      const [progress, summary] = await Promise.all([
        api<Progress>(`/api/me/subjects/${id}/progress`, { signal, accountId: ctx.accountId }),
        api<{ episodes: EpisodeSummary[] }>(`/api/me/subjects/${id}/notebook`, {
          signal,
          accountId: ctx.accountId,
        }),
      ]);
      return { progress, summary };
    },
    scope,
  );
  const community = useRemote<{
    available: boolean;
    count: number | null;
    score: number | null;
    minimum: number;
  }>(
    `community:${id}`,
    (signal) => api(`/api/catalog/${id}/community-rating`, { signal }),
    // 站内评分只在邀请制且开启社区时提供；本机模式不请求，避免无意义的 403。
    { accountId: null, generation: 0, enabled: account.mode === 'invite' },
  );
  const s = detail.data;
  const progress = personal.data?.progress;
  const collectionStatus = progress?.collection?.status;
  const mainEpisodes = s?.episodes?.filter((e) => e.type === 0) || [],
    episodes = extras ? s?.episodes || [] : mainEpisodes;
  const watched = new Set(progress?.episodes.filter((e) => e.watched).map((e) => e.episode_id));
  const watchedCount = mainEpisodes.filter((e) => watched.has(e.id)).length;
  const next = mainEpisodes.find((e) => !watched.has(e.id));
  const summary = new Map((personal.data?.summary.episodes || []).map((e) => [e.episodeId, e]));
  const selected = mainEpisodes.find((e) => e.id === selectedId);
  const personalWrite = { accountId: account.accountId };

  // 快速记录对着哪一话：选中的那话；没选时接着上次的观感往后记，跳过的不回头问；
  // 记到最后一话之后，补没看的，都看了就停在最后一话
  const lastRated = mainEpisodes.reduce((at, e, i) => (summary.get(e.id)?.feeling ? i : at), -1);
  const rateEpisode =
    selected ||
    (lastRated >= 0 ? mainEpisodes[lastRated + 1] : undefined) ||
    next ||
    mainEpisodes.at(-1);

  // 看完一部只庆祝一次：标记或记录最后一话，或把状态改成「看完」，谁先到谁触发
  const final = s && personal.data ? finalEpisode(s, mainEpisodes) : null;
  const finalWatched = !!final && watched.has(final.id),
    finalNotes = (final && summary.get(final.id)?.noteCount) || 0;
  const lastFinal = useRef<FinalState | null>(null);
  const cancelCheer = useRef(() => {});
  function cheer() {
    if (celebrated(account.accountId, id)) return;
    setCelebrated(account.accountId, id, true);
    cancelCheer.current();
    cancelCheer.current = afterDialog(() => setCheering(true));
  }
  useEffect(() => () => cancelCheer.current(), []);
  useEffect(() => {
    if (!final || personal.loading) return;
    const before = lastFinal.current,
      now = { watched: finalWatched, notes: finalNotes };
    lastFinal.current = now;
    if (collectionStatus === 'done') return;
    // 取消最后一话的已看，下次看完再庆祝
    if ((before?.watched && !now.watched) || (!now.watched && !now.notes)) {
      setCelebrated(account.accountId, id, false);
      setCheering(false);
    } else if (justFinished(before, now)) cheer();
  }, [final?.id, finalWatched, finalNotes, collectionStatus, personal.loading]);

  const [collectionRequest, setCollectionRequest] = useState<string>();
  async function setStatus(status: string | null) {
    setCollectionRequest(undefined);
    setBusy(true);
    setMessage('');
    try {
      const saved = await api<{ bangumiSync?: { requestId?: string; message: string } }>(
        `/api/me/subjects/${id}/collection`,
        {
          method: 'PUT',
          body: { status },
          ...personalWrite,
        },
      );
      moveSeen(id, status);
      if (saved.bangumiSync?.requestId) setCollectionRequest(saved.bangumiSync.requestId);
      else if (saved.bangumiSync) setMessage(saved.bangumiSync.message);
      logoMood('nod');
      if (status && !collectionStatus) flyToShelf(document.querySelector('.detail-poster .poster'));
      if (status === 'done' && collectionStatus !== 'done') cheer();
      // 从「看完」改回来，下次看完再庆祝
      if (status !== 'done' && collectionStatus === 'done')
        setCelebrated(account.accountId, id, false);
      onChanged();
    } catch (e) {
      setMessage((e as Error).message);
      logoMood('bad');
    } finally {
      setBusy(false);
    }
  }
  async function toggle(ep: Episode, button: HTMLElement) {
    if (watchBusy) return;
    setWatchBusy(ep.id);
    setMessage('');
    try {
      const saved = await api<Progress>(`/api/me/subjects/${id}/episodes/${ep.id}`, {
        method: 'PUT',
        body: { watched: !watched.has(ep.id) },
        ...personalWrite,
      });
      if (saved.bangumiSync) setMessage(saved.bangumiSync.message);
      if (!watched.has(ep.id)) {
        stampOn(button);
        setTimeout(() => logoMood('nod'), 140);
      }
      onChanged();
    } catch (e) {
      setMessage((e as Error).message);
      logoMood('bad');
      shake(button);
    } finally {
      setWatchBusy(null);
    }
  }
  async function syncWatched() {
    if (watchBusy) return;
    setWatchBusy('bangumi-sync');
    setMessage('');
    try {
      const result = await api<NonNullable<Progress['bangumiSync']>>(
        `/api/me/bangumi/episodes/${id}`,
        { method: 'POST', body: {}, ...personalWrite },
      );
      setMessage(result.message);
      if (progress?.pausedExtras) personal.reload();
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setWatchBusy(null);
    }
  }
  async function refresh(section: keyof typeof refreshLabels = 'all') {
    if (!s) return;
    setBusy(true);
    setRefreshOpen(false);
    setMessage('');
    try {
      const result = await api<{ results: { section: keyof typeof refreshLabels; ok: boolean }[] }>(
        `/api/integrations/bangumi/subjects/${s.bangumi_id}/refresh`,
        { method: 'POST', body: { section }, ...personalWrite },
      );
      setMessage(
        result.results
          .map(
            (item) =>
              `${refreshLabels[item.section]}${item.ok ? '已更新' : '更新失败，保留已有资料'}`,
          )
          .join('；'),
      );
      detail.reload();
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (detail.loading) return <DetailSkeleton subjectId={id} />;
  if (detail.error) return <ErrorNotice message={detail.error} retry={detail.reload} />;
  if (!s) return null;
  if (s.restricted)
    return (
      <div className="restricted empty">
        <ShieldAlert size={40} />
        <h3>此条目包含成人内容</h3>
        <p>当前版本不展示 R18 资料与海报。</p>
        <a href="#/catalog">返回资料库</a>
      </div>
    );
  const studio =
    s.persons
      ?.filter((p) => ['动画制作', '制作'].includes(p.relation))
      .map((p) => p.name)
      .join(' / ') ||
    s.infobox
      ?.filter((i) => ['动画制作', '制作'].includes(i.key))
      .map((i) => (typeof i.value === 'string' ? i.value : i.value.map((v) => v.v).join(' / ')))
      .join(' / ') ||
    '';
  const season = s.air_date
    ? `${s.air_date.slice(0, 4)} · ${['冬', '春', '夏', '秋'][Math.floor((Number(s.air_date.slice(5, 7)) - 1) / 3)]}季`
    : '播出日期待定';
  const tags = subjectTags(s, studio).slice(0, 12);
  const dist = s.rating_distribution
    ? Array.from({ length: 10 }, (_, i) => Number(s.rating_distribution?.[String(i + 1)] || 0))
    : null;
  const distMax = dist ? Math.max(1, ...dist) : 1;
  const signedOut = !account.canPersonal;

  return (
    <div className="detail-page pass">
      <a className="back-link" href="#/catalog">
        <ArrowLeft size={16} aria-hidden="true" />
        返回资料库
      </a>
      <section className="detail-hero pass">
        <div className="detail-poster">
          <span className="tape" aria-hidden="true" />
          <Poster
            url={s.image_url}
            bangumiId={s.bangumi_id}
            subjectId={s.id}
            title={s.name_cn || s.name}
            priority
          />
        </div>
        <div className="detail-info">
          <div className="detail-headline">
            <div className="detail-chips">
              <span className="sticker sticker-square chip-yellow">{season}</span>
              <span className="sticker sticker-square chip-plain">{s.platform || '动画'}</span>
              {studio && <span className="sticker sticker-square chip-plain">{studio}</span>}
            </div>
            <h1 className="detail-title">{s.name_cn || s.name}</h1>
            {s.name_cn && <p className="detail-original">{s.name}</p>}
            <p className="detail-meta">
              {s.air_date || '日期待定'} 首播 ·{' '}
              {s.totalEpisodes ? `正篇 ${s.totalEpisodes} 话` : '总话数未公布'} · 已收录{' '}
              {mainEpisodes.length} 话
            </p>
          </div>
          {tags.length > 0 && (
            <div className="detail-tags">
              {tags.map((t, i) => (
                <a
                  key={t}
                  className="sticker sticker-tilt"
                  style={{
                    background: TAG_COLORS[i % TAG_COLORS.length],
                    rotate: `${((i * 7) % 5) - 2}deg`,
                  }}
                  href={`#/catalog?tag=${encodeURIComponent(t)}`}
                >
                  # {t}
                </a>
              ))}
            </div>
          )}
          <div className="detail-actions">
            <Button
              disabled={signedOut || !mainEpisodes.length}
              onClick={() => onRecord(s, next || mainEpisodes[mainEpisodes.length - 1])}
            >
              <PenLine size={17} />
              {next ? (
                <span>
                  记录第 <Roll value={next.sort} ready={!!personal.data} /> 话
                </span>
              ) : (
                '记录本集'
              )}
            </Button>
            <Button variant="outline" disabled={signedOut} onClick={() => onRecord(s)}>
              写总评
            </Button>
          </div>
          {signedOut && <p className="detail-hint">登录后可以收藏、打分和记录笔记。</p>}
        </div>
        <aside className="detail-side">
          <div className="card side-card">
            <div className="side-row">
              <span className="side-label">Bangumi 评分</span>
              <span className="side-sub">
                {s.rating_count === null ? '人数待补充' : `${s.rating_count.toLocaleString()} 人`}
              </span>
            </div>
            <div className="score-row">
              <span className="big-score">{s.score ? s.score.toFixed(1) : '—'}</span>
              {dist && (
                <span className="score-dist" role="img" aria-label="Bangumi 评分分布">
                  {dist.map((v, i) => (
                    <span
                      key={i}
                      className={i >= 7 ? 'high' : ''}
                      style={{ height: `${(v / distMax) * 100}%`, animationDelay: `${i * 0.05}s` }}
                    />
                  ))}
                </span>
              )}
            </div>
            {community.data && (
              <div className="side-row community-score">
                <span className="side-label">站内评分</span>
                <span>
                  {community.data.available
                    ? `${community.data.score?.toFixed(1)} · ${community.data.count} 人`
                    : `评分人数不足（至少 ${community.data.minimum} 人）`}
                </span>
              </div>
            )}
          </div>
          {!signedOut && (
            <div className="card side-card">
              <div className="side-row">
                <span className="side-label">
                  我的进度
                  {collectionStatus && (
                    <>
                      {' · 已看 '}
                      <Roll value={watchedCount} />
                      {` / ${s.totalEpisodes || mainEpisodes.length || '?'}`}
                    </>
                  )}
                </span>
                {progress?.collection ? (
                  <StatusMenu
                    value={progress.collection.status}
                    options={STATUS}
                    disabled={busy}
                    onChange={(value) => void setStatus(value)}
                  />
                ) : null}
              </div>
              {progress?.collection ? (
                <div className="progress-bar" aria-hidden="true">
                  <span
                    style={{
                      width: `${Math.min(100, (watchedCount / (s.totalEpisodes || mainEpisodes.length || 1)) * 100)}%`,
                    }}
                  />
                </div>
              ) : (
                <Button
                  variant="outline"
                  className="w-full"
                  disabled={busy || personal.loading || !!personal.error}
                  onClick={() => void setStatus('doing')}
                >
                  <Bookmark size={16} />
                  加入我的追番
                </Button>
              )}
              <SubjectRating subjectId={id} revision={revision} onChanged={onChanged} />
            </div>
          )}
          <SubjectLists id={id} title={s.name_cn || s.name} />
        </aside>
      </section>

      {collectionRequest && (
        <SyncNotice
          key={collectionRequest}
          path={`/api/me/subjects/${id}/collection?requestId=${encodeURIComponent(collectionRequest)}`}
        />
      )}
      {message && (
        <p className="inline-notice" role="alert">
          {message}
        </p>
      )}
      {personal.error && <ErrorNotice message={personal.error} retry={personal.reload} />}

      <div className="detail-tabs-row pass">
        <nav className="segmented detail-tabs" aria-label="作品内容">
          {TABS.map(([key, label]) => (
            <button
              type="button"
              key={key}
              aria-current={tab === key ? 'page' : undefined}
              onClick={() => setTab(key)}
            >
              {label}
            </button>
          ))}
        </nav>
        <SeriesGuide id={id} title={s.name_cn || s.name} original={s.name} />
      </div>

      {tab === 'summary' && (
        <div className="detail-tab enter pass" key="summary">
          {!signedOut && mainEpisodes.length > 0 && (
            <section className="card detail-section">
              <div className="section-top">
                <h2 className="section-heading">观感曲线</h2>
                {shareCardsEnabled && [...summary.values()].some((e) => e.feeling) && (
                  <Button variant="ghost" onClick={() => setSharing(true)}>
                    <Share2 size={15} />
                    分享曲线
                  </Button>
                )}
              </div>
              {sharing && (
                <ShareCardFeature
                  target={{ kind: 'curve', subjectId: id }}
                  onClose={() => setSharing(false)}
                />
              )}
              <FeelingCurve
                episodes={mainEpisodes}
                summary={summary}
                watched={watched}
                nextId={next?.id}
                selectedId={selectedId}
                preview={
                  preview && rateEpisode ? { episodeId: rateEpisode.id, feeling: preview } : null
                }
                onSelect={(ep) => setSelectedId((cur) => (cur === ep.id ? undefined : ep.id))}
              />
              {rateEpisode && personal.data && (
                <CurveRecord
                  subjectId={id}
                  episode={rateEpisode}
                  seen={watched.has(rateEpisode.id)}
                  rated={!!summary.get(rateEpisode.id)?.feeling}
                  onPreview={setPreview}
                  onSaved={onChanged}
                  onMore={(f) => onRecord(s, rateEpisode, undefined, f ?? undefined)}
                />
              )}
              {selected && (
                <div className="episode-peek drop-in">
                  <div className="episode-peek-head">
                    <strong>
                      第 {selected.sort} 话 · {selected.name_cn || selected.name || '未命名'}
                    </strong>
                    <Feel value={summary.get(selected.id)?.feeling} />
                    <span className="side-sub">
                      {watched.has(selected.id) ? '已看' : '未看'} ·{' '}
                      {summary.get(selected.id)?.noteCount || 0} 条笔记
                    </span>
                  </div>
                  <div className="episode-peek-actions">
                    <Button variant="outline" onClick={() => onRecord(s, selected)}>
                      <PenLine size={15} />
                      {summary.get(selected.id)?.noteCount ? '再记一条' : '记录这一话'}
                    </Button>
                    <Button variant="ghost" onClick={() => setTab('notes')}>
                      查看我的笔记
                    </Button>
                  </div>
                </div>
              )}
            </section>
          )}
          <div className="detail-columns pass">
            <section className="card detail-section story">
              <h2 className="section-heading">关于这个故事</h2>
              {s.summary ? (
                <div className="summary-copy">{s.summary}</div>
              ) : (
                <Empty title="暂时没有简介" />
              )}
              {!!s.infobox?.length && (
                <details className="infobox">
                  <summary>制作与作品资料</summary>
                  <dl>
                    {s.infobox.map((entry, i) => (
                      <div key={i}>
                        <dt>{entry.key}</dt>
                        <dd>
                          {typeof entry.value === 'string'
                            ? entry.value
                            : entry.value.map((v) => v.v).join(' / ')}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </details>
              )}
            </section>
            {!signedOut && (
              <section className="card detail-section overall-card">
                <div className="section-top">
                  <h2 className="section-heading">我的整体评价</h2>
                  <Button variant="ghost" onClick={() => onRecord(s)}>
                    <PenLine size={15} />
                    写总评
                  </Button>
                </div>
                <NoteList
                  compact
                  searchable={false}
                  subjectId={id}
                  scope="overall"
                  revision={revision}
                  onChanged={onChanged}
                  onEdit={onEdit}
                />
              </section>
            )}
          </div>
        </div>
      )}

      {tab === 'episodes' && (
        <section className="card detail-section enter" key="episodes">
          <div className="section-top">
            <h2 className="section-heading">章节</h2>
            {(!!watchedCount || progress?.pausedExtras) &&
              bangumi.data?.connection?.syncWatched && (
                <Button variant="outline" disabled={!!watchBusy} onClick={() => void syncWatched()}>
                  {watchBusy === 'bangumi-sync' ? '同步中…' : '同步已看进度到 Bangumi'}
                </Button>
              )}
            <label className="check-label">
              <input
                ref={extrasBox}
                type="checkbox"
                checked={extras}
                onChange={(e) => {
                  setExtras(e.target.checked);
                  setVisible(50);
                }}
              />
              包含特别篇 / OP / ED
            </label>
          </div>
          <div className="episode-list">
            {episodes.slice(0, visible).map((ep) => {
              const info = summary.get(ep.id);
              const seen = watched.has(ep.id);
              return (
                <div className={`episode-row${ep.id === next?.id ? ' is-next' : ''}`} key={ep.id}>
                  <button
                    className={`watch-toggle${seen ? ' checked' : ''}`}
                    aria-label={`第 ${ep.sort} 话${seen ? '已看，点击标为未看' : '标为已看'}`}
                    aria-pressed={seen}
                    disabled={signedOut || !!watchBusy || personal.loading || !!personal.error}
                    onClick={(e) => void toggle(ep, e.currentTarget)}
                  >
                    {seen && <Check size={16} strokeWidth={3} />}
                  </button>
                  <span className="episode-number">第 {ep.sort} 话</span>
                  <span className="episode-title">
                    {ep.type !== 0 && (
                      <small>
                        {(['正篇', '特别篇', 'OP', 'ED', '预告', 'MAD', '其他'][ep.type] ||
                          '其他') + ' · '}
                      </small>
                    )}
                    {ep.name_cn || ep.name || `第 ${ep.sort} 话`}
                  </span>
                  <time className="episode-date">{ep.air_date || '播出日待定'}</time>
                  <span className="episode-badges">
                    <Feel value={info?.feeling} />
                    {!!info?.noteCount && (
                      <span className="note-count">
                        <PenLine size={13} />
                        {info.noteCount}
                      </span>
                    )}
                    {info?.spoiler && <span className="spoiler-mark">剧透</span>}
                  </span>
                  <button
                    className="row-action"
                    disabled={signedOut}
                    aria-label={`记录第 ${ep.sort} 话`}
                    onClick={() => onRecord(s, ep)}
                  >
                    {info?.noteCount ? '再记' : '记录'}
                  </button>
                </div>
              );
            })}
          </div>
          {!episodes.length &&
            (s.episodes?.length ? (
              <Empty title={`没有正篇，有 ${s.episodes.length} 个特别篇 / OP / ED`}>
                <Button
                  variant="outline"
                  onClick={() => {
                    setExtras(true);
                    setVisible(50);
                    // 这个按钮马上会消失，焦点交给刚被勾上的选项。
                    extrasBox.current?.focus();
                  }}
                >
                  显示特别篇
                </Button>
              </Empty>
            ) : (
              <Empty title="还没有章节资料">
                <Button variant="ghost" disabled={busy} onClick={() => void refresh()}>
                  重试获取章节
                </Button>
              </Empty>
            ))}
          {episodes.length > visible && (
            <Button variant="outline" onClick={() => setVisible((n) => n + 50)}>
              显示更多章节
            </Button>
          )}
        </section>
      )}

      {tab === 'cast' && (
        <section className="enter" key="cast">
          <div className="cast-grid">
            {s.characters?.slice(0, castLimit).map((c) => (
              <article className="cast-card card card-shadow" key={c.id}>
                {c.payload.images?.medium ? (
                  <img
                    className="cast-avatar"
                    src={c.payload.images.medium}
                    alt=""
                    loading="lazy"
                    referrerPolicy="no-referrer"
                  />
                ) : (
                  <span className="cast-avatar" aria-hidden="true">
                    {c.name[0]}
                  </span>
                )}
                <div>
                  <h3>{c.name}</h3>
                  <p>
                    {c.relation} · CV {c.actors.map((a) => a.name).join(' / ') || '暂未收录'}
                  </p>
                </div>
              </article>
            ))}
          </div>
          {!s.characters?.length && <Empty title="暂未收录角色资料" />}
          {(s.characters?.length || 0) > castLimit && (
            <div className="pagination">
              <Button variant="outline" onClick={() => setCastLimit((n) => n + 24)}>
                更多角色与声优
              </Button>
            </div>
          )}
        </section>
      )}

      {tab === 'notes' && (
        <section className="enter" key="notes">
          {signedOut ? (
            <Empty title="登录后查看自己的笔记" />
          ) : (
            <NoteList
              compact
              subjectId={id}
              scope="episode"
              revision={revision}
              onChanged={onChanged}
              onEdit={onEdit}
            />
          )}
        </section>
      )}

      {cheering && (
        <FinishCard
          title={s.name_cn || s.name}
          ask={collectionStatus !== 'done'}
          busy={busy}
          onDone={() => void setStatus('done')}
          onClose={() => setCheering(false)}
        />
      )}

      <Discussion subjectId={id} episodes={s.episodes || []} revision={revision} />

      <footer className="source-footer">
        <a href={`https://bgm.tv/subject/${s.bangumi_id}`} target="_blank" rel="noreferrer">
          <ExternalLink size={13} />
          资料来源：Bangumi
        </a>
        <span>详情获取 {formatDate(s.source?.fetchedAt)}</span>
        <span className="refresh-menu">
          <button
            type="button"
            className="filter-chip"
            aria-expanded={refreshOpen}
            disabled={busy}
            onClick={() => setRefreshOpen((o) => !o)}
          >
            <RefreshCw size={14} aria-hidden="true" />
            {busy ? '正在更新…' : '刷新资料'}
            <ChevronDown size={14} aria-hidden="true" />
          </button>
          {refreshOpen && (
            <span className="refresh-popover drop-in" role="menu">
              {Object.entries(refreshLabels).map(([value, label]) => (
                <button
                  type="button"
                  role="menuitem"
                  key={value}
                  onClick={() => void refresh(value as keyof typeof refreshLabels)}
                >
                  {label}
                </button>
              ))}
            </span>
          )}
        </span>
      </footer>
    </div>
  );
}

function Discussion({
  subjectId,
  episodes,
  revision,
}: {
  subjectId: string;
  episodes: Episode[];
  revision: number;
}) {
  const account = useAccount();
  const [report, setReport] = useState<ReportTarget>();
  const [page, setPage] = useState(1),
    [filter, setFilter] = useState<'all' | 'overall' | 'episode' | 'following'>('all'),
    [revealed, setRevealed] = useState<Record<string, Impression>>({}),
    [likes, setLikes] = useState<Record<string, { liked: boolean; count: number }>>({}),
    [openReplies, setOpenReplies] = useState<Record<string, boolean>>({}),
    [error, setError] = useState('');
  const closeReplies = (id: string, message: string) => {
    // 感想已撤回、无权访问或社区关闭：收起回复、清掉旧内容，并刷新感想列表。
    setOpenReplies((o) => ({ ...o, [id]: false }));
    setError(message);
    remote.reload();
  };
  const params = new URLSearchParams({ page: String(page) });
  if (filter === 'overall' || filter === 'episode') params.set('scope', filter);
  if (filter === 'following') params.set('following', 'true');
  // 登录用户带账号头请求，以拿到自己的点赞状态；本机模式不带。
  const remote = useRemote<
    Page<
      Impression & {
        likeCount?: number;
        liked?: boolean;
        replyCount?: number;
        authorId?: string;
      }
    >
  >(`${subjectId}:${revision}:${params}:${account.accountId}`, (signal) =>
    api<Page<Impression>>(`/api/catalog/${subjectId}/impressions?${params}`, {
      signal,
      accountId: account.accountId,
    }).catch((e) => {
      // 邀请制且社区关闭时整个感想区不展示（含回复入口），不显示错误框。
      if (isApiCode(e, 'FEATURE_DISABLED'))
        return { items: [], total: 0, page: 1, limit: 20, disabled: true };
      throw e;
    }),
  );
  const community = remote.data?.items.some((i) => i.likeCount !== undefined) ?? false;
  async function reveal(id: string) {
    try {
      const response = await api<Page<Impression>>(
        `/api/catalog/${subjectId}/impressions?noteId=${id}&includeSpoilers=true`,
        { accountId: account.accountId },
      );
      if (response.items[0]) setRevealed((r) => ({ ...r, [id]: response.items[0] }));
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function toggleLike(id: string, liked: boolean, count: number) {
    setLikes((l) => ({ ...l, [id]: { liked: !liked, count: count + (liked ? -1 : 1) } }));
    try {
      await api(`/api/me/impressions/${id}/like`, {
        method: liked ? 'DELETE' : 'PUT',
        body: {},
        accountId: account.accountId,
      });
    } catch (e) {
      setLikes((l) => ({ ...l, [id]: { liked, count } }));
      setError((e as Error).message);
    }
  }
  const filters: [typeof filter, string][] = [
    ['all', '全部'],
    ['overall', '只看总评'],
    ['episode', '只看单集'],
    ...(account.mode === 'invite' && account.user
      ? ([['following', '我关注的人']] as [typeof filter, string][])
      : []),
  ];
  if ((remote.data as { disabled?: boolean } | null)?.disabled) return null;
  return (
    <section className="discussion">
      {report && <FeedbackDialog target={report} onClose={() => setReport(undefined)} />}
      <div className="section-top">
        <h2 className="section-heading">作品感想区</h2>
        <span className="choice-row compact">
          {filters.map(([value, label]) => (
            <button
              type="button"
              key={value}
              aria-pressed={filter === value}
              onClick={() => {
                setFilter(value);
                setPage(1);
              }}
            >
              {label}
            </button>
          ))}
        </span>
      </div>
      {error && <ErrorNotice message={error} />}
      {remote.error ? (
        <ErrorNotice message={remote.error} retry={remote.reload} />
      ) : remote.data?.items.length ? (
        <div className="impression-grid">
          {remote.data.items.map((original) => {
            const row =
              revealed[original.noteId]?.version === original.version
                ? { ...original, ...revealed[original.noteId] }
                : original;
            const like = likes[row.noteId] ?? { liked: !!row.liked, count: row.likeCount || 0 };
            return (
              <article className="impression card" key={row.noteId}>
                <header className="impression-head">
                  <span className="avatar small" aria-hidden="true">
                    <Avatar id={row.authorId} name={row.author} />
                  </span>
                  <span className="impression-meta">
                    {community && row.authorId ? (
                      <a className="impression-author" href={profileUrl(row.authorId)}>
                        {row.author}
                      </a>
                    ) : (
                      <strong>{row.author}</strong>
                    )}
                    <span>
                      {row.scope === 'overall'
                        ? '整体感想'
                        : `第 ${episodes.find((e) => e.id === row.episodeId)?.sort ?? '?'} 话`}{' '}
                      · {formatDate(row.createdAt)}
                    </span>
                  </span>
                  <Feel value={row.feeling} />
                </header>
                {row.hidden ? (
                  <button
                    type="button"
                    className="spoiler-cover"
                    onClick={() => void reveal(row.noteId)}
                  >
                    含剧透，点一下展开
                  </button>
                ) : (
                  <>
                    {row.score !== null && row.score !== undefined && (
                      <p className="impression-score">整体评分 {row.score} / 10</p>
                    )}
                    {row.title && <h3>{row.title}</h3>}
                    <NoteBody body={row.body || ''} />
                    {row.scenes?.map((sc, i) => (
                      <p className="scene-line" key={i}>
                        <span className="timestamp">{sc.time || '--:--'}</span>
                        {sc.text}
                      </p>
                    ))}
                    {row.spoiler && (
                      <Button
                        variant="ghost"
                        onClick={() =>
                          setRevealed((r) => {
                            const next = { ...r };
                            delete next[row.noteId];
                            return next;
                          })
                        }
                      >
                        重新隐藏
                      </Button>
                    )}
                  </>
                )}
                {community && (
                  <footer className="impression-actions">
                    <button
                      type="button"
                      className={like.liked ? 'is-liked' : ''}
                      aria-pressed={like.liked}
                      disabled={!account.user}
                      onClick={() => void toggleLike(row.noteId, like.liked, like.count)}
                    >
                      <Heart
                        size={16}
                        fill={like.liked ? 'currentColor' : 'none'}
                        aria-hidden="true"
                      />
                      {like.count}
                    </button>
                    <button
                      type="button"
                      className={openReplies[row.noteId] ? 'is-open' : ''}
                      aria-expanded={!!openReplies[row.noteId]}
                      aria-controls={`replies-${row.noteId}`}
                      aria-label={`${openReplies[row.noteId] ? '收起' : '查看'}回复，共 ${row.replyCount || 0} 条`}
                      onClick={() =>
                        setOpenReplies((o) => ({ ...o, [row.noteId]: !o[row.noteId] }))
                      }
                    >
                      <MessageCircle size={16} aria-hidden="true" />
                      {row.replyCount || 0}
                    </button>
                    {account.user &&
                      row.visibility === 'public' &&
                      row.authorId !== account.user.id && (
                        <button
                          type="button"
                          aria-label="举报感想"
                          onClick={() => setReport({ noteId: row.noteId, version: row.version })}
                        >
                          举报
                        </button>
                      )}
                  </footer>
                )}
                {community && openReplies[row.noteId] && (
                  <ImpressionReplies
                    key={`${row.noteId}:${row.version}:${row.hidden ? 'covered' : 'open'}`}
                    noteId={row.noteId}
                    noteAuthorId={row.authorId}
                    onReport={
                      row.visibility === 'public'
                        ? (replyId) =>
                            setReport({ noteId: row.noteId, version: row.version, replyId })
                        : undefined
                    }
                    includeSpoilers={!!row.spoiler && !row.hidden}
                    onChanged={remote.reload}
                    onUnavailable={(message) => closeReplies(row.noteId, message)}
                  />
                )}
              </article>
            );
          })}
        </div>
      ) : (
        <p className="muted-line">还没有公开感想。私密记录和草稿不会出现在这里。</p>
      )}
      {(remote.data?.total || 0) > 20 && (
        <div className="pagination">
          <Button variant="outline" disabled={page === 1} onClick={() => setPage((n) => n - 1)}>
            上一页
          </Button>
          <Button
            variant="outline"
            disabled={page * 20 >= (remote.data?.total || 0)}
            onClick={() => setPage((n) => n + 1)}
          >
            下一页
          </Button>
        </div>
      )}
    </section>
  );
}
