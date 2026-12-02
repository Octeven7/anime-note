import { feelings } from '../types';
import type { YearStats } from '../lib/community';
import { FeelFace } from './common';

/** 年度观感柱状图与神回榜。数据页与公开主页共用。 */
export function YearFeelings({
  stats,
  rankingTitle = '神回榜',
}: {
  stats: YearStats;
  rankingTitle?: string;
}) {
  const maxFeel = Math.max(1, ...Object.values(stats.distribution));
  return (
    <div className="stats-layout">
      <div
        className="feel-columns"
        role="img"
        aria-label={`${stats.year} 年共 ${stats.total} 集有观感：${feelings
          .map((f) => `${f.label} ${stats.distribution[f.value] || 0} 集`)
          .join('，')}`}
      >
        {feelings.map((f, i) => {
          const n = stats.distribution[f.value] || 0;
          return (
            <div className="feel-column" key={f.value} aria-hidden="true">
              <span className="feel-column-count">{n}</span>
              <span className="feel-column-track">
                <span
                  className={`feel-${i}`}
                  style={{ height: `${(n / maxFeel) * 100}%`, animationDelay: `${i * 0.06}s` }}
                />
              </span>
              <span className="feel-column-label">
                <FeelFace value={f.value} size={20} />
                {f.label}
              </span>
            </div>
          );
        })}
      </div>
      <div className="ranking">
        <h3>{rankingTitle}</h3>
        {stats.masterpieceRanking.length ? (
          <ol>
            {stats.masterpieceRanking.slice(0, 5).map((r) => (
              <li key={r.subjectId}>
                <a href={`#/subject/${r.subjectId}`}>{r.title}</a>
                <span>{r.count} 集</span>
              </li>
            ))}
          </ol>
        ) : (
          <p className="muted-line">还没有神回。</p>
        )}
      </div>
    </div>
  );
}
