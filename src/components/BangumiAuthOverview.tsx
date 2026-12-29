import { bangumiAuthSummary, type BangumiAuthStats } from '../lib/bangumiAuthStats';

/** 管理后台的 Bangumi 授权概况。旧版服务端没有这项统计时传 undefined。 */
export function BangumiAuthOverview({ stats }: { stats?: BangumiAuthStats }) {
  const summary = stats && bangumiAuthSummary(stats);
  return (
    <section className="ops-auth" aria-labelledby="ops-auth-title">
      <h3 id="ops-auth-title">
        Bangumi 授权 <small>近 30 天</small>
      </h3>
      {!summary ? (
        <p>暂无统计</p>
      ) : summary.empty ? (
        <p>近 30 天还没有授权记录</p>
      ) : (
        <>
          <dl>
            {summary.counts.map(({ label, value }) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value} 次</dd>
              </div>
            ))}
          </dl>
          <p>
            {summary.rate
              ? `收到回跳后的绑定成功率 ${summary.rate}`
              : '还没有收到回跳，暂时看不出成功率'}
          </p>
          {summary.reasons.length > 0 && (
            <details>
              <summary>没完成的原因</summary>
              <ul>
                {summary.reasons.map(({ label, value }) => (
                  <li key={label}>
                    {label} <b>{value} 次</b>
                  </li>
                ))}
              </ul>
            </details>
          )}
          <small>
            按次数统计，不是人数，含管理员和测试账号，从新版服务端开始记录。发起后没有回跳的，不算失败也不算放弃。
          </small>
        </>
      )}
    </section>
  );
}
