import { useEffect, useState } from 'react';
import { localTime, nextMidnight } from './calendar';

const HOUR = 3600000;
/**
 * 页面一直开着时，在所列时区跨过零点后重画，返回最近一次换日时的时刻。
 * 电脑睡眠或标签页在后台时计时不准，回到前台再核对一次。没有换日就不重画。
 */
export function useNow(...zones: string[]) {
  const [now, setNow] = useState(Date.now);
  const list = zones.join();
  useEffect(() => {
    const names = list.split(',');
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      const at = Date.now();
      setNow((old) =>
        names.some((zone) => localTime(old, zone)!.date !== localTime(at, zone)!.date) ? at : old,
      );
      clearTimeout(timer);
      const wait = Math.min(...names.map((zone) => nextMidnight(zone, at))) - at;
      timer = setTimeout(check, Math.min(wait + 1000, HOUR));
    };
    const wake = () => {
      if (!document.hidden) check();
    };
    check();
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('focus', wake);
    window.addEventListener('pageshow', wake);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('focus', wake);
      window.removeEventListener('pageshow', wake);
    };
  }, [list]);
  return now;
}

/** 年度统计按北京时间划分年份，和服务端一致。 */
export function useStatsYear() {
  const now = useNow('Asia/Shanghai');
  return Number(localTime(now, 'Asia/Shanghai')!.date.slice(0, 4));
}
