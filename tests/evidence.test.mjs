import test from 'node:test';
import assert from 'node:assert/strict';
import { checkFrames } from './frame-proof.mjs';
import { validateScript, scripts } from '../scripts/script-results.mjs';

test('恢复负对照 · 图片集合和文字相同，截帧互换、时间错位或跨集都必须失败', () => {
  const batch = {
    subjectId: 'show',
    episodeId: 'ep',
    rows: [
      { seconds: 1, text: '甲', image: 'A' },
      { seconds: 2, text: '乙', image: 'B' },
    ],
  };
  const scenes = batch.rows.map((r, i) => ({
    text: r.text,
    time: '00:0' + r.seconds,
    sceneId: 'frame' + i,
  }));
  const note = {
    subjectId: 'show',
    episodeId: 'ep',
    draft: { scenes, visibility: 'private', body: '' },
  };
  const images = scenes.map(({ time, sceneId }, i) => ({
    time,
    sceneId,
    image: batch.rows[i].image,
  }));
  checkFrames(batch, note, images);
  for (const change of [
    (n, i) => {
      [i[0].image, i[1].image] = [i[1].image, i[0].image];
    },
    (n, i) => {
      i[0].sceneId = i[1].sceneId;
    },
    (n, i) => {
      i[0].time = '00:02';
    },
    (n) => {
      n.episodeId = 'other';
    },
    (n) => {
      n.draft.scenes.reverse();
    },
    (n) => {
      n.draft.scenes[0].text = '不同';
    },
  ]) {
    const [n, i] = structuredClone([note, images]);
    change(n, i);
    assert.throws(() => checkFrames(batch, n, i));
  }
});
test('脚本报告负对照 · 脚本成功退出但漏端、重复、错名或子检查失败均被拒绝', () => {
  assert.equal(Object.keys(scripts).length, 4);
  for (const [file, names] of Object.entries(scripts)) {
    const checks = names.map((name) => ({ file, name, status: 'pass' }));
    assert.ok(checks.length >= 2);
    validateScript(file, checks);
    for (const changed of [
      [],
      checks.slice(1),
      [...checks, checks[0]],
      checks.map((c, i) => (i ? c : { ...c, status: 'fail' })),
      checks.map((c, i) => (i ? c : { ...c, name: 'unknown' })),
    ])
      assert.throws(() => validateScript(file, changed));
  }
});
