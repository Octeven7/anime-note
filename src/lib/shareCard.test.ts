import { describe, expect, it } from 'vitest';
import { plainText, shareFileName, wrapText } from './shareCard';

const measure = (text: string) => Array.from(text).length;

describe('share card text helpers', () => {
  it('wraps CJK text by character and keeps paragraphs', () => {
    expect(wrapText(measure, '一二三四五六七\n八九', 3, 10)).toEqual([
      '一二三',
      '四五六',
      '七',
      '八九',
    ]);
  });
  it('adds an ellipsis when lines overflow', () => {
    const lines = wrapText(measure, '一二三四五六七八九十', 4, 2);
    expect(lines).toHaveLength(2);
    expect(lines[1].endsWith('……')).toBe(true);
    expect(measure(lines[1])).toBeLessThanOrEqual(4);
  });
  it('strips common markdown marks', () => {
    expect(plainText('# 标题\n> 引用 **加粗** [链接](https://x) ![图](a.png)\n- 列表')).toBe(
      '标题\n引用 加粗 链接 \n列表',
    );
  });
  it('builds a safe file name', () => {
    expect(
      shareFileName({
        kind: 'episode',
        siteName: '团子手记',
        siteUrl: 'https://example.test',
        subject: { id: 's', title: 'A/B: C', posterPath: null },
        episodeNumber: 3,
        episodeTitle: '',
        feeling: null,
        hasText: false,
        spoiler: false,
        spoilerUnknown: false,
      }),
    ).toBe('团子手记-A_B_ C-第3话.png');
  });
});
