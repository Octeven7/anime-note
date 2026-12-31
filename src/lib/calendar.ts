const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const DAY = 86400000;
const TOKYO = 'Asia/Tokyo';

export interface Season {
  year: number;
  quarter: number;
}
export type LocalTime = { date: string; day: number; time: string };

const clocks = new Map<string, Intl.DateTimeFormat>();
/** 把真实时刻换成某个时区的日期、星期（周一为 0）和时分。夏令时由系统按当天计算。 */
export function localTime(at: string | number, zone: string): LocalTime | null {
  const ms = typeof at === 'string' ? Date.parse(at) : at;
  if (!Number.isFinite(ms)) return null;
  let clock = clocks.get(zone);
  if (!clock) {
    clock = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    clocks.set(zone, clock);
  }
  const p: Record<string, string> = {};
  for (const { type, value } of clock.formatToParts(ms)) p[type] = value;
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    day: weekdays.indexOf(p.weekday),
    time: `${p.hour}:${p.minute}`,
  };
}

/** 当前季度按东京日期算，和服务端一致，不看浏览器所在时区。 */
export function currentSeason(now = Date.now()): Season {
  const [year, month] = localTime(now, TOKYO)!.date.split('-').map(Number);
  return { year, quarter: Math.ceil(month / 3) };
}
/** 某个时区下一次零点。换夏令时那天可能差一小时，到时再算一次即可。 */
export function nextMidnight(zone: string, now: number) {
  const [hour, minute] = localTime(now, zone)!.time.split(':').map(Number);
  return now + DAY - (hour * 60 + minute) * 60000 - (now % 60000);
}

export function slotInZone(weekday: number, time: string | null, zone: string, now = new Date()) {
  if (!time) return { day: weekday - 1, time: null };
  const p = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    weekday: 'short',
  }).formatToParts(now);
  const value = (name: string) => p.find((i) => i.type === name)!.value;
  const today = weekdays.indexOf(value('weekday'));
  const [hour, minute] = time.split(':').map(Number);
  const date = new Date(
    Date.UTC(
      Number(value('year')),
      Number(value('month')) - 1,
      Number(value('day')) - today + (weekday - 1),
      hour - 9,
      minute,
    ),
  );
  const local = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  return {
    day: weekdays.indexOf(local.find((i) => i.type === 'weekday')!.value),
    time: `${local.find((i) => i.type === 'hour')!.value}:${local.find((i) => i.type === 'minute')!.value}`,
  };
}
