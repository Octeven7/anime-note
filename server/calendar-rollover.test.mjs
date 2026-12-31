import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openDatabase } from './database.mjs';
import { calendarService } from './calendar.mjs';
import { annualStats, LOCAL_USER_ID } from './personal.mjs';

const tokyoNewYear = Date.parse('2026-12-31T15:00:00Z');
const hour = 3600_000;
function setup(t, calendar) {
  t.mock.timers.enable({ apis: ['Date'], now: tokyoNewYear - 1 });
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const service = calendarService(db, { calendar });
  return {
    db,
    get: () => service(new URLSearchParams()),
    at: (ms) => t.mock.timers.setTime(tokyoNewYear + ms),
  };
}
const week = (id, air_date) => [
  { weekday: { id: 5 }, items: [{ id, type: 2, name: 'show ' + id, air_date }] },
];
const autumn = week(11, '2026-10-02');
const winter = week(12, '2027-01-01');

test('东京换季与北京统计归年分别在当地零点切换，默认年份无需重启', async (t) => {
  const { db, at, get } = setup(t, async () => (Date.now() < tokyoNewYear ? autumn : winter));
  const year = () => annualStats(db, LOCAL_USER_ID, new URLSearchParams()).year;
  const old = await get();
  assert.deepEqual([old.year, old.quarter, year()], [2026, 4, 2026]);
  at(0);
  const fresh = await get();
  assert.deepEqual([fresh.year, fresh.quarter, year()], [2027, 1, 2026]);
  assert.equal(fresh.items[0].bangumiId, 12);
  at(hour - 1);
  assert.equal(year(), 2026);
  at(hour);
  assert.equal(year(), 2027);
});

test('换季前的迟到请求不能挡住新季并发读取或覆盖已更新的周表', async (t) => {
  const slow = Promise.withResolvers();
  let calls = 0;
  const { get, at } = setup(t, async () => (++calls === 1 ? slow.promise : winter));
  const previous = get();
  at(0);
  const concurrent = Promise.all([get(), get()]);
  slow.resolve(autumn);
  const results = await concurrent;
  await previous;
  assert.equal(calls, 2);
  for (const r of [...results, await get()]) {
    assert.equal(r.quarter, 1);
    assert.deepEqual(
      r.items.map((x) => x.bangumiId),
      [12],
    );
    assert.equal(r.warning, null);
  }
});

test('旧季失败退避不阻塞新季首访，同季失败仍限频', async (t) => {
  let calls = 0;
  const { get, at } = setup(t, async () => {
    if (++calls === 1) throw Error('offline');
    return winter;
  });
  assert.ok((await get()).warning);
  await get();
  assert.equal(calls, 1);
  at(0);
  assert.equal((await get()).mode, 'calendar');
  assert.equal(calls, 2);
});

test('换季后上游仍为旧表时一小时复查，失败退避，重启复用缓存，更新后恢复日缓存', async (t) => {
  let calls = 0;
  const calendar = async () => {
    calls++;
    if (calls === 2) throw Error('offline');
    return calls === 1 ? autumn : winter;
  };
  const { get, at, db } = setup(t, calendar);
  at(0);
  assert.match((await get()).warning ?? '', /上季/);
  const restart = calendarService(db, { calendar });
  const read = () => restart(new URLSearchParams());
  at(hour - 1);
  await read();
  assert.equal(calls, 1);
  at(hour);
  const stale = await read();
  assert.match(stale.warning ?? '', /暂不可用/);
  at(hour + 899999);
  await read();
  assert.equal(calls, 2);
  at(hour + 900000);
  const [fresh] = await Promise.all([read(), read()]);
  assert.equal(fresh.warning, null);
  assert.equal(fresh.items[0].bangumiId, 12);
  at(4 * hour);
  await read();
  assert.equal(calls, 3);
});
