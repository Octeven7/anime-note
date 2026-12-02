import { it, expect } from 'vitest';
import { scheduleFollowTarget } from './Schedule';

it('放送表「在追」开关：未追时加入在追，再点一次退回点击前的状态', () => {
  expect(scheduleFollowTarget(null, undefined)).toBe('doing');
  expect(scheduleFollowTarget('doing', null)).toBeNull();
  expect(scheduleFollowTarget('wish', undefined)).toBe('doing');
  expect(scheduleFollowTarget('doing', 'wish')).toBe('wish');
  // 进入页面前就已在追的作品，再点一次取消收藏
  expect(scheduleFollowTarget('doing', undefined)).toBeNull();
});
