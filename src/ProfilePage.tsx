import {Avatar} from './Avatar';
import { useState } from 'react';
import { UserCheck, UserPlus } from 'lucide-react';
import { api, useRemote, formatDate, isApiCode } from './lib/api';
import { Button } from './components/ui/button';
import { Empty, ErrorNotice, Skeleton } from './components/common';
import { NoteBody } from './Markdown';
import { YearFeelings } from './components/YearFeelings';
import { useAccount } from './components/Account';
import { useStatsYear } from './lib/useNow';
import { setFollowing, type PublicProfile } from './lib/community';

type Loaded = PublicProfile | { missing: true } | { disabled: true };

/** 用户公开主页：在追书架、公开总评和年度观感。主页由用户在数据页主动开启。 */
export default function ProfilePage({ userId }: { userId: string }) {
  const account = useAccount();
  const thisYear = useStatsYear();
  const [pickedYear, setPickedYear] = useState<number | null>(null),
    [following, setFollowingState] = useState<boolean | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  // 没翻过年份时跟着今年走，页面开着跨年也会换。
  const year = pickedYear ?? thisYear;
  const remote = useRemote<Loaded>(`${userId}:${year}:${account.accountId}`, (signal) =>
    // 登录时带账号头，返回里才有「我是否已关注」。
    api<PublicProfile>(`/api/users/${encodeURIComponent(userId)}?year=${year}`, {
      signal,
      accountId: account.accountId,
    }).catch((e): Loaded => {
      if (isApiCode(e, 'NOT_FOUND')) return { missing: true };
      if (isApiCode(e, 'FEATURE_DISABLED')) return { disabled: true };
      throw e;
    }),
  );

  if (remote.error) return <ErrorNotice message={remote.error} retry={remote.reload} />;
  if (remote.loading && !remote.data) return <Skeleton />;
  const data = remote.data;
  if (!data || 'disabled' in data)
    return <Empty title="社区功能暂未开启" description="开启后可以查看其他人的公开主页。" />;
  if ('missing' in data)
    return (
      <Empty title="这个主页没有公开" description="对方可能没有开启公开主页，或者账号已经注销。">
        <a href="#/catalog">回到找番</a>
      </Empty>
    );

  const isSelf = account.user?.id === data.user.id;
  const followed = following ?? data.following;
  const canFollow = account.mode === 'invite' && !!account.user && !isSelf;

  async function toggleFollow() {
    setBusy(true);
    setError('');
    try {
      const result = await setFollowing(account.accountId, userId, !followed);
      setFollowingState(result.following);
    } catch (e) {
      setError(isApiCode(e, 'FORBIDDEN') ? '对方没有开放关注。' : (e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="profile-page">
      <header className="card profile-head pass">
        <span className="avatar large" aria-hidden="true">
          <Avatar id={data.user.id} name={data.user.displayName} />
        </span>
        <span className="profile-name">
          <h1 className="font-display">{data.user.displayName}</h1>
          <span className="side-sub">
            在追 {data.shelf.length} 部 · 公开总评 {data.reviews.length} 篇
          </span>
        </span>
        {canFollow ? (
          <Button
            variant={followed ? 'outline' : 'default'}
            disabled={busy}
            aria-pressed={followed}
            onClick={() => void toggleFollow()}
          >
            {followed ? <UserCheck size={16} /> : <UserPlus size={16} />}
            {followed ? '已关注' : '关注'}
          </Button>
        ) : isSelf ? (
          <a className="link-button" href="#/settings/account">
            管理主页设置
          </a>
        ) : account.mode === 'invite' ? (
          <a className="link-button" href="#/login">
            登录后关注
          </a>
        ) : null}
      </header>
      {error && <ErrorNotice message={error} />}

      <section className="card data-section">
        <div className="section-top">
          <h2 className="section-heading">{year} 年观感</h2>
          <span className="stepper small">
            <button type="button" aria-label="上一年" onClick={() => setPickedYear(year - 1)}>
              −
            </button>
            <span>{year}</span>
            <button
              type="button"
              aria-label="下一年"
              disabled={year >= thisYear}
              onClick={() => setPickedYear(year + 1 < thisYear ? year + 1 : null)}
            >
              +
            </button>
          </span>
        </div>
        {data.stats.total ? (
          <YearFeelings stats={data.stats} />
        ) : (
          <p className="muted-line">这一年还没有公开的单集观感。</p>
        )}
      </section>

      <section className="card data-section">
        <h2 className="section-heading">在追</h2>
        {data.shelf.length ? (
          <ul className="profile-shelf">
            {data.shelf.map((s) => (
              <li key={s.id}>
                <a className="sticker" href={`#/subject/${s.id}`}>
                  {s.title}
                </a>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted-line">目前没有在追的作品。</p>
        )}
      </section>

      <section className="data-section profile-reviews">
        <h2 className="section-heading">公开总评</h2>
        {data.reviews.length ? (
          data.reviews.map((r) => (
            <article className="card impression" key={r.noteId}>
              <p className="side-sub">
                <a href={`#/subject/${r.subjectId}`}>查看作品</a> · {formatDate(r.createdAt)}
              </p>
              {r.spoiler ? (
                <a className="spoiler-cover" href={`#/subject/${r.subjectId}`}>
                  含剧透，到作品页的感想区展开
                </a>
              ) : (
                <>
                  {r.title && <h3>{r.title}</h3>}
                  <NoteBody body={r.body || ''} />
                </>
              )}
            </article>
          ))
        ) : (
          <p className="muted-line">还没有公开的总评。</p>
        )}
      </section>
    </section>
  );
}
