import { expect, test } from 'vitest';
import { currentPage, feedbackPayload } from './messages';
test('反馈只附路径，关闭附带信息时不发送页面或版本', () => {
  const page = currentPage('#/catalog?q=private');
  expect(page).toBe('/catalog');
  expect(currentPage('#/auth/email?token=secret')).toBe('/auth/email');
  expect(feedbackPayload('bug', 'test', false, page, 'v1.0.0')).toEqual({
    kind: 'bug',
    body: 'test',
    includeContext: false,
  });
  expect(feedbackPayload('bug', 'test', true, page, 'v1.0.0')).toMatchObject({
    page,
    appVersion: 'v1.0.0',
  });
});
