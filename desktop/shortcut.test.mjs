import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('app.js', import.meta.url), 'utf8');
const env = {};
vm.runInNewContext(
  source.slice(
    source.indexOf('function readShortcut('),
    source.indexOf('function startListening('),
  ),
  env,
);
const press = (code, held = '', keyCode = 229) => ({
  ...env.readShortcut({
    code,
    keyCode,
    altKey: held.includes('a'),
    ctrlKey: held.includes('c'),
    shiftKey: held.includes('s'),
  }),
});

test('改键不受中文输入法影响，每次按键都有结果', () => {
  // 输入法开着时 keyCode 是 229，仍要得到真正的键码。
  assert.deepEqual(press('KeyK', 'ca'), { mods: 3, code: 75 });
  assert.deepEqual(press('Digit7', 'as'), { mods: 5, code: 55 });
  assert.deepEqual(press('F1', 'a'), { mods: 1, code: 112 });
  assert.deepEqual(press('F12', 'c'), { mods: 2, code: 123 });
  // 远程控制发来的按键没有 code。
  assert.deepEqual(press('', 'ca', 75), { mods: 3, code: 75 });
  assert.deepEqual(press('', 'a', 120), { mods: 1, code: 120 });
  assert.ok(press('', 'c', 38).error);
  for (const [code, held] of [
    ['KeyK', ''],
    ['F8', ''],
    ['KeyA', 's'],
    ['ArrowUp', 'c'],
    ['Numpad5', 'a'],
    ['Space', 'c'],
  ])
    assert.ok(press(code, held).error, code);
  assert.equal(press('ControlLeft', 'c').hint, 'Ctrl+…');
  assert.equal(press('ShiftLeft', 'cs').hint, 'Ctrl+Shift+…');
});
