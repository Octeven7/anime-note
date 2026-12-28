import { expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { BangumiAuthOverview } from './BangumiAuthOverview';
import {
  bangumiAuthDetail,
  bangumiErrorLabels,
  type BangumiAuthStats,
} from '../lib/bangumiAuthStats';

const none = { starts: 0, reused: 0, callbacks: 0, connected: 0, failed: 0, byCode: {} };
const text = (stats?: BangumiAuthStats) =>
  renderToStaticMarkup(<BangumiAuthOverview stats={stats} />)
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ');

it('旧版接口没有统计时显示暂无，新版没有数据时另有说法', () => {
  expect(text()).toContain('暂无统计');
  expect(text(none)).toContain('还没有授权记录');
});
it('只有发起、没有回跳时，不推算失败和成功率', () => {
  const html = text({ ...none, starts: 12, reused: 3 });
  expect(html).toContain('新发起 12 次');
  expect(html).toContain('没完成 0 次');
  expect(html).not.toMatch(/%|人放弃/);
});
it('混合结果按收到的回跳算成功率，原因从多到少，陌生代码不外露', () => {
  const html = text({
    starts: 12,
    reused: 3,
    callbacks: 10,
    connected: 7,
    failed: 3,
    byCode: { BGM_AUTH_CONNECTED: 7, BGM_AUTH_NO_SESSION: 1, 'https://private/?code=1': 2 },
  });
  expect(html).toContain('收到回跳后的绑定成功率 70.0%');
  expect(html).toContain('重复发起 3 次');
  expect(html).toContain('回跳时没有登录 1 次');
  expect(html.indexOf('其他原因')).toBeLessThan(html.indexOf('回跳时没有登录'));
  expect(html).not.toMatch(/private|BGM_|303/);
  expect(html).toContain('不是人数');
});
it('操作记录不重复发起说明，其余阶段照常说明，新错误码有中文', () => {
  expect(bangumiAuthDetail('发起 Bangumi 授权', 'BGM_AUTH_STARTED')).toBe('');
  expect(bangumiAuthDetail('发起 Bangumi 授权', 'BGM_AUTH_REUSED')).toBe('沿用未完成的授权');
  // 改名前留下的旧记录还叫「Bangumi 同步」，说明要保留。
  expect(bangumiAuthDetail('Bangumi 同步', 'BGM_AUTH_STARTED')).toBe('新发起授权');
  expect(bangumiAuthDetail('Bangumi 授权回调', 'BGM_AUTH_CONNECTED')).toBe('绑定成功');
  expect(bangumiErrorLabels.get('BGM_BINDING_CHANGED')).toBe('Bangumi 绑定信息已变化');
  expect(bangumiErrorLabels.get('BGM_REAUTH_REQUIRED')).toBe('Bangumi 授权已失效');
});
