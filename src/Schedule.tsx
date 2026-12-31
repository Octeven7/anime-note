import { useRef, useState } from 'react';
import { Check, PenLine, RefreshCw } from 'lucide-react';
import { api, useRemote, formatDate } from './lib/api';
import { currentSeason, localTime, slotInZone, type Season } from './lib/calendar';
import { useNow } from './lib/useNow';
import { Poster, Feel, Empty, ErrorNotice, AiringSkeleton } from './components/common';
import { Button } from './components/ui/button';
import { useAccount } from './components/Account';
import { Dropdown } from './components/Dropdown';
import { QuickRecordDialog } from './components/QuickRecord';
import { liftOff } from './motion/core';
import { flyToShelf } from './motion/extras';
import { useReflow } from './motion/hooks';
import { logoMood, shake } from './motion/moods';
import type { CalendarData, CalendarItem } from './types';

const days = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
const scheduleTabs = [...days, '其他放送'];
const otherTab = days.length;
const releaseLabels = {
  movie: '剧场版',
  batch: '集中上线',
  batchPart: '分批上线',
  resumption: '分段复播',
};
const statusLabels: Record<string, string> = {
  wish: '想看',
  done: '看完',
  hold: '搁置',
  dropped: '弃番',
};
/**
 * 放送表的「在追」开关只改收藏状态，不动单集进度。
 * 不在追时设为在追；已在追时退回本页点击前的状态，没有记录就取消收藏。
 */
export function scheduleFollowTarget(
  current: string | null,
  before: string | null | undefined,
): string | null {
  return current === 'doing' ? (before ?? null) : 'doing';
}

const zones: [string, string][] = [
  ['Asia/Shanghai', '北京时间 UTC+8'],
  ['Asia/Tokyo', '日本时间 UTC+9'],
  ['America/Chicago', '美国中部时间'],
  ['UTC', '协调世界时 UTC'],
];

export default function Schedule({
  revision,
  onChanged,
}: {
  revision: number;
  onChanged: () => void;
}) {
  const account = useAccount();
  // chosen、picked 为 null 时跟着本季和今天走，页面开着跨过零点也会换。用户选过就不动。
  const [chosen, setChosen] = useState<Season | null>(null),
    [picked, setPicked] = useState<number | null>(null),
    [only, setOnly] = useState(false),
    [zone, setZone] = useState('Asia/Shanghai'),
    [busy, setBusy] = useState(''),
    // 记下本页点「在追」之前的收藏状态，误触后再点一次可以原样退回。
    [before, setBefore] = useState<Record<string, string | null>>({}),
    [error, setError] = useState(''),
    [quick, setQuick] = useState<CalendarItem | null>(null);
  // 日本和所选时区的零点都会让页面过时。
  const now = useNow('Asia/Tokyo', zone);
  const thisSeason = currentSeason(now);
  const today = localTime(now, zone)!.day;
  const selected = picked ?? today;
  const setSelected = (day: number) => setPicked(day === today ? null : day);
  // 不带年季时由服务端按东京日期给当前季度。
  const params = new URLSearchParams({
    ...(chosen ? { year: String(chosen.year), quarter: String(chosen.quarter) } : {}),
    following: String(only && account.canPersonal),
  });
  const view = `${params}:${account.accountId}`;
  // 登录后带账号头，补充自己的收藏和已看状态；访客拿到公共放送表。
  const latest = useRemote<{ view: string; data: CalendarData }>(
    `${view}:${revision}:${localTime(now, 'Asia/Tokyo')!.date}`,
    (signal) =>
      api<CalendarData>(`/api/calendar?${params}`, { signal, accountId: account.accountId }).then(
        (data) => ({ view, data }),
      ),
  );
  // 换日后自动重读没成功时，留着同一条件下读到过的内容，提示写在上方。
  const kept = useRef<{ view: string; data: CalendarData } | null>(null);
  if (latest.data) kept.current = latest.data;
  const remote = { ...latest, data: kept.current?.view === view ? kept.current.data : null };
  const { year, quarter } = chosen ?? remote.data ?? thisSeason;
  const setSeason = (next: Season) =>
    setChosen(next.year === thisSeason.year && next.quarter === thisSeason.quarter ? null : next);
  const slots =
    remote.data?.items.map((item) => ({ ...item, ...slotInZone(item.weekday, item.time, zone) })) ||
    [];
  const releasesBySubject = new Map<string, CalendarData['otherReleases']>();
  for (const release of remote.data?.otherReleases || []) {
    const releases = releasesBySubject.get(release.id);
    if (releases) releases.push(release);
    else releasesBySubject.set(release.id, [release]);
  }
  const countFor = (i: number) =>
    i === otherTab ? releasesBySubject.size : slots.filter((a) => a.day === i).length;

  const waiting = remote.loading && !remote.data;
  async function toggleFollow(item: CalendarItem, button: HTMLElement) {
    const status = scheduleFollowTarget(item.collection, before[item.id]);
    setBusy(item.id);
    setError('');
    try {
      const saved = await api<{ bangumiSync?: { ok: boolean; message: string } }>(
        `/api/me/subjects/${item.id}/collection`,
        {
          method: 'PUT',
          body: { status },
          accountId: account.accountId,
        },
      );
      if (saved.bangumiSync?.ok === false) setError(saved.bangumiSync.message);
      const card = button.closest('.airing-card');
      logoMood('nod');
      if (status === 'doing' && !item.collection) flyToShelf(card?.querySelector('.poster'));
      if (only && status !== 'doing') liftOff(card);
      setBefore((map) => {
        const next = { ...map };
        if (status === 'doing') next[item.id] = item.collection;
        else delete next[item.id];
        return next;
      });
      onChanged();
    } catch (e) {
      setError((e as Error).message);
      logoMood('bad');
      shake(button);
    } finally {
      setBusy('');
    }
  }
  async function refresh() {
    setBusy('refresh');
    setError('');
    try {
      if (account.mode !== 'local' && account.user?.role !== 'admin') {
        remote.reload();
        return;
      }
      await api('/api/calendar/refresh', {
        method: 'POST',
        body: {},
        accountId: account.accountId,
      });
      remote.reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }
  const dayItems = slots
    .filter((a) => a.day === selected)
    .sort(
      (a, b) =>
        (a.time || '99:99').localeCompare(b.time || '99:99') || a.title.localeCompare(b.title),
    );

  const grid = useRef<HTMLElement>(null);
  useReflow(
    grid,
    dayItems.map((item) => item.id),
    !waiting && selected !== otherTab,
  );

  return (
    <section className="schedule-page">
      <div className="pass">
        <h1 className="page-title">这一周的放送</h1>
      </div>

      <div className="card schedule-controls">
        <Dropdown
          label="放送年份"
          value={String(year)}
          onChange={(v) => setSeason({ year: Number(v), quarter })}
          options={Array.from({ length: 12 }, (_, i) => {
            const y = String(thisSeason.year + 1 - i);
            return { value: y, label: y };
          })}
        />
        <span className="choice-row" role="group" aria-label="季度">
          {['冬', '春', '夏', '秋'].map((s, i) => (
            <button
              type="button"
              aria-pressed={quarter === i + 1}
              key={s}
              onClick={() => setSeason({ year, quarter: i + 1 })}
            >
              {s}
            </button>
          ))}
        </span>
        <Dropdown
          label="时区"
          prefix="时区"
          value={zone}
          onChange={(value) => {
            setZone(value);
            if (selected !== otherTab) setPicked(null);
          }}
          options={zones.map(([value, label]) => ({ value, label }))}
        />
        {account.canPersonal && (
          <span className="toggle-group" role="group" aria-label="番剧范围">
            <button type="button" aria-pressed={!only} onClick={() => setOnly(false)}>
              全部
            </button>
            <button type="button" aria-pressed={only} onClick={() => setOnly(true)}>
              只看在追
            </button>
          </span>
        )}
        <span className="filter-spacer" />
        <button
          type="button"
          className="filter-chip"
          disabled={!!busy}
          onClick={() => void refresh()}
        >
          <RefreshCw
            size={15}
            className={busy === 'refresh' || remote.loading ? 'spin' : ''}
            aria-hidden="true"
          />
          刷新
        </button>
        <p className="schedule-notice">
          {selected === otherTab
            ? '本季集中上线、分批上线、分段复播及上映的作品。'
            : `${remote.data?.notice || '正在读取放送资料……'} 放送日不等于平台上线日。`}
          {remote.data?.scheduleFetchedAt && selected !== otherTab && (
            <>
              {' '}
              时刻来源{' '}
              <a
                href="https://github.com/bangumi-data/bangumi-data"
                target="_blank"
                rel="noreferrer"
              >
                bangumi-data
              </a>
              （{formatDate(remote.data.scheduleFetchedAt)} 核对）
            </>
          )}
          {remote.data?.fetchedAt && ` 数据获取：${formatDate(remote.data.fetchedAt)}`}
        </p>
      </div>

      {remote.data?.warning && <ErrorNotice message={remote.data.warning} />}
      {remote.error && remote.data && <ErrorNotice message={remote.error} retry={remote.reload} />}
      {error && <ErrorNotice message={error} />}

      <div className="day-tabs" role="tablist" aria-label="选择放送分类">
        {scheduleTabs.map((d, i) => (
          <button
            role="tab"
            id={`weekday-${i}`}
            aria-selected={selected === i}
            aria-controls="schedule-day"
            key={d}
            onClick={() => setSelected(i)}
            onKeyDown={(event) => {
              const next =
                event.key === 'ArrowRight'
                  ? (i + 1) % scheduleTabs.length
                  : event.key === 'ArrowLeft'
                    ? (i + scheduleTabs.length - 1) % scheduleTabs.length
                    : event.key === 'Home'
                      ? 0
                      : event.key === 'End'
                        ? scheduleTabs.length - 1
                        : null;
              if (next !== null) {
                event.preventDefault();
                setSelected(next);
                document.getElementById(`weekday-${next}`)?.focus();
              }
            }}
            tabIndex={selected === i ? 0 : -1}
          >
            <strong>{d}</strong>
            <small>{remote.data ? `${countFor(i)} 部` : ' '}</small>
            {i === today && <span className="today-badge">今天</span>}
          </button>
        ))}
      </div>

      {remote.error && !remote.data ? (
        <ErrorNotice message={remote.error} retry={remote.reload} />
      ) : waiting ? (
        <AiringSkeleton />
      ) : selected === otherTab ? (
        <section id="schedule-day" role="tabpanel" aria-labelledby={`weekday-${otherTab}`}>
          {releasesBySubject.size ? (
            <div className="release-list">
              {[...releasesBySubject.values()].map((releases, index) => {
                const [item] = releases;
                const lastDate = releases[releases.length - 1].date;
                const kinds = [...new Set(releases.map(({ kind }) => releaseLabels[kind]))];
                return (
                  <article
                    className="release-row card"
                    key={item.id}
                    style={{ animationDelay: `${index * 0.04}s` }}
                  >
                    <a href={`#/subject/${item.id}`} className="release-poster">
                      <Poster url={item.image} bangumiId={item.bangumiId} title={item.title} />
                    </a>
                    <span className={`release-kind kind-${item.kind}`}>{kinds.join('、')}</span>
                    <a className="release-title" href={`#/subject/${item.id}`}>
                      {item.title}
                      {item.kind === 'batch' && item.episodes && ` · ${item.episodes} 话`}
                    </a>
                    <span className="release-date">
                      <time dateTime={item.date}>{item.date}</time>
                      {lastDate !== item.date && (
                        <>
                          {' 至 '}
                          <time dateTime={lastDate}>{lastDate}</time>
                        </>
                      )}
                    </span>
                  </article>
                );
              })}
            </div>
          ) : (
            <Empty title={only ? '本季暂无在追的其他放送' : '本季暂无其他放送'} />
          )}
        </section>
      ) : !slots.length ? (
        <Empty
          title={only ? '本季暂无正在追的番剧' : '本季暂无数据'}
          description={only ? '在作品详情中将收藏状态设为“在看”。' : '可以切换季度，或稍后刷新。'}
        />
      ) : (
        <section
          id="schedule-day"
          role="tabpanel"
          aria-labelledby={`weekday-${selected}`}
          className="airing-grid"
          ref={grid}
          key={`${selected}:${zone}`}
        >
          {dayItems.map((item, index) => (
            <article
              className="airing-card card card-shadow"
              key={item.id}
              style={{ animationDelay: `${index * 0.05}s` }}
            >
              <a
                href={`#/subject/${item.id}`}
                className="airing-poster"
                aria-label={`打开 ${item.title}`}
              >
                <Poster
                  url={item.image}
                  bangumiId={item.bangumiId}
                  subjectId={item.id}
                  title={item.title}
                />
              </a>
              <div className="airing-info">
                <div className="airing-top">
                  <time className={`airing-time${item.time ? '' : ' is-unknown'}`}>
                    {item.time || days[item.day]}
                  </time>
                  {item.collection === 'doing' && (
                    <span className="status-sticker status-doing static">在看</span>
                  )}
                </div>
                <h3>
                  <a href={`#/subject/${item.id}`}>{item.title}</a>
                </h3>
                <p>
                  {item.latestEpisode
                    ? `第 ${item.latestEpisode.sort} 话 · ${item.latestEpisode.air_date}`
                    : '暂无带播出日期的正篇章节'}
                  {item.totalEpisodes ? ` · 全 ${item.totalEpisodes} 话` : ''}
                </p>
                <div className="airing-actions">
                  {account.canPersonal ? (
                    <button
                      type="button"
                      disabled={!!busy}
                      className={item.collection === 'doing' ? 'seen-stamp' : 'watch-button'}
                      onClick={(e) => void toggleFollow(item, e.currentTarget)}
                      aria-pressed={item.collection === 'doing'}
                      aria-label={`${item.title}，在追`}
                    >
                      {item.collection === 'doing' ? (
                        <>
                          <Check size={14} strokeWidth={3} />
                          在追
                        </>
                      ) : (
                        `${statusLabels[item.collection || ''] || '未追'} · 标记在追`
                      )}
                    </button>
                  ) : null}
                  {account.canPersonal &&
                    item.collection === 'doing' &&
                    item.latestEpisode &&
                    !item.watched && (
                      <button
                        type="button"
                        className="quick-record-button"
                        disabled={!!busy}
                        onClick={() => setQuick(item)}
                      >
                        <PenLine size={14} aria-hidden="true" />
                        记第 {item.latestEpisode.sort} 话
                      </button>
                    )}
                  <Feel value={item.feeling} />
                  <a className="link-button airing-link" href={`#/subject/${item.id}`}>
                    查看章节
                  </a>
                </div>
              </div>
            </article>
          ))}
          {!dayItems.length && <Empty title={`${days[selected]}暂无放送`} />}
        </section>
      )}
      {quick?.latestEpisode && (
        <QuickRecordDialog
          subjectId={quick.id}
          subjectTitle={quick.title}
          episode={quick.latestEpisode}
          hint={
            quick.latestEpisode.air_date
              ? `最新一话，${quick.latestEpisode.air_date} 播出`
              : undefined
          }
          onSaved={onChanged}
          onClose={() => setQuick(null)}
        />
      )}
    </section>
  );
}
