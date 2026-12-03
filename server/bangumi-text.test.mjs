import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bangumiText } from './bangumi-text.mjs';

test('formats a Bangumi comment without changing code or dropping link destinations', () => {
  assert.equal(
    bangumiText('# **结尾**\n\n<u>演出</u>与||剧透||\n\n- [资料](https://example.com)\n- `a || b`'),
    '结尾\n\n演出与剧透\n\n• 资料（https://example.com）\n• a || b',
  );
});
