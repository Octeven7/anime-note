import { it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { RestoreReview, type Plan } from './RestoreReview';

function render(count: number, safe = true, pending = false, paused = false) {
  const plan: Plan = {
    token: 'preview',
    notes: count,
    inserted: {},
    message: '',
    sync: safe ? [] : ['收藏', '评分'],
    localOnly: safe,
    conflicts: Array.from({ length: count }, (_, i) => ({
      name: '番剧' + i,
      dailyPaused: paused && i === 0,
      dailyPending: pending && i === 0,
      kind: '评分',
      current: '7 分',
      next: '9 分',
    })),
  };
  return renderToStaticMarkup(<RestoreReview plan={plan} busy={false} confirm={() => {}} />);
}
it('暂停时给出主动补同步的入口，保留收藏才能继续', () => {
  const html = render(2, true, true, true);
  expect(html).toContain('已看同步已暂停');
  expect(html).toContain('同步已看进度到 Bangumi');
  expect(html).not.toContain('等同步完成');
  expect(html).not.toContain('全部使用备份');
  expect(html).not.toContain('checked=""');
});
it('日常同步未完成时标出作品，禁止覆盖，保留选项仍由用户确认', () => {
  const html = render(2, true, true);
  expect(html).toContain('这部番有待完成的日常同步');
  expect(html).not.toContain('全部使用备份');
  expect(html).toMatch(/disabled=""[^>]*name="restore0"|name="restore0"[^>]*disabled=""/);
  expect(html).not.toContain('checked=""');
  expect(html).toContain('全部保留现有');
});
it('大批量冲突分页，默认不代选，未选完不能确认', () => {
  const html = render(21);
  expect(html).toContain('全部保留现有');
  expect(html).toContain('全部使用备份');
  expect(html).toContain('番剧9');
  expect(html).not.toContain('番剧10');
  expect(html).not.toContain('checked=""');
  expect(html).toMatch(/disabled=""[^>]*>确认恢复/);
  expect(html).toContain('不向 Bangumi 同步');
});
it('没有冲突只显示恢复确认与同步范围', () => {
  const html = render(0);
  expect(html).not.toContain('全部使用备份');
  expect(html).not.toContain('disabled=""');
  expect(html).toContain('日常同步设置保持不变');
  expect(html).toContain('之前已看的同类章节也会一起同步');
});

it('旧服务器未确认只恢复站内时，网页不能提交', () => {
  const html = render(0, false);
  expect(html).toContain('暂不支持仅站内恢复');
  expect(html).toMatch(/disabled=""[^>]*>确认恢复/);
});
