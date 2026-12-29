import { describe, expect, it } from 'vitest';
import {
  explain,
  failureGroups,
  failureWindow,
  isExplained,
  operationName,
  type Failure,
} from './adminFailures';

let id = 0;
const failure = (change: Partial<Failure>): Failure => ({
  id: ++id,
  actor: null,
  action: '接口请求',
  status: 400,
  at: id,
  method: 'POST',
  route: '/api/auth/login',
  code: null,
  elapsed: 10,
  upstream: null,
  ...change,
});

describe('失败请求说明', () => {
  it('同一地址按请求方式区分操作', () => {
    const name = (method: string, route: string) => operationName(failure({ method, route }));
    expect(name('GET', '/api/me/notes')).toBe('打开笔记列表');
    expect(name('POST', '/api/me/notes')).toBe('新建笔记');
    expect(name('PUT', '/api/me/notes/:note/draft')).toBe('保存笔记草稿');
    expect(name('PATCH', '/api/me/watchlists/:list')).toBe('编辑片单');
    expect(name('POST', '其他接口')).toBe('访问未登记的接口');
  });

  it('只按固定编号和状态码说明，未知编号和多出来的文字都不显示', () => {
    expect(explain(failure({ status: 401, code: 'INVALID_CREDENTIALS' }))).toEqual({
      reason: '用户名或密码输错了',
      level: 'ok',
    });
    const odd = {
      ...failure({ status: 409, code: '私密编号', route: '/api/me/notes' }),
      detail: '私密提示',
      name: '私密昵称',
    };
    expect(explain(odd)).toEqual({ reason: '内容已在别处改过，或状态有冲突', level: 'ok' });
    expect(JSON.stringify(failureGroups([odd]).map(({ row: _, ...shown }) => shown))).not.toContain(
      '私密',
    );
    expect(isExplained('私密编号')).toBe(false);
    expect(explain(failure({ status: 418 })).reason).toBe('没有成功，原因未分类');
  });

  it('校验不过时，登录和账号表单不用管，其他功能要留意', () => {
    const invalid = { code: 'VALIDATION_ERROR' };
    expect(explain(failure(invalid)).level).toBe('ok');
    expect(explain(failure({ ...invalid, route: '/api/me/account/email/request' })).level).toBe(
      'ok',
    );
    expect(explain(failure({ ...invalid, route: '/api/me/companion' })).level).toBe('wait');
  });

  it('程序出错要排查，Bangumi 和海报来源出错只需留意', () => {
    expect(explain(failure({ status: 500, code: 'INTERNAL_DB_FULL' }))).toEqual({
      reason: '磁盘或数据库已满，写不进去，需要查服务器日志',
      level: 'bad',
    });
    expect(explain(failure({ status: 500 })).reason).toBe('程序出错，需要查服务器日志');
    const upstream = { status: 502, code: 'UPSTREAM_ERROR' };
    expect(explain(failure({ ...upstream, upstream: 503 }))).toEqual({
      reason: 'Bangumi 返回错误（HTTP 503）',
      level: 'wait',
    });
    expect(explain(failure({ ...upstream, route: '/api/posters/:poster' })).reason).toBe(
      '海报来源连不上',
    );
    expect(explain(failure({ status: 504, code: 'BGM_READ_TIMEOUT' }))).toEqual({
      reason: '读取 Bangumi 收藏超时',
      level: 'wait',
    });
    expect(explain(failure({ status: 401, code: 'BGM_REAUTH_REQUIRED' })).level).toBe('ok');
  });

  it('陌生地址多半是扫描，真实功能或登录用户碰到时要留意', () => {
    const missing = { status: 404, code: 'ROUTE_NOT_FOUND' };
    expect(explain(failure({ ...missing, route: '其他接口' })).level).toBe('ok');
    expect(explain(failure({ ...missing, route: '其他接口', actor: 'a' })).level).toBe('wait');
    expect(explain(failure({ ...missing, route: '/api/me/notes' })).level).toBe('wait');
  });

  it('同一账号的相同失败合并计数，状态、编号、接口或账号不同就分开', () => {
    const typo = { status: 401, code: 'INVALID_CREDENTIALS' };
    const groups = failureGroups([
      failure({ ...typo, times: 30 }),
      failure({ ...typo, at: 9999, times: 3 }),
      failure({ ...typo, actor: 'user-aaaa1111', role: 'admin' }),
      failure({ status: 500, at: 0 }),
    ]);
    expect(groups.map((x) => [x.level, x.times, x.who, x.row.at])).toEqual([
      ['bad', 1, '未登录访客', 0],
      ['ok', 33, '未登录访客', 9999],
      ['ok', 1, '管理员 …aaaa1111', expect.any(Number)],
    ]);
    // These four share one sentence or one operation name.
    const route = '/api/calendar';
    expect(
      failureGroups([
        failure({ route, status: 503 }),
        failure({ route, status: 503, code: 'SERVICE_UNAVAILABLE' }),
        failure({ route, status: 408 }),
        failure({ route, status: 408, method: 'GET' }),
      ]).map((x) => x.times),
    ).toEqual([1, 1, 1, 1]);
  });

  it('没列出的次数如实写出，旧版服务端只有今天最近 20 条', () => {
    const groups = [failure({ status: 500, times: 2, at: 50 }), failure({ times: 5 })];
    expect(
      failureWindow({ failures: { total: 10, crashed: 2, crashedAt: 50, groups } }),
    ).toMatchObject({ total: 10, hidden: 3, period: '最近 24 小时', crashed: 2, crashedAt: 50 });
    const errors = Array.from({ length: 21 }, () => failure({}));
    expect(failureWindow({ errors, failuresToday: 40 })).toMatchObject({
      total: 40,
      hidden: 20,
      period: '今天',
      crashed: 0,
      crashedAt: null,
    });
  });
});
