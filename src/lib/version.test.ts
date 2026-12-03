import { expect, test } from 'vitest';
import { formatVersion } from './version';

test('版本号统一为 vx.x.x', () => {
  expect(formatVersion('0.2.1')).toBe('v0.2.1');
  expect(formatVersion('v1.10.0')).toBe('v1.10.0');
  expect(formatVersion('V2.0.3')).toBe('v2.0.3');
  expect(formatVersion(' 0.2.1 ')).toBe('v0.2.1');
});

test('不符合三段格式时不显示', () => {
  expect(formatVersion('0.2')).toBe('');
  expect(formatVersion('0.2.1-beta')).toBe('');
  expect(formatVersion(undefined)).toBe('');
});
