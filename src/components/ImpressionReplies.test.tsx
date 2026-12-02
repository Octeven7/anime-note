import { it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ApiError } from '../lib/api';
import {
  ImpressionReplies,
  canDeleteReply,
  isUnavailable,
  replyLength,
  repliesUrl,
} from './ImpressionReplies';

it('只有主动展开剧透后才带 includeSpoilers', () => {
  expect(repliesUrl('note-1', 1, false)).toBe('/api/impressions/note-1/replies?page=1');
  expect(repliesUrl('note-1', 2, true)).toBe(
    '/api/impressions/note-1/replies?page=2&includeSpoilers=true',
  );
});

it('回复字数按字符计并去掉首尾空白，与后端 2000 字上限一致', () => {
  expect(replyLength('  好看  ')).toBe(2);
  expect(replyLength('😀😀')).toBe(2);
  expect(replyLength('   ')).toBe(0);
});

it('回复者本人或感想作者可以删除，访客和其他人不行', () => {
  const reply = { authorId: 'b' };
  expect(canDeleteReply(reply, 'b', 'a')).toBe(true);
  expect(canDeleteReply(reply, 'a', 'a')).toBe(true);
  expect(canDeleteReply(reply, 'c', 'a')).toBe(false);
  expect(canDeleteReply(reply, null, 'a')).toBe(false);
});

it('感想撤回、无权访问或社区关闭时收起回复，其他错误只提示', () => {
  expect(isUnavailable(new ApiError(404, '不存在', 'NOT_FOUND'))).toBe(true);
  expect(isUnavailable(new ApiError(403, '已关闭', 'FEATURE_DISABLED'))).toBe(true);
  expect(isUnavailable(new ApiError(403, '无权', 'FORBIDDEN'))).toBe(true);
  expect(isUnavailable(new ApiError(400, '太长', 'VALIDATION_ERROR'))).toBe(false);
  expect(isUnavailable(new Error('网络'))).toBe(false);
});

it('未登录时只能阅读，发言入口引导登录', () => {
  const html = renderToStaticMarkup(
    <ImpressionReplies
      noteId="note-1"
      noteAuthorId="a"
      includeSpoilers={false}
      onChanged={() => {}}
      onUnavailable={() => {}}
    />,
  );
  expect(html).toContain('href="#/login"');
  expect(html).not.toContain('<textarea');
});
