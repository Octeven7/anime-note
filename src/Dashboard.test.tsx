import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Health, type Snapshot } from './Dashboard';
import type { Failure } from './lib/adminFailures';

const now = Date.parse('2026-12-24T01:00:00+08:00');
const full = { ok: 10, total: 10 };
const failure = (id: number, change: Partial<Failure>): Failure => ({
  id,
  actor: null,
  action: '接口请求',
  status: 401,
  at: now - id * 3600000,
  method: 'POST',
  route: '/api/auth/login',
  code: 'INVALID_CREDENTIALS',
  elapsed: 12,
  upstream: null,
  ...change,
});
const text = (change: Partial<Snapshot>) =>
  renderToStaticMarkup(
    <Health
      data={
        {
          now,
          rates: {
            since: now - 3600000,
            read: full,
            write: full,
            watched: full,
            collection: full,
            rating: full,
            review: full,
          },
          watched: 0,
          failed: 0,
          failuresToday: 0,
          catalogErrors: [],
          errors: [],
          ...change,
        } as unknown as Snapshot
      }
    />,
  ).replace(/<[^>]+>/g, '');

describe('后台运行状况卡片', () => {
  it('列出前一晚的程序出错，各级次数按实际请求计，没列出的写明', () => {
    const groups = [
      failure(2, { status: 500, code: 'INTERNAL_DB', route: '/api/me/notes' }),
      failure(1, { times: 30 }),
      {
        ...failure(3, { status: 409, code: '私密编号', actor: 'user-aaaa1111', route: '/私密' }),
        name: '私密昵称',
        detail: '私密提示',
        action: '私密动作',
      },
    ];
    const shown = text({ failures: { total: 40, crashed: 1, crashedAt: groups[0].at, groups } });
    expect(shown).toContain('需要看看：网站访问');
    expect(shown).toContain('最近一次 12 月 23 日 23:00');
    expect(shown).toContain(
      '最近 24 小时没成功的请求 40 次：需要排查 1 次，一般不用管 31 次，未列出 8 次',
    );
    expect(shown).toContain('新建笔记');
    expect(shown).toContain('登录 ×30');
    expect(shown).toContain('账号 …aaaa1111');
    expect(shown).not.toContain('私密');
  });

  it('没有失败时不留空的折叠栏', () => {
    const shown = text({ failures: { total: 0, crashed: 0, crashedAt: null, groups: [] } });
    expect(shown).toContain('目前不用处理');
    expect(shown).not.toContain('没成功的请求');
  });
});
