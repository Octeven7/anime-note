import { describe, expect, it } from 'vitest';
import { currentSeason, localTime, nextMidnight } from './calendar';

const at = (value: string) => Date.parse(value);
describe('跨年和换日', () => {
  it('当前季度按东京日期算，北京还没跨年时已经是新一季', () => {
    expect(currentSeason(at('2026-12-31T14:59:59Z'))).toEqual({ year: 2026, quarter: 4 });
    expect(currentSeason(at('2026-12-31T15:00:00Z'))).toEqual({ year: 2027, quarter: 1 });
    expect(currentSeason(at('2027-03-31T15:00:00Z'))).toEqual({ year: 2027, quarter: 2 });
  });
  it('同一时刻在各时区分属两年', () => {
    const moment = at('2026-12-31T15:30:00Z');
    expect(localTime(moment, 'Asia/Tokyo')).toEqual({ date: '2027-01-01', day: 4, time: '00:30' });
    expect(localTime(moment, 'Asia/Shanghai')).toEqual({
      date: '2026-12-31',
      day: 3,
      time: '23:30',
    });
    expect(localTime(moment, 'America/Chicago')!.date).toBe('2026-12-31');
  });
  it('下一次零点落在该时区的次日，刚好零点时取再下一天', () => {
    const next = (zone: string, now: string) => new Date(nextMidnight(zone, at(now))).toISOString();
    expect(next('Asia/Shanghai', '2026-12-31T15:59:59Z')).toBe('2026-12-31T16:00:00.000Z');
    expect(next('Asia/Shanghai', '2026-12-31T16:00:00Z')).toBe('2027-01-01T16:00:00.000Z');
    expect(next('Asia/Tokyo', '2026-12-31T14:59:30Z')).toBe('2026-12-31T15:00:00.000Z');
    expect(next('UTC', '2027-02-28T23:10:00Z')).toBe('2027-03-01T00:00:00.000Z');
  });
});
