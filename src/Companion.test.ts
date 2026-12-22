import { expect, it } from 'vitest';
import { companionReturnPath, recallImages, rememberImages } from './Companion';

it('陪看登录仅返回原单集的批次或手记', () => {
  const back = (path: string) =>
    companionReturnPath(new URLSearchParams({ companionReturn: path }).toString());
  const route = '/subject/subject_a1-b2?';
  for (const tail of ['watchBatch=3a10215b-2fb4-42ad-a482-41073bd61c15', 'note=note_a1-b2'])
    expect(back(route + tail)).toBe(route + tail);
  for (const path of [
    '//example.com',
    '/library',
    route + 'note=note_a&extra=1',
    route + 'watchBatch=x',
  ])
    expect(back(path)).toBeNull();
  expect(companionReturnPath('next=email')).toBeNull();
  const pair = 'a'.repeat(64);
  expect(companionReturnPath('desktopPair=' + pair)).toBe('/desktop?pair=' + pair);
  expect(companionReturnPath('desktopPair=' + pair + '%2Fbad')).toBeNull();
});

it('截图只在同一账号的本页会话里复用，最多留四篇', () => {
  const shot = [{ time: '00:01', image: 'x', sceneId: 's' }];
  for (let i = 0; i < 5; i++) rememberImages('a', 'note_' + i, shot);
  expect(recallImages('a', 'note_0')).toBeUndefined();
  expect(recallImages('a', 'note_4')).toBe(shot);
  expect(recallImages('b', 'note_4')).toBeUndefined();
});
