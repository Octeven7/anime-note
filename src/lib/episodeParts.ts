/** 超过这么多话就分段，每段也是这么多话 */
export const PART_SIZE = 100;

export interface EpisodePart<T> {
  index: number;
  /** 1–100 */
  label: string;
  episodes: T[];
}

/** 100 话以内不分段，返回一整段。 */
export function episodeParts<T extends { sort: number }>(episodes: T[]): EpisodePart<T>[] {
  const parts: EpisodePart<T>[] = [];
  for (let i = 0; i < episodes.length; i += PART_SIZE) {
    const list = episodes.slice(i, i + PART_SIZE);
    const from = list[0].sort,
      to = list[list.length - 1].sort;
    parts.push({
      index: parts.length,
      label: from === to ? `${from}` : `${from}–${to}`,
      episodes: list,
    });
  }
  return parts;
}

/** 正在看的那段：下一话在哪段就是哪段，全看完时是最后一段。 */
export function currentPart(parts: EpisodePart<{ id: string }>[], nextId?: string) {
  const at = parts.findIndex((p) => p.episodes.some((ep) => ep.id === nextId));
  return at < 0 ? Math.max(0, parts.length - 1) : at;
}

export interface PartsState {
  current: number;
  watched: number;
  /** 用户点过或因进度前进而保留的段，没记录的按默认 */
  open: Record<number, boolean>;
}

/**
 * 进度变化后哪些段展开。默认只展开正在看的那段。
 * 看完一段进到下一段时，刚才那段保持展开，用户正在看的格子不会突然收走。
 * 资料刚加载好时（之前一话都没看）只换到正确的段，不保留第一段。
 */
export function followProgress(
  state: PartsState,
  now: Pick<PartsState, 'current' | 'watched'>,
): PartsState {
  if (state.current === now.current && state.watched === now.watched) return state;
  const keep = state.current !== now.current && state.watched > 0;
  return {
    ...now,
    open: keep ? { [state.current]: true, ...state.open } : state.open,
  };
}
export const isOpen = (state: PartsState, index: number) =>
  state.open[index] ?? index === state.current;
