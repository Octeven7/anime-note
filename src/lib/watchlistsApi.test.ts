import { afterEach, expect, it, vi } from 'vitest';
import {
  watchlistsApi,
  validateArchive,
  assertRestorable,
  verifySplit,
  type SplitExport,
  type PersonalPreviewDelta,
  type PersonalV3,
  extractWatchlists,
} from './watchlistsApi';
import { archive, capabilities, overview, preview, results, saved } from './watchlistsApi.fixtures';

const user = { accountId: archive.owner, enabled: true, generation: 1 };
const create = { name: '短篇', mascot: 'soda' } as const;
const path = '/api/me/watchlists';
const controller = () => new AbortController();
const json = (data: unknown, status = 200) => Response.json(data, { status });
type Body = Record<string, any>;
function mock(
  handler: (url: string, body: Body, options: RequestInit) => Response | Promise<Response>,
  caps: unknown = capabilities,
) {
  const send = vi.fn((url: string, options: RequestInit) => {
    if (url === path + '/capabilities') return json(caps);
    return handler(url, options.body ? JSON.parse(String(options.body)) : {}, options);
  });
  vi.stubGlobal('fetch', send);
  return send;
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('总览、详情、筛选、随机、候选及归属按当前账号访问，查询内容不进入地址', async () => {
  const send = mock((url) => json(url.endsWith('/items') ? results : overview));
  const w = await watchlistsApi(user, controller().signal);
  expect(await w.query({ q: '私人查询' })).toEqual(overview);
  await w.detail('demo_list');
  const filters = { tags: ['日常'], page: 2, limit: 10, sort: 'score' as const };
  expect((await w.items('demo_list', filters)).items[1]).toEqual({
    id: 'demo_hidden',
    restricted: true,
  });
  await w.pick('demo_list', filters);
  await w.candidates('demo_list', { status: 'wish' });
  await w.memberships({ subjectIds: ['demo_303'] });
  expect(send.mock.calls.map(([url, r]) => [url.slice(path.length), r.method])).toEqual([
    ['/capabilities', 'GET'],
    ['/query', 'POST'],
    ['/demo_list', 'GET'],
    ['/demo_list/items', 'POST'],
    ['/demo_list/pick', 'POST'],
    ['/demo_list/candidates', 'POST'],
    ['/memberships', 'POST'],
  ]);
  expect(JSON.parse(String(send.mock.calls[4][1].body))).toEqual({ tags: ['日常'] });
  for (const [, options] of send.mock.calls)
    expect(options.headers).toMatchObject({ 'X-Expected-User-Id': user.accountId });
});

it('访客和不兼容配置不能写入，本机请求不伪造账号头', async () => {
  const send = mock(() => json(overview));
  await expect(
    watchlistsApi({ ...user, enabled: false }, controller().signal),
  ).rejects.toMatchObject({ status: 401 });
  expect(send).not.toHaveBeenCalled();
  const local = await watchlistsApi({ ...user, accountId: null }, controller().signal);
  await local.query();
  expect(send.mock.calls[1][1].headers).not.toHaveProperty('X-Expected-User-Id');
  mock(() => json({}), { ...capabilities, canExport: false });
  await expect(watchlistsApi(user, controller().signal)).rejects.toMatchObject({
    code: 'WL_UNSUPPORTED',
  });
});

it('只读和关停时不发送新写入，仍能核对本人已提交的回执', async () => {
  for (const mode of ['readOnly', 'off']) {
    const send = mock((_, body) => json(saved(body.requestId, true)), {
      ...capabilities,
      mode,
      canRestore: false,
    });
    const w = await watchlistsApi(user, controller().signal);
    expect(() => w.create(create)).toThrow();
    await expect(w.preview(archive)).rejects.toMatchObject({ code: 'WL_READ_ONLY' });
    expect((await w.receipt(crypto.randomUUID())).replayed).toBe(true);
    expect(send).toHaveBeenCalledTimes(2);
  }
});

it('新建、编辑、删除、多单及撤销各自携带一次新的操作号', async () => {
  const send = mock((_, body) => json(saved(body.requestId)));
  const w = await watchlistsApi(user, controller().signal);
  const first = await w.create({ ...create, subjectIds: [] });
  if (first.state !== 'saved') throw Error('not saved');
  await w.edit('a', { patch: { pinned: true }, expectedVersion: 1 });
  await w.delete('a', 2);
  await w.changes([
    { listId: 'a', add: ['x'], expectedVersion: 3 },
    { listId: 'b', remove: ['x'], expectedVersion: 4 },
  ]);
  await w.undo(first.result.requestId);
  const calls = send.mock.calls.slice(1);
  expect(calls.map(([url, r]) => [url.slice(path.length), r.method])).toEqual([
    ['', 'POST'],
    ['/a', 'PATCH'],
    ['/a', 'DELETE'],
    ['/changes', 'POST'],
    ['/undo', 'POST'],
  ]);
  const bodies = calls.map(([, r]) => JSON.parse(String(r.body)));
  expect(new Set(bodies.map((b) => b.requestId)).size).toBe(5);
  for (const { requestId } of bodies) {
    expect(requestId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(
      Math.abs(Date.now() - parseInt(requestId.replace('-', '').slice(0, 12), 16)),
    ).toBeLessThan(900000);
  }
  expect(bodies[2].expectedVersion).toBe(2);
  expect(bodies[4].originalRequestId).toBe(first.result.requestId);
});

it('多单按去重后的总量校验，整批拒绝重复目标、增删交叉和非法编号', async () => {
  const send = mock((_, b) => json(saved(b.requestId)), { ...capabilities, maxSubjects: 1 });
  const w = await watchlistsApi(user, controller().signal);
  const d = { listId: 'a', add: ['x'], expectedVersion: 3 };
  expect(() => w.changes([d, d])).toThrow();
  expect(() => w.changes([d, { ...d, listId: 'b', add: ['y'] }])).toThrow();
  expect(() => w.changes([{ ...d, remove: ['x'] }])).toThrow();
  expect(() => w.detail('../other')).toThrow();
  expect(() => w.create({ ...create, name: '  ' })).toThrow();
  expect(send).toHaveBeenCalledTimes(1);
  await w.changes([d, { ...d, listId: 'b' }]);
  expect(send).toHaveBeenCalledTimes(2);
});

it('明确的冲突保留错误定位，429 保留等待时间，不查回执', async () => {
  const send = mock((_, b) =>
    b.name === '短篇'
      ? json(
          { code: 'WL_STALE', error: '已更改', details: { listIds: ['a'], body: 'ignore' } },
          409,
        )
      : new Response(JSON.stringify({ code: 'RATE_LIMITED', error: '稍后' }), {
          status: 429,
          headers: { 'Content-Type': 'application/json', 'Retry-After': '10' },
        }),
  );
  const w = await watchlistsApi(user, controller().signal);
  const failed = await w.create(create);
  if (failed.state !== 'rejected') throw Error('expected rejection');
  expect(failed.error.details).toEqual({ listIds: ['a'] });
  expect(await w.delete('a', 1)).toMatchObject({ state: 'rejected', error: { retryAfter: 10 } });
  expect(send).toHaveBeenCalledTimes(3);
});

it('断线、超时、无明确结论的 4xx、非 JSON、异常回执或 5xx 只查一次原结果', async () => {
  const failures = [
    () => {
      throw Error('offline');
    },
    () => json({}, 408),
    () => json({}, 409),
    () => new Response('bad', { status: 403 }),
    () => json(saved('other')),
    () => json({ code: 'WL_STORAGE_UNAVAILABLE' }, 503),
  ];
  for (const fail of failures) {
    const send = mock((url, b) =>
      url.endsWith('/receipts') ? json(saved(b.requestId, true)) : fail(),
    );
    const w = await watchlistsApi(user, controller().signal);
    expect(await w.create(create)).toMatchObject({ state: 'saved', result: { replayed: true } });
    expect(send).toHaveBeenCalledTimes(3);
    expect(JSON.parse(String(send.mock.calls[1][1].body)).requestId).toBe(
      JSON.parse(String(send.mock.calls[2][1].body)).requestId,
    );
  }
});

it('写入端明确报告过期或未知时只查回执，避免重新创建已改名的片单', async () => {
  const send = mock(() => json({ code: 'WL_RECEIPT_UNKNOWN', error: '未知' }, 404));
  const w = await watchlistsApi(user, controller().signal);
  const outcome = await w.create(create);
  expect(outcome.state).toBe('unknown');
  expect(outcome).not.toHaveProperty('retry');
  expect(send).toHaveBeenCalledTimes(3);
});

it('回执未知不循环，手动重试一次且内容冻结，重复点击合并', async () => {
  const send = mock((url) =>
    url.endsWith('/receipts')
      ? json({ code: 'WL_RECEIPT_UNKNOWN', error: '未知' }, 404)
      : json({}, 502),
  );
  const w = await watchlistsApi(user, controller().signal);
  const data = { ...create, name: String(create.name) };
  const outcome = await w.create(data);
  if (outcome.state !== 'unknown' || !outcome.retry) throw Error('missing retry');
  expect(send).toHaveBeenCalledTimes(3);
  data.name = '改过了';
  const [next] = await Promise.all([outcome.retry(), outcome.retry()]);
  expect(next.state).toBe('unknown');
  expect(next).not.toHaveProperty('retry');
  await outcome.retry();
  expect(send).toHaveBeenCalledTimes(5);
  expect(send.mock.calls[3][1].body).toBe(send.mock.calls[1][1].body);
});

it('截止后只允许查询，换号中止后丢弃迟到的响应', async () => {
  vi.useFakeTimers();
  const c = controller();
  let delayed = false;
  let finish!: (response: Response) => void;
  const send = mock(() =>
    delayed
      ? new Promise<Response>((resolve) => {
          finish = resolve;
        })
      : json({}, 500),
  );
  const w = await watchlistsApi(user, c.signal);
  const pending = await w.create(create);
  if (pending.state !== 'unknown' || !pending.retry) throw Error('missing retry');
  vi.advanceTimersByTime(301000);
  expect((await pending.retry()).state).toBe('unknown');
  expect(send).toHaveBeenCalledTimes(3);
  delayed = true;
  const late = w.query();
  c.abort();
  finish(json(overview));
  await expect(late).rejects.toMatchObject({ name: 'AbortError' });
  expect(() => pending.check()).toThrow();
});

it('过期的读取可单独中止，不影响其他读取和写入，换号仍中止全部', async () => {
  const account = controller();
  const signals: AbortSignal[] = [];
  // 模拟中止后响应仍然晚到，结果同样不能交给页面。
  const waiting: ((r: Response) => void)[] = [];
  mock((_, __, options) => {
    signals.push(options.signal!);
    return new Promise<Response>((resolve) => waiting.push(resolve));
  });
  const w = await watchlistsApi(user, account.signal);
  const old = controller(),
    other = controller();
  const reads = [
    w.query({}, old.signal),
    w.items('a', {}, old.signal),
    w.candidates('a', {}, old.signal),
    w.memberships({ subjectIds: ['x'] }, old.signal),
  ];
  const kept = w.query({}, other.signal);
  const writing = w.create(create);
  old.abort();
  expect(signals.map((s) => s.aborted)).toEqual([true, true, true, true, false, false]);
  waiting.forEach((done) => done(json(overview)));
  for (const read of reads) await expect(read).rejects.toMatchObject({ name: 'AbortError' });
  expect(await kept).toEqual(overview);
  const sent = signals.length;
  await expect(w.query({}, old.signal)).rejects.toMatchObject({ name: 'AbortError' });
  const last = w.query({}, controller().signal);
  account.abort();
  expect(signals.slice(sent).every((s) => s.aborted)).toBe(true);
  waiting.forEach((done) => done(json(overview)));
  for (const result of await Promise.allSettled([writing, last]))
    expect(result).toMatchObject({ status: 'rejected', reason: { name: 'AbortError' } });
});

it('片单专属导出、预检、确认绑定同一文件，确认后不能再次发送', async () => {
  const send = mock((url, b) => {
    if (url.endsWith('/watchlists')) return json(archive);
    if (url.endsWith('/preview')) return json(preview());
    return json({
      scope: 'watchlists',
      localOnly: true,
      pending: 0,
      requestId: b.requestId,
      replayed: false,
      created: 1,
      copied: 0,
      kept: 0,
      unchanged: 0,
      membersAdded: 1,
      membersSkipped: 0,
      subjectsSkipped: 0,
    });
  });
  const w = await watchlistsApi(user, controller().signal);
  const file = await w.exportLists();
  const operation = await w.preview(file);
  file.data.watchlists[0].name = '编辑过了';
  operation.plan.token = 'changed';
  expect((await operation.confirm([])).state).toBe('saved');
  expect(() => operation.confirm([])).toThrow();
  expect(send.mock.calls.slice(1).map(([url]) => url)).toEqual([
    '/api/me/backup/watchlists',
    '/api/me/backup/watchlists/preview',
    '/api/me/backup/watchlists/confirm',
  ]);
  expect(JSON.parse(String(send.mock.calls[3][1].body))).toMatchObject({
    backup: archive,
    token: 'test-plan',
    scope: 'watchlists',
  });
});

it('独立片单禁止夹带个人数据、断链、重复、空字符和异常时间', () => {
  validateArchive(archive);
  const list = archive.data.watchlists[0];
  for (const changes of [
    { notes: [] },
    { subjects: [] },
    { watchlists: [list, list] },
    { watchlists: [{ ...list, name: 'a\0b' }] },
    { watchlists: [{ ...list, createdAt: '2028-01-01T00:00:00Z' }] },
    { watchlists: [{ ...list, subjectIds: ['s1', 's1'] }] },
  ]) {
    expect(() => validateArchive({ ...archive, data: { ...archive.data, ...changes } })).toThrow();
  }
});

it('仅片单缺失时不能确认或改用整份恢复，重新预检必须匹配全部跳过项', async () => {
  const send = mock(() =>
    json({
      ...preview(),
      canConfirm: false,
      token: null,
      expiresAt: null,
      missingSubjects: 1,
      missing: [{ bangumiId: 303, name: '', sourceIds: ['demo_import'] }],
    }),
  );
  const w = await watchlistsApi(user, controller().signal);
  const first = await w.preview(archive);
  expect(() => first.confirm([])).toThrow();
  expect(send).toHaveBeenCalledTimes(2);
  const plan = {
    ...preview(),
    missingSubjects: 1,
    missing: first.plan.missing,
    skipMissing: [303],
  };
  expect(() => assertRestorable(plan, [404])).toThrow();
  expect(() => assertRestorable(plan)).toThrow();
  assertRestorable(plan, [303]);
});

it('整份恢复严格核对内外层期限、令牌、仅站内标记和授权范围', () => {
  const inner = preview();
  if (!inner.canConfirm) throw Error();
  const outer: PersonalPreviewDelta = {
    scope: 'all',
    sync: [],
    syncCount: 0,
    localOnly: true,
    token: inner.token,
    expiresAt: inner.expiresAt,
    canConfirm: true,
    watchlists: inner,
  };
  assertRestorable(outer);
  expect(() => assertRestorable({ ...outer, token: 'bad' })).toThrow();
  expect(() =>
    assertRestorable({ ...outer, expiresAt: new Date(Date.now() + 120000).toISOString() }),
  ).toThrow();
  expect(() => assertRestorable({ ...outer, expiresAt: '2000-01-01T00:00:00Z' })).toThrow();
  expect(() =>
    assertRestorable({ ...outer, localOnly: false } as unknown as PersonalPreviewDelta),
  ).toThrow();
});

it('分包核对最终下载字节、顺序、归属和时间，改动任一份都拒绝', async () => {
  const { owner, exportedAt } = archive;
  const personal = {
    format: 'paper-screen-personal',
    version: 2,
    owner,
    exportedAt,
    data: {
      subjects: [],
      episodes: [],
      notes: [],
      drafts: [],
      revisions: [],
      collections: [],
      progress: [],
      watches: [],
      ratings: [],
    },
  } as const;
  async function info(value: object) {
    const bytes = new TextEncoder().encode(JSON.stringify(value));
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return {
      bytes: bytes.length,
      sha256: Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join(''),
    };
  }
  const pack: SplitExport = {
    format: 'paper-screen-split',
    version: 1,
    omitted: [],
    personal,
    watchlists: archive,
    manifest: {
      owner,
      exportedAt,
      files: [
        { kind: 'personal', ...(await info(personal)) },
        { kind: 'watchlists', ...(await info(archive)) },
      ],
    },
  };
  const bytes = await verifySplit(pack, owner);
  expect(await bytes.watchlists.text()).toBe(JSON.stringify(archive));
  expect(await bytes.personal.text()).toBe(JSON.stringify(personal));
  await expect(verifySplit(pack, 'other')).rejects.toThrow();
  const changed = structuredClone(pack);
  changed.watchlists.data.subjects[0].bangumi_id = 304;
  await expect(verifySplit(changed, owner)).rejects.toThrow();
  await expect(
    verifySplit({ ...pack, personal: { ...personal, exportedAt: '2024-01-01T00:00:00Z' } }, owner),
  ).rejects.toThrow();
  await expect(
    verifySplit(
      { ...pack, personal: { ...personal, data: { ...personal.data, extra: true } } },
      owner,
    ),
  ).rejects.toThrow();
});

function mixed(): PersonalV3 {
  return {
    format: 'paper-screen-personal',
    version: 3,
    owner: archive.owner,
    exportedAt: archive.exportedAt,
    data: {
      subjects: [
        { id: 'extra', bangumi_id: 303, name: '雨天散步', name_cn: '', air_date: null, nsfw: 0 },
        { id: 'private', bangumi_id: 302, name: '仅笔记', name_cn: '', air_date: null, nsfw: 0 },
      ],
      watchlists: archive.data.watchlists.map((w) => ({ ...w, subjectIds: ['extra'] })),
      notes: [{ subject_id: 'private', body: '私人记录' }],
      episodes: [],
      collections: [],
      ratings: [],
      progress: [],
      revisions: [],
      drafts: [],
      watches: [],
    },
  };
}
it('从 v3 提取独立片单不泄漏笔记，拒绝断链和重复编号', () => {
  const file = mixed();
  expect(extractWatchlists(file)).toEqual(archive);
  file.data.subjects[1].bangumi_id = 303;
  expect(() => extractWatchlists(file)).toThrow();
  file.data.subjects.pop();
  file.data.watchlists[0].subjectIds = ['other'];
  expect(() => extractWatchlists(file)).toThrow();
});
it('整份 v3 预检和确认使用同一份快照，响应丢失仅查原号，拒绝重复确认', async () => {
  const lists = preview(),
    file = mixed();
  const sent: string[] = [];
  mock((url, b) => {
    sent.push(url);
    if (url.endsWith('split=1')) return json(file);
    if (b.dryRun) return json({ ...lists, scope: 'all', watchlists: lists, notes: 1 });
    if (url.endsWith('/receipts'))
      return json({
        requestId: b.requestId,
        replayed: true,
        scope: 'all',
        localOnly: true,
        pending: 0,
        notes: 1,
        kept: 0,
        replaced: 0,
        watchlists: {
          created: 1,
          copied: 0,
          kept: 0,
          unchanged: 0,
          membersAdded: 1,
          membersSkipped: 0,
          subjectsSkipped: 0,
        },
      });
    expect(b.token).toBe(lists.token);
    expect(b.backup.data.notes).toHaveLength(1);
    throw Error('lost');
  });
  const w = await watchlistsApi(user, controller().signal);
  expect(await w.exportPersonal()).toEqual({ format: file.format, file });
  const job = await w.previewPersonal(file, 'all');
  file.data.notes = [];
  job.plan.token = 'changed';
  expect(await job.confirm('', [])).toMatchObject({
    state: 'saved',
    result: { replayed: true, scope: 'all' },
  });
  expect(() => job.confirm('', [])).toThrow();
  expect(sent).toEqual([
    '/api/me/backup?split=1',
    '/api/me/backup/restore',
    '/api/me/backup/restore',
    path + '/receipts',
  ]);
});
it('拒绝错配预检，关闭片单仍能仅个人预检，暂停冲突不能覆盖', async () => {
  const lists = preview();
  mock(() => json({ ...lists, scope: 'all', token: 'wrong', notes: 1, watchlists: lists }));
  const w = await watchlistsApi(user, controller().signal);
  await expect(w.previewPersonal(mixed(), 'all')).rejects.toThrow();
  mock(
    (_url, b) =>
      b.dryRun
        ? json({
            ...lists,
            scope: 'personal',
            notes: 1,
            conflicts: [{ dailyPending: true, dailyPaused: true }],
          })
        : json({
            requestId: b.requestId,
            scope: 'personal',
            localOnly: true,
            pending: 0,
            notes: 1,
            kept: 1,
            replaced: 0,
            replayed: false,
          }),
    { ...capabilities, mode: 'off', canExport: false, canRestore: false },
  );
  const off = await watchlistsApi(user, controller().signal);
  await expect(off.previewPersonal(mixed(), 'all')).rejects.toThrow();
  const job = await off.previewPersonal(mixed(), 'personal');
  expect(() => job.confirm('1')).toThrow();
  expect(await job.confirm('0')).toMatchObject({ state: 'saved', result: { scope: 'personal' } });
});

it('分片确认明确被拒释放一次，结果未知保留原分片供同号重试', async () => {
  const lists = preview();
  const cancelled: string[] = [];
  let refused = true;
  const file = mixed();
  const images = 'a'.repeat(8 * 1024 * 1024);
  Object.assign(file.data, {
    companionBatches: [
      { note_id: 'aa', images },
      { note_id: 'bb', images },
    ],
  });
  mock((url, b) => {
    if (url.endsWith('/parts')) {
      if (b.cancel) {
        cancelled.push(b.upload);
        return json({});
      }
      return json({ upload: refused ? 'upload_a' : 'upload_b', next: b.start + b.batches.length });
    }
    if (b.dryRun) return json({ ...lists, scope: 'all', watchlists: lists, notes: 1 });
    if (refused) return json({ code: 'WL_PLAN_STALE', error: '请重新预检' }, 409);
    throw Error('lost');
  });
  const w = await watchlistsApi(user, controller().signal);
  const first = await w.previewPersonal(file, 'all');
  expect((await first.confirm('', [])).state).toBe('rejected');
  await first.cancel();
  expect(cancelled).toEqual(['upload_a']);
  refused = false;
  const second = await w.previewPersonal(file, 'all');
  const result = await second.confirm('', []);
  expect(result.state).toBe('unknown');
  await second.cancel();
  expect(cancelled).toEqual(['upload_a']);
});
