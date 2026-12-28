/** 管理后台的 Bangumi 授权统计。次数来自 /api/me/admin/dashboard 的 bangumiOAuth，按事件计，不是人数。 */
export type BangumiAuthStats = {
  starts: number;
  reused: number;
  callbacks: number;
  connected: number;
  failed: number;
  byCode: Record<string, number>;
};

/** 授权各阶段的说法，也用于操作记录。303 只表示浏览器跳回来了，结果看这里。 */
export const bangumiAuthLabels = new Map([
  ['BGM_AUTH_STARTED', '新发起授权'],
  ['BGM_AUTH_REUSED', '沿用未完成的授权'],
  ['BGM_AUTH_CONNECTED', '绑定成功'],
  ['BGM_AUTH_NO_SESSION', '回跳时没有登录'],
  ['BGM_AUTH_DENIED', '用户取消授权'],
  ['BGM_AUTH_SESSION', '登录会话变了'],
  ['BGM_AUTH_EXPIRED', '授权请求过期'],
  ['BGM_AUTH_STATE', '授权请求无效、已用过或已清理'],
  ['BGM_AUTH_CHANGED', '授权途中绑定状态变了'],
  ['BGM_AUTH_CODE', '没有收到有效授权凭据'],
  ['BGM_AUTH_EXCHANGE', '授权凭据交换失败'],
  ['BGM_AUTH_PROFILE', '读不到 Bangumi 账号信息'],
  ['BGM_AUTH_STORE', '绑定结果保存失败'],
  ['BGM_AUTH_CONFIG', '本站授权配置不可用'],
]);
/** 新增的绑定和导入错误码，供接口失败列表说明原因。 */
export const bangumiErrorLabels = new Map([
  ['BGM_AUTH_BUSY', '上一次授权还在处理'],
  ['BGM_BINDING_CHANGED', 'Bangumi 绑定信息已变化'],
  ['BGM_REAUTH_REQUIRED', 'Bangumi 授权已失效'],
  ['BGM_SOURCE_INVALID', '导入来源格式不对'],
  ['BGM_LINK_REQUIRED', '没有绑定 Bangumi 账号'],
  ['BGM_READ_TIMEOUT', '读取 Bangumi 收藏超时'],
  ['BGM_READ_NETWORK', '连不上 Bangumi'],
  ['BGM_READ_UPSTREAM', 'Bangumi 服务异常'],
  ['BGM_READ_INVALID', 'Bangumi 返回的数据异常'],
]);

/** 操作记录里动作名下面的阶段说明。「发起 Bangumi 授权」已经说清楚的，不再重复。 */
export function bangumiAuthDetail(action: string, code: string | null) {
  if (!code || (code === 'BGM_AUTH_STARTED' && action.startsWith('发起'))) return '';
  return bangumiAuthLabels.get(code) ?? '';
}

export type BangumiAuthSummary = {
  empty: boolean;
  counts: { label: string; value: number }[];
  /** 收到回跳后的绑定成功率。没有回跳时为 null */
  rate: string | null;
  reasons: { label: string; value: number }[];
};
export function bangumiAuthSummary(stats: BangumiAuthStats): BangumiAuthSummary {
  const { starts, reused, callbacks, connected, failed } = stats;
  const reasons = new Map<string, number>();
  for (const [code, value] of Object.entries(stats.byCode ?? {})) {
    if (code === 'BGM_AUTH_CONNECTED' || !value) continue;
    // 不认识的代码不原样显示，合并成一项。
    const label = bangumiAuthLabels.get(code) ?? '其他原因';
    reasons.set(label, (reasons.get(label) ?? 0) + value);
  }
  return {
    empty: !starts && !reused && !callbacks,
    counts: [
      { label: '新发起', value: starts },
      { label: '重复发起', value: reused },
      { label: '收到回跳', value: callbacks },
      { label: '绑定成功', value: connected },
      { label: '没完成', value: failed },
    ],
    rate: callbacks ? `${((connected / callbacks) * 100).toFixed(1)}%` : null,
    reasons: [...reasons]
      .map(([label, value]) => ({ label, value }))
      .sort((a, b) => b.value - a.value),
  };
}
