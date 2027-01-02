import { useEffect, useRef } from 'react';
import { useAccount } from '../components/Account';

/**
 * 本次打开网站期间读到过的番剧列表。切页再回来时先摆出上次的海报，同时照常重读，读到就整份换掉。
 * 只在内存里，按账号分开，换号或退出后全部丢弃。
 * 状态、进度这类个人内容可能已经变了，页面要用 is-held 把它们先藏着，等新内容到了再露出来。
 */
const LIMIT = 40;
/** status 只有书架列表才有：这一份是按哪个收藏状态筛的，空串表示全部。 */
const lists = new Map<string, { value: unknown; status?: string }>();
let owner = '';
function claim(who: string) {
  if (owner === who) return;
  lists.clear();
  owner = who;
}

/** 记下刚读到的 fresh，并返回这一处上次读到的内容。view 相同才算同一处。 */
export function useSeen<T>(view: string, fresh: T | null, status?: string): T | null {
  const { accountId, generation } = useAccount();
  const who = `${accountId ?? ''}:${generation}`;
  const got = useRef({ fresh, view, status, generation });
  if (got.current.fresh !== fresh) got.current = { fresh, view, status, generation };
  useEffect(() => {
    claim(who);
    const from = got.current;
    // 第 0 代是登录状态还没确认时读的，确认后仍属于同一个人；其余换了代就不能再记。
    if (!fresh || (from.generation !== 0 && from.generation !== generation)) return;
    lists.delete(from.view);
    lists.set(from.view, { value: fresh, status: from.status });
    if (lists.size > LIMIT) lists.delete(lists.keys().next().value!);
  }, [fresh, who]);
  return owner === who ? ((lists.get(view)?.value as T | undefined) ?? null) : null;
}

/** 刚改过收藏状态的番，从已经不该有它的书架里拿掉，回去时不会先闪一下旧位置。 */
export function moveSeen(id: string, status: string | null) {
  for (const [view, kept] of lists) {
    if (kept.status === undefined) continue;
    const page = kept.value as { items: { id: string }[] };
    if (kept.status === '' ? status : kept.status === status) {
      // 原来是空的，现在至少有这一部，旧结果不能再用。
      if (!page.items.length) lists.delete(view);
    } else if (page.items.some((x) => x.id === id))
      kept.value = { ...page, items: page.items.filter((x) => x.id !== id) };
  }
}
