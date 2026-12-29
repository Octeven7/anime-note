import { describe, expect, it } from 'vitest';
import { adminHealth, healthSummary, shortTime, type HealthInput } from './adminHealth';

const at = (time: string) => Date.parse(`2026-12-24T${time}+08:00`);
const full = (total: number) => ({ ok: total, total });
const calm: HealthInput = {
  now: at('22:40:00'),
  rates: { since: at('00:00:00'), read: full(10), write: full(5), watched: full(0) },
  syncQueues: { collections: 0, writes: 0, progress: 0 },
  watched: 0,
  failed: 0,
  catalogErrors: [],
};
const rows = (change: Partial<HealthInput>) => {
  const [site, bangumi, catalog] = adminHealth({ ...calm, ...change });
  return { site, bangumi, catalog };
};

describe('管理后台运行状况', () => {
  it('没有异常时三项都正常', () => {
    expect(adminHealth(calm).map((x) => [x.level, x.label])).toEqual([
      ['ok', '正常'],
      ['ok', '正常'],
      ['ok', '正常'],
    ]);
  });

  it('进度失败后队列已空时不当成故障，仍写明失败次数和原因', () => {
    const { bangumi } = rows({
      rates: {
        ...calm.rates!,
        watched: { ok: 6, total: 10, lastFailure: { status: 0, at: at('22:33:24') } },
        rating: full(1),
      },
    });
    expect(bangumi).toMatchObject({
      level: 'ok',
      label: '没有积压',
      text: '观看进度 10 次，成功 6 次；评分 1 次，全部成功。',
    });
    expect(bangumi.notes).toContain('最近一次失败是 22:33 的观看进度，连不上 Bangumi。');
  });

  it('排队、停止重试和可能被丢弃的失败分别提示', () => {
    expect(rows({ syncQueues: { collections: 1, writes: 1, progress: 2 } }).bangumi).toMatchObject({
      level: 'wait',
      label: '排队中',
    });
    expect(rows({ watched: 3 }).bangumi).toMatchObject({ level: 'bad', label: '有进度卡住' });
    expect(rows({ rates: { ...calm.rates!, review: { ok: 0, total: 1 } } }).bangumi).toMatchObject({
      level: 'bad',
      label: '失败偏多',
    });
  });

  it('读取和保存任一低于 95% 就提醒，恰好 95% 不提醒', () => {
    const write = (ok: number) =>
      rows({ rates: { ...calm.rates!, read: full(5000), write: { ok, total: 100 } } }).site.level;
    expect(write(95)).toBe('ok');
    expect(write(94)).toBe('bad');
  });

  it('出过程序错误就提醒，写明次数和时间，重启后也不自相矛盾', () => {
    const failures = { total: 9, crashed: 2, crashedAt: at('00:05:00') - 3600000, groups: [] };
    const idle = { ...calm.rates!, read: full(0), write: full(0) };
    const { site } = rows({ failures, rates: idle });
    expect(site).toMatchObject({ level: 'bad', label: '有程序出错' });
    expect(site.notes).toEqual(['最近 24 小时程序出错 2 次，最近一次 12 月 23 日 23:05。']);
    expect(rows({ failures: { ...failures, crashed: 0, crashedAt: null } }).site.level).toBe('ok');
  });

  it('暂停只说明何时继续，长期失败的番剧单独点名', () => {
    const recent = { subject: 1, attempts: 19, retry: at('22:44:33'), reason: '连接失败' };
    const paused = rows({ cooldown: at('23:59:51'), failed: 1, catalogErrors: [recent] }).catalog;
    expect(paused).toMatchObject({ level: 'wait', label: '暂停中' });
    expect(paused.text).toContain('23:59 后自动继续');
    const stuck = rows({
      failed: 2,
      catalogErrors: [recent, { ...recent, subject: 168103, attempts: 959 }],
    }).catalog;
    expect(stuck.level).toBe('bad');
    expect(stuck.notes.join()).toContain('#168103 已连续失败 959 次');
    expect(stuck.notes.join()).not.toContain('#1 ');
  });

  it('重定向和下架的条目只需留意，次数再多也不算卡住', () => {
    const gone = {
      subject: 168103,
      attempts: 980,
      retry: at('22:44:33'),
      reason: '上游条目已重定向，保留原资料',
      parked: 1,
    };
    const only = rows({ failed: 1, catalogParked: 1, catalogErrors: [gone] }).catalog;
    expect(only).toMatchObject({ level: 'wait', label: '有条目失效', text: '其余番剧更新正常。' });
    expect(only.notes.join()).not.toContain('980');
    const both = rows({
      failed: 2,
      catalogParked: 1,
      catalogErrors: [{ ...gone, subject: 7, attempts: 30, parked: 0 }, gone],
    }).catalog;
    expect(both).toMatchObject({ level: 'bad', text: '1 部番剧没更新成功，会自动重试。' });
    expect(both.notes.join()).toContain('#7 已连续失败 30 次');
  });

  it('第一行先说要处理的，只有留意项时不说没事', () => {
    const summary = (change: Partial<HealthInput>) =>
      healthSummary(adminHealth({ ...calm, ...change }));
    expect(summary({})).toBe('目前不用处理');
    expect(summary({ failed: 1 })).toBe('不用马上处理，可以留意：番剧资料更新');
    expect(summary({ failed: 1, watched: 2 })).toBe('需要看看：用户记录同步到 Bangumi');
  });

  it('时间按北京时间显示，跨日补日期', () => {
    expect(shortTime(at('23:59:59'), calm.now)).toBe('23:59');
    expect(shortTime(at('23:59:59') + 1000, calm.now)).toBe('12 月 25 日 00:00');
  });
});
