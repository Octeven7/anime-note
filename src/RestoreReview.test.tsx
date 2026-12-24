import { it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { RestoreReview, type Plan } from './RestoreReview';

function render(count: number) {
  const plan: Plan = {
    token: 'preview',
    notes: count,
    inserted: {},
    message: '',
    sync: ['收藏', '评分'],
    conflicts: Array.from({ length: count }, (_, i) => ({
      name: '番剧' + i,
      kind: '评分',
      current: '7 分',
      next: '9 分',
    })),
  };
  return renderToStaticMarkup(<RestoreReview plan={plan} busy={false} confirm={() => {}} />);
}
it('大批量冲突分页，默认不代选，未选完不能确认', () => {
  const html = render(21);
  expect(html).toContain('全部保留现有');
  expect(html).toContain('全部使用备份');
  expect(html).toContain('番剧9');
  expect(html).not.toContain('番剧10');
  expect(html).not.toContain('checked=""');
  expect(html).toMatch(/disabled=""[^>]*>确认恢复/);
  expect(html).toContain('收藏、评分');
});
it('没有冲突只显示恢复确认与同步范围', () => {
  const html = render(0);
  expect(html).not.toContain('全部使用备份');
  expect(html).not.toContain('disabled=""');
  expect(html).toContain('不会上传笔记正文');
});
