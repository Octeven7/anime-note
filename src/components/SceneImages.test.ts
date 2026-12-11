import { describe, expect, it } from 'vitest';
import { arrangeShots } from './SceneImages';

describe('arrangeShots', () => {
  const image = (n: number) => `data:image/jpeg;base64,${n}`;
  it('follows draft scene order, uses the edited time and skips scenes without images', () => {
    const scenes = [
      { sceneId: 'b', time: '02:30', text: '改过时间' },
      { sceneId: 'none', time: '12:34', text: '纯时间点' },
      { time: '13:00', text: '没有 ID' },
      { sceneId: 'a', time: '21:50', text: '' },
    ];
    const items = [
      { sceneId: 'a', time: '21:50', image: image(1) },
      { sceneId: 'b', time: '02:05', image: image(2) },
      { sceneId: 'gone', time: '05:00', image: image(3) },
    ];
    expect(arrangeShots(scenes, items)).toEqual([
      { sceneId: 'b', time: '02:30', text: '改过时间', image: image(2) },
      { sceneId: 'a', time: '21:50', text: '', image: image(1) },
    ]);
  });
  it('falls back to the capture time when the scene time is empty', () => {
    expect(
      arrangeShots(
        [{ sceneId: 'a', time: '', text: 'x' }],
        [{ sceneId: 'a', time: '01:00', image: image(1) }],
      )[0].time,
    ).toBe('01:00');
  });
});
