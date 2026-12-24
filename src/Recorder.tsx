import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  X,
  Plus,
  Clock,
  Check,
  Pencil,
  Eye,
  EyeOff,
  Bold,
  Italic,
  Strikethrough,
  Underline,
  Download,
  Lock,
} from 'lucide-react';
import { Button } from './components/ui/button';
import { SyncNotice } from './components/SyncNotice';
import {
  Dialog,
  DialogPortal,
  DialogOverlay,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogClose,
} from './components/ui/dialog';
import { feelings, type Episode, type Feeling, type Note, type Content } from './types';
import { useDraft } from './lib/useDraft';
import { api, download, useRemote } from './lib/api';
import { useAccount, usePersonalScope } from './components/Account';
import { useBangumiConnection } from './components/BangumiConnection';
import { FeelFace } from './components/common';
import { mid, play } from './motion/core';
import { feelMood, logoMood, shake } from './motion/moods';
import { NoteList } from './NotesPage';
import { NoteBody } from './Markdown';
import { SubjectRating } from './components/SubjectRating';
import { normalizeTimestamp } from './lib/time';
import { useCompanionImages, CompanionPrepare } from './Companion';
type Audience = 'private' | 'followers' | 'public';
const AUDIENCE: { value: Audience; label: string; hint: string }[] = [
  { value: 'private', label: '仅自己可见', hint: '' },
  { value: 'followers', label: '关注我的人', hint: '只有已经关注你的账号能在感想区看到。' },
  {
    value: 'public',
    label: '公开到作品感想区',
    hint: '公开内容可被阅读；自动保存不会发布，需点击确认。',
  },
];
export function Visibility({
  value,
  spoiler,
  allowFollowers,
  onChange,
}: {
  value: Audience;
  spoiler: boolean | null;
  allowFollowers: boolean;
  onChange: (v: Audience, s: boolean | null) => void;
}) {
  const options = AUDIENCE.filter((o) => allowFollowers || o.value !== 'followers');
  const shared = value !== 'private';
  return (
    <section className={`visibility${shared ? ' is-shared' : ''}`}>
      <div className="visibility-head">
        <span className="visibility-text">
          <strong>{AUDIENCE.find((o) => o.value === value)?.label}</strong>
          {AUDIENCE.find((o) => o.value === value)?.hint && (
            <span>{AUDIENCE.find((o) => o.value === value)?.hint}</span>
          )}
        </span>
        {options.length === 2 ? (
          <button
            type="button"
            role="switch"
            className="switch"
            aria-checked={shared}
            aria-label="公开到作品感想区"
            onClick={() => onChange(shared ? 'private' : 'public', null)}
          >
            <span className="switch-thumb" />
          </button>
        ) : (
          <span className="choice-row compact" role="radiogroup" aria-label="可见范围">
            {options.map((o) => (
              <button
                type="button"
                role="radio"
                key={o.value}
                aria-checked={value === o.value}
                aria-pressed={value === o.value}
                onClick={() => onChange(o.value, null)}
              >
                {o.value === 'private' ? '仅自己' : o.value === 'followers' ? '关注者' : '公开'}
              </button>
            ))}
          </span>
        )}
      </div>
      {shared && (
        <fieldset className="spoiler-choice drop-in">
          <legend>本次发布必须声明剧透情况</legend>
          <span className="choice-row compact">
            {[true, false].map((v) => (
              <button
                type="button"
                key={String(v)}
                aria-pressed={spoiler === v}
                onClick={() => onChange(value, v)}
              >
                {v ? '含剧透' : '不含剧透'}
              </button>
            ))}
          </span>
        </fieldset>
      )}
    </section>
  );
}
export default function Recorder({
  subjectId,
  subjectTitle,
  episode,
  note,
  feeling,
  watched,
  onWatched,
  onClose,
  onSaved,
  onEditHistory,
}: {
  subjectId: string;
  subjectTitle: string;
  episode?: Episode;
  note?: Note;
  /** 打开前已经选好的观感，草稿里还没有观感时填进去 */
  feeling?: Feeling;
  watched?: boolean;
  onWatched?: () => Promise<string | undefined>;
  onClose: () => void;
  onSaved: () => void;
  onEditHistory: (n: Note) => void;
}) {
  const [tick, setTick] = useState(0);
  const captures = useCompanionImages(note);
  const scope = episode ? 'episode' : 'overall';
  const account = useAccount();
  const bangumi = useBangumiConnection();
  const [reviewRequest, setReviewRequest] = useState<string>();
  const [syncReview, setSyncReview] = useState(false);
  const personalScope = usePersonalScope();
  const draft = useDraft(
    { subjectId, episodeId: episode?.id, scope, note },
    () => {
      setTick((n) => n + 1);
      onSaved();
    },
    { mode: account.mode, userId: account.user?.id ?? null, generation: account.generation },
  );
  // 社区功能是否开启：邀请模式下个人偏好接口可访问即为开启（关闭时返回 403）。
  const prefs = useRemote<{ defaultVisibility: Audience }>(
    'recorder-preferences',
    (signal, ctx) => api('/api/me/preferences', { signal, accountId: ctx.accountId }),
    { ...personalScope, enabled: account.mode === 'invite' && account.canPersonal },
  );
  const allowFollowers = !!prefs.data;
  const audience: Audience =
    draft.content.visibility ?? (draft.content.isPublic ? 'public' : 'private');
  const [spoiler, setSpoiler] = useState<boolean | null>(null),
    [ratingSnapshot, setRatingSnapshot] = useState<number | undefined>(),
    [preview, setPreview] = useState(false),
    [stamp, setStamp] = useState('00:00'),
    [busy, setBusy] = useState(false),
    [ratingBusy, setRatingBusy] = useState(false),
    [hint, setHint] = useState('');
  const area = useRef<HTMLTextAreaElement>(null),
    submitting = useRef(false),
    saveButton = useRef<HTMLSpanElement>(null),
    seat = useRef<HTMLSpanElement>(null),
    jumpFrom = useRef<Element | null>(null);
  // 保存按钮的反馈：成功显示一会儿就复原，失败一直留到再次保存或改了内容
  const [outcome, setOutcome] = useState<'' | 'ok' | 'bad'>('');
  useEffect(() => {
    if (outcome !== 'ok') return;
    const timer = setTimeout(() => setOutcome(''), 1600);
    return () => clearTimeout(timer);
  }, [outcome]);
  const patch = (value: Partial<Content>) => {
    draft.setContent((c) => ({ ...c, ...value }));
    setSpoiler(null);
    setHint('');
    setOutcome('');
  };
  const prefilled = useRef(false);
  useEffect(() => {
    if (!draft.ready || prefilled.current) return;
    prefilled.current = true;
    if (feeling && !draft.content.feeling) patch({ feeling });
  }, [draft.ready]);
  // 选中的团子从按钮跳进页头的座位
  useLayoutEffect(() => {
    const from = jumpFrom.current,
      face = seat.current?.firstElementChild;
    jumpFrom.current = null;
    if (!from || !face) return;
    const p = mid(from),
      q = mid(seat.current!),
      x = p.x - q.x,
      y = p.y - q.y;
    void play(
      face,
      [
        { transform: `translate(${x}px,${y}px)` },
        {
          transform: `translate(${x * 0.4}px,${Math.min(y, 0) * 0.4 - 26}px) scale(1.15) rotate(12deg)`,
          offset: 0.55,
        },
        { transform: 'scale(1.16,.78)', offset: 0.85 },
        { transform: 'none' },
      ],
      300,
      { easing: 'ease-out' },
    );
  }, [draft.content.feeling]);
  const submit = async () => {
    if (ratingBusy) {
      setHint('评分正在保存，请稍等。');
      return;
    }
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setHint('');
    setOutcome('');
    try {
      setReviewRequest(undefined);
      const sendReview = scope === 'overall' && syncReview && !!bangumi.data?.connection;
      const saved = await draft.publish(spoiler, undefined, ratingSnapshot, sendReview);
      if (saved.companion && saved.published)
        window.postMessage(
          {
            channel: 'dango-request',
            type: 'noteSaved',
            noteId: saved.id,
            account: account.accountId || 'local',
          },
          location.origin,
        );
      if (sendReview) {
        setReviewRequest(saved.reviewSync?.requestId);
        if (!saved.reviewSync?.requestId) setHint('总评同步失败');
      } else setHint(saved.bangumiSync?.message || '已保存到数据库。可以关闭，也可以继续编辑。');
      setOutcome('ok');
      logoMood('ok');
    } catch {
      setOutcome('bad');
      logoMood('bad');
      shake(saveButton.current);
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };
  const submitRef = useRef(submit);
  submitRef.current = submit;
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        void submitRef.current();
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  const close = () => {
    void draft
      .close()
      .catch(() => {})
      .finally(onSaved);
    onClose();
  };
  const insert = (before: string, after = '') => {
    const element = area.current,
      start = element?.selectionStart ?? draft.content.body.length,
      end = element?.selectionEnd ?? start;
    patch({
      body:
        draft.content.body.slice(0, start) +
        before +
        draft.content.body.slice(start, end) +
        after +
        draft.content.body.slice(end),
    });
    requestAnimationFrame(() => {
      element?.focus();
      element?.setSelectionRange(start + before.length, end + before.length);
    });
  };
  return (
    <Dialog open onOpenChange={(v) => !v && close()}>
      <DialogPortal>
        <DialogOverlay className="dialog-overlay" />
        <DialogContent className="recorder">
          <header className="drawer-header">
            <div>
              <DialogTitle className="drawer-title">
                {episode ? '留下这一集的余韵' : '故事落幕之后'}
              </DialogTitle>
              <DialogDescription className="drawer-sub">
                {subjectTitle} · {note ? '编辑记录' : '新记录'}
              </DialogDescription>
            </div>
            {episode && (
              <span
                className={`feel-seat${draft.content.feeling ? ' is-taken' : ''}`}
                ref={seat}
                aria-hidden="true"
              >
                {draft.content.feeling && (
                  <FeelFace
                    key={draft.content.feeling}
                    value={draft.content.feeling}
                    size={42}
                    seat
                  />
                )}
              </span>
            )}
            <DialogClose asChild>
              <button type="button" className="icon-button" aria-label="关闭记录页">
                <X size={20} />
              </button>
            </DialogClose>
          </header>
          <div className="drawer-scroll">
            <section className="episode-heading">
              <span className="issue">{episode ? `EP.${episode.sort}` : '总评'}</span>
              <div className="episode-heading-text">
                <h2>
                  {episode
                    ? episode.name_cn || episode.name || `第 ${episode.sort} 话`
                    : subjectTitle}
                </h2>
                <p>{episode?.air_date || '每一次感受，都可以不同。'}</p>
              </div>
              {episode && onWatched && (
                <Button
                  variant="outline"
                  className={`watched-button${watched ? ' is-watched' : ''}`}
                  aria-pressed={!!watched}
                  onClick={() =>
                    void onWatched()
                      .then((message) => setHint(message || ''))
                      .catch((e) => setHint(e.message))
                  }
                >
                  {watched ? <Check size={16} /> : <Clock size={16} />}
                  {watched ? '已看' : '未看'}
                </Button>
              )}
              {episode && (
                <CompanionPrepare
                  subjectId={subjectId}
                  episodeId={episode.id}
                  title={subjectTitle}
                  episodeLabel={'第 ' + episode.sort + ' 话'}
                />
              )}
            </section>
            {!draft.ready && (
              <div className="empty compact">
                {draft.error || '正在读取草稿……'}
                <Button variant="outline" onClick={() => void draft.retry().catch(() => {})}>
                  重试
                </Button>
                {draft.error && (
                  <Button
                    variant="ghost"
                    onClick={() => download('未提交草稿.json', draft.content)}
                  >
                    导出恢复内容
                  </Button>
                )}
              </div>
            )}
            <fieldset disabled={!draft.ready || busy} className="editor-fields">
              <section className="editor-section">
                <label className="note-title-label">
                  {episode ? '笔记标题' : '总评标题'}
                  <input
                    className="note-title-input"
                    aria-label={episode ? '笔记标题' : '总评标题'}
                    value={draft.content.title || ''}
                    maxLength={200}
                    placeholder={
                      episode ? '给这一集的感受起个标题（可选）' : '这部作品留给我的……（可选）'
                    }
                    onChange={(event) => patch({ title: event.target.value })}
                  />
                </label>
              </section>
              {episode ? (
                <section className="editor-section">
                  <h3>这一集，感觉如何？</h3>
                  <div className="feeling-picker" role="group" aria-label="单集观感">
                    {feelings.map((f, i) => (
                      <button
                        key={f.value}
                        aria-pressed={draft.content.feeling === f.value}
                        className={`feel-option${draft.content.feeling === f.value ? ` selected feel-${i}` : ''}`}
                        onClick={(e) => {
                          const next = draft.content.feeling === f.value ? null : f.value;
                          if (next) {
                            jumpFrom.current = e.currentTarget.querySelector('.feel-face');
                            feelMood(e.currentTarget, i);
                          }
                          patch({ feeling: next });
                        }}
                      >
                        <FeelFace value={f.value} size={30} />
                        {f.label}
                      </button>
                    ))}
                  </div>
                </section>
              ) : (
                <section className="editor-section">
                  <SubjectRating
                    onBusyChange={setRatingBusy}
                    subjectId={subjectId}
                    revision={tick}
                    onChanged={onSaved}
                    onRated={(score) => {
                      setRatingSnapshot(score);
                      setSpoiler(null);
                    }}
                  />
                  <p className="editor-sub">分数点击即保存，关闭编辑器不会撤销。</p>
                </section>
              )}
              <section className="editor-section">
                <div className="editor-row">
                  <h3>{episode ? '随手记' : '整体感想'}</h3>
                  <Button variant="outline" className="small" onClick={() => setPreview(!preview)}>
                    {preview ? <Pencil size={15} /> : <Eye size={15} />}
                    {preview ? '编辑' : '预览'}
                  </Button>
                </div>
                <div className="markdown-editor">
                  <div className="toolbar" aria-label="格式工具">
                    {[
                      { label: '加粗', icon: Bold, a: '**', b: '**' },
                      { label: '斜体', icon: Italic, a: '*', b: '*' },
                      { label: '下划线', icon: Underline, a: '<u>', b: '</u>' },
                      { label: '删除线', icon: Strikethrough, a: '~~', b: '~~' },
                      { label: '剧透遮罩', icon: EyeOff, a: '||', b: '||' },
                    ].map((t) => (
                      <button
                        key={t.label}
                        aria-label={t.label}
                        onClick={() => {
                          setPreview(false);
                          insert(t.a, t.b);
                        }}
                      >
                        <t.icon size={16} />
                      </button>
                    ))}
                    {episode && (
                      <>
                        <label className="timestamp">
                          <Clock size={14} />
                          <input
                            aria-label="插入时间戳"
                            value={stamp}
                            onChange={(e) => setStamp(e.target.value)}
                          />
                        </label>
                        <button
                          onClick={() => {
                            const time = normalizeTimestamp(stamp);
                            if (time) {
                              insert(`[${time}] `);
                              setStamp(time);
                            } else setHint('可以输入 1235、12：35 或 1:02:03。');
                          }}
                          aria-label="插入时间戳"
                        >
                          <Plus size={16} />
                        </button>
                      </>
                    )}
                  </div>
                  {preview ? (
                    <div className="preview">
                      <NoteBody body={draft.content.body || '还没有正文。'} />
                    </div>
                  ) : (
                    <textarea
                      ref={area}
                      value={draft.content.body}
                      onChange={(e) => patch({ body: e.target.value })}
                      placeholder={
                        episode
                          ? '这集的演出……\n比如 12:35 的长镜头，比台词更能传达离别。'
                          : '这部作品最终留给我的，是……'
                      }
                      aria-label="感想正文"
                      maxLength={100000}
                    />
                  )}
                  <p className="editor-hint">
                    Markdown · **加粗** · ~~删除~~ · ||剧透|| · &lt;u&gt;下划线&lt;/u&gt;
                  </p>
                </div>
              </section>
              {episode && (
                <section className="editor-section">
                  <div className="editor-row">
                    <h3>
                      名场面<span className="optional">一句话即可，时间可不填</span>
                    </h3>
                    <Button
                      variant="outline"
                      className="small"
                      disabled={draft.content.scenes.length >= 50}
                      onClick={() =>
                        patch({ scenes: [...draft.content.scenes, { time: '', text: '' }] })
                      }
                    >
                      <Plus size={16} />
                      添加
                    </Button>
                  </div>
                  {captures.loading && <p role="status">正在读取私密截图…</p>}
                  {captures.error && (
                    <p role="alert">
                      {captures.error}{' '}
                      <button type="button" onClick={captures.reload}>
                        重试读取截图
                      </button>
                    </p>
                  )}
                  {draft.content.scenes.map((s, i) => (
                    <div key={s.sceneId || i}>
                      <div className="scene-editor">
                        <input
                          aria-label={`名场面 ${i + 1} 时间`}
                          value={s.time}
                          placeholder="时间可选"
                          maxLength={32}
                          onBlur={() => {
                            const normalized = normalizeTimestamp(s.time);
                            if (normalized !== null && normalized !== s.time)
                              patch({
                                scenes: draft.content.scenes.map((value, index) =>
                                  index === i ? { ...value, time: normalized } : value,
                                ),
                              });
                          }}
                          onChange={(e) =>
                            patch({
                              scenes: draft.content.scenes.map((v, j) =>
                                j === i ? { ...v, time: e.target.value } : v,
                              ),
                            })
                          }
                        />
                        <input
                          aria-label={`名场面 ${i + 1} 描述`}
                          maxLength={1000}
                          placeholder="想记住的那个瞬间……"
                          value={s.text}
                          onChange={(e) =>
                            patch({
                              scenes: draft.content.scenes.map((v, j) =>
                                j === i ? { ...v, text: e.target.value } : v,
                              ),
                            })
                          }
                        />
                        <Button
                          variant="ghost"
                          aria-label="删除名场面"
                          onClick={() =>
                            patch({ scenes: draft.content.scenes.filter((_, j) => j !== i) })
                          }
                        >
                          <X size={16} />
                        </Button>
                      </div>
                      {captures.data
                        ?.filter((p) =>
                          p.sceneId
                            ? p.sceneId === s.sceneId
                            : !s.sceneId &&
                              p.time === s.time &&
                              draft.content.scenes.findIndex(
                                (scene) => !scene.sceneId && scene.time === s.time,
                              ) === i,
                        )
                        .map((p, j) => (
                          // 截图与时间、描述同一网格，对齐描述列；私密标记贴在图角，不另占一行。
                          <figure key={j} className="scene-shot">
                            <img src={p.image} alt={'名场面 ' + s.time + ' 的私密截图'} />
                            <span className="scene-shot-badge">
                              <Lock size={11} aria-hidden="true" />
                              仅自己
                            </span>
                          </figure>
                        ))}
                    </div>
                  ))}
                </section>
              )}
              <Visibility
                value={audience}
                spoiler={spoiler}
                allowFollowers={allowFollowers || audience === 'followers'}
                onChange={(v, s) => {
                  if (v !== audience) patch({ visibility: v, isPublic: v === 'public' });
                  setSpoiler(s);
                }}
              />
              {scope === 'overall' && bangumi.data?.connection && (
                <label className="check-label">
                  <input
                    type="checkbox"
                    checked={syncReview}
                    onChange={(e) => setSyncReview(e.target.checked)}
                  />
                  同时同步到 Bangumi 收藏短评
                  <small>
                    将用纯文本覆盖已有吐槽，按 Bangumi 收藏的可见范围展示，剧透文字也会直接显示。
                  </small>
                </label>
              )}
            </fieldset>
            {reviewRequest && (
              <SyncNotice
                key={reviewRequest}
                label="总评"
                path={`/api/me/bangumi/writes/${reviewRequest}`}
              />
            )}
            {(draft.error || hint) && (
              <p
                role={draft.error ? 'alert' : 'status'}
                className={draft.error ? 'alert' : 'editor-sub'}
              >
                {draft.error || hint}
              </p>
            )}
            {draft.error && !draft.conflict && (
              <div className="editor-row start">
                <Button
                  variant="outline"
                  onClick={() => download('未提交草稿.json', draft.content)}
                >
                  导出本地草稿
                </Button>
                {draft.ready && (
                  <Button variant="outline" onClick={() => void draft.retry().catch(() => {})}>
                    重试保存草稿
                  </Button>
                )}
              </div>
            )}
            {draft.conflict && (
              <div className="editor-row start">
                <Button
                  variant="outline"
                  onClick={() => download('未提交草稿.json', draft.content)}
                >
                  <Download size={15} />
                  导出本地内容
                </Button>
                <Button
                  variant="outline"
                  onClick={() => {
                    void draft.loadServer();
                  }}
                >
                  读取服务器版本
                </Button>
              </div>
            )}
            <p className="footnote">
              {episode &&
                (note?.companion
                  ? '点击保存记录后，将按现有规则更新已看进度。'
                  : '有感受内容并保存后，本集及同类此前集数会标记为已看。')}
              自动保存只更新草稿，公开版本需明确发布。
            </p>
            <section className="editor-section">
              <h3>{episode ? '本集记录时间线' : '整体感想记录'}</h3>
              <NoteList
                meaningfulOnly
                onDeleted={(id) => {
                  if (id === draft.note.current?.id) {
                    draft.discardRecovery();
                    onClose();
                  }
                }}
                subjectId={subjectId}
                episodeId={episode?.id}
                scope={scope}
                revision={tick}
                onChanged={() => {
                  setTick((n) => n + 1);
                  onSaved();
                }}
                onEdit={(n) => {
                  if (n.id !== draft.note.current?.id)
                    void draft
                      .close()
                      .catch(() => {})
                      .then(() => onEditHistory(n));
                }}
              />
            </section>
          </div>
          <footer className="drawer-footer">
            <div role="status" aria-live="polite" className="drawer-status">
              <span>{draft.status}</span>
              {draft.bangumiSync && <small>{draft.bangumiSync.message}</small>}
              <small>Ctrl / ⌘ + Enter 保存记录</small>
            </div>
            <span ref={saveButton}>
              <Button
                className={
                  busy
                    ? 'is-saving'
                    : outcome === 'ok'
                      ? 'is-saved'
                      : outcome === 'bad'
                        ? 'is-failed'
                        : ''
                }
                disabled={!draft.ready || busy || ratingBusy || draft.conflict}
                onClick={() => void submit()}
              >
                {busy ? (
                  <>
                    <span className="save-dots" aria-hidden="true">
                      <i />
                      <i />
                      <i />
                    </span>
                    保存中
                  </>
                ) : outcome === 'bad' ? (
                  '没保存上，重试'
                ) : (
                  <>
                    <Check size={16} />
                    {outcome === 'ok' ? '已保存' : audience !== 'private' ? '确认发布' : '保存记录'}
                  </>
                )}
              </Button>
            </span>
          </footer>
        </DialogContent>
      </DialogPortal>
    </Dialog>
  );
}
