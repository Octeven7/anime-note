import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
const parse = runInNewContext(
  readFileSync(new URL('filename.js', import.meta.url), 'utf8') + ';parseFilename',
);
for (const [file, title, ep, season = ''] of [
  ['【10月】测试！ 09【TV放送版】.mp4', '测试!', '9'],
  ['[字幕组] 星光 - 03v2 [1080p][简繁].mkv', '星光', '3'],
  ['[字幕组][星光][09][1080p].mkv', '星光', '9'],
  ['Night.S02E04.1080p.WEB-DL.mkv', 'Night', '4', '2'],
  ['春日 第12话 标题.mp4', '春日', '12'],
  ['86 - 02 [720p].mkv', '86', '2'],
  ['电影 2026 [1080p].mkv', '电影 2026', ''],
  ['星光 EP09.mp4', '星光', '9'],
])
  test(file, () => {
    const result = parse(file, 'key');
    assert.deepEqual([result.title, result.episode, result.season], [title, ep, season]);
  });
