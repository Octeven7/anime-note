import { useState } from 'react';
import { CalendarDays, Check, Download, Plus } from 'lucide-react';
import { api, useRemote } from '../lib/api';
import { moveSeen } from '../lib/seenLists';
import { Button } from './ui/button';
import { Empty, ErrorNotice, Poster, Skeleton } from './common';
import { useAccount } from './Account';
import { DangoLogo } from './Brand';
import { currentSeason, slotInZone } from '../lib/calendar';
import { useNow } from '../lib/useNow';
import type { CalendarData } from '../types';

const DAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
const SEASONS = ['冬', '春', '夏', '秋'];

function skipKey(userId: string | undefined) {
  return `paper-screen:onboarding-skipped:${userId ?? 'local'}`;
}
function readSkipped(userId: string | undefined) {
  try {
    return localStorage.getItem(skipKey(userId)) === '1';
  } catch {
    return false;
  }
}

/**
 * 首次使用引导：只在全书架为空时出现（由书架页按「全部」且 total === 0 判断）。
 * 两条路：去数据页从 Bangumi 导入，或直接在这里从本季新番挑几部加入在追。
 * 跳过按账号记在本机，之后显示普通的空状态。
 */
export function Onboarding({ onChanged }: { onChanged: () => void }) {
  const account = useAccount();
  const userId = account.user?.id;
  const [skipped, setSkipped] = useState(() => readSkipped(userId)),
    [picking, setPicking] = useState(false);

  function skip(value: boolean) {
    try {
      if (value) localStorage.setItem(skipKey(userId), '1');
      else localStorage.removeItem(skipKey(userId));
    } catch {
      // 本机存储不可用时只在本次生效
    }
    setSkipped(value);
  }

  if (skipped)
    return (
      <Empty title="清单里还没有番剧" description="从资料库找到一部作品，在详情页加入追番。">
        <div className="onboarding-empty-actions">
          <a className="button button-outline" href="#/catalog">
            去找番
          </a>
          <button type="button" className="link-button" onClick={() => skip(false)}>
            打开新手引导
          </button>
        </div>
      </Empty>
    );

  return (
    <section className="onboarding card pass" aria-labelledby="onboarding-title">
      <header className="onboarding-head">
        <DangoLogo size={64} />
        <div>
          <h2 id="onboarding-title" className="font-display">
            {account.mode === 'invite' && account.user
              ? `${account.user.displayName}，欢迎来到团子手记`
              : '欢迎来到团子手记'}
          </h2>
          <p className="side-sub">书架还空着，先加一部吧。</p>
        </div>
      </header>
      <div className="onboarding-paths">
        <a className="onboarding-path" href="#/settings/bangumi?section=bangumi-import">
          <span className="onboarding-icon" aria-hidden="true">
            <Download size={22} />
          </span>
          <strong>从 Bangumi 导入</strong>
          <span>
            填主页链接就能带来公开的收藏、评分和短评，不用绑定。绑定后还能导入私密收藏和逐集进度。
          </span>
        </a>
        <button
          type="button"
          className="onboarding-path"
          aria-expanded={picking}
          aria-controls="onboarding-season"
          onClick={() => setPicking((v) => !v)}
        >
          <span className="onboarding-icon is-yellow" aria-hidden="true">
            <CalendarDays size={22} />
          </span>
          <strong>从本季新番挑几部</strong>
          <span>正在播的新番里点几部感兴趣的，直接加入「在追」。</span>
        </button>
      </div>
      {picking && <SeasonPicker onDone={onChanged} />}
      <footer className="onboarding-foot">
        <a href="#/catalog">自己去资料库找</a>
        <button type="button" className="link-button" onClick={() => skip(true)}>
          跳过引导
        </button>
      </footer>
    </section>
  );
}

function SeasonPicker({ onDone }: { onDone: () => void }) {
  const account = useAccount();
  const { year, quarter } = currentSeason(useNow('Asia/Tokyo'));
  const [picked, setPicked] = useState<string[]>([]),
    [busy, setBusy] = useState(''),
    [error, setError] = useState('');
  const remote = useRemote<CalendarData>(
    `onboarding:${year}:${quarter}:${account.accountId}`,
    (signal) =>
      api(`/api/calendar?year=${year}&quarter=${quarter}&following=false`, {
        signal,
        accountId: account.accountId,
      }),
  );
  const seen = new Set<string>();
  const items = (remote.data?.items || []).filter(
    (item) => !seen.has(item.id) && seen.add(item.id),
  );

  async function toggle(id: string) {
    const on = picked.includes(id);
    setBusy(id);
    setError('');
    try {
      const saved = await api<{ bangumiSync?: { ok: boolean; message: string } }>(
        `/api/me/subjects/${encodeURIComponent(id)}/collection`,
        {
          method: 'PUT',
          body: { status: on ? null : 'doing' },
          accountId: account.accountId,
        },
      );
      moveSeen(id, on ? null : 'doing');
      if (saved.bangumiSync?.ok === false) setError(saved.bangumiSync.message);
      setPicked((list) => (on ? list.filter((x) => x !== id) : [...list, id]));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  return (
    <div id="onboarding-season" className="season-picker drop-in">
      <p className="season-picker-title">
        {year} 年{SEASONS[quarter - 1]}季新番 · 点海报加入在追
      </p>
      {error && <ErrorNotice message={error} />}
      {remote.error ? (
        <ErrorNotice message={remote.error} retry={remote.reload} />
      ) : remote.loading && !remote.data ? (
        <Skeleton />
      ) : !items.length ? (
        <p className="muted-line">本季放送资料还没准备好，可以先去资料库找番。</p>
      ) : (
        <ul className="season-grid">
          {items.map((item) => {
            const on = picked.includes(item.id);
            const slot = slotInZone(item.weekday, item.time, 'Asia/Shanghai');
            return (
              <li key={item.id}>
                <button
                  type="button"
                  className={`season-pick${on ? ' is-picked' : ''}`}
                  aria-pressed={on}
                  disabled={busy === item.id}
                  onClick={() => void toggle(item.id)}
                >
                  <span className="season-pick-poster">
                    <Poster url={item.image} bangumiId={item.bangumiId} title={item.title} />
                    <span className="season-pick-mark" aria-hidden="true">
                      {on ? (
                        <Check size={18} strokeWidth={3} />
                      ) : (
                        <Plus size={18} strokeWidth={3} />
                      )}
                    </span>
                  </span>
                  <span className="season-pick-title line-clamp-2">{item.title}</span>
                  <span className="season-pick-day">
                    {DAYS[slot.day] || '其他放送'}
                    {slot.time ? ` ${slot.time}` : ''}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <div className="season-picker-foot">
        <span role="status">{picked.length ? `已加入在追 ${picked.length} 部` : '还没有选'}</span>
        <Button disabled={!picked.length || !!busy} onClick={onDone}>
          开始追番
        </Button>
      </div>
    </div>
  );
}
