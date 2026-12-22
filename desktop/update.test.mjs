import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  verify,
} from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { publicXml, release } from './installer/release.mjs';

test('更新清单可用公钥验证，安装包和说明任一改动都会失效', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dango-release-'));
  try {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const setup = join(dir, 'Dango-Setup-1.2.3-x64.exe');
    writeFileSync(setup, 'installer');
    const out = join(dir, 'public');
    const m = release({ setup, key: privateKey, notes: '修复同步', out });
    assert.deepEqual(JSON.parse(readFileSync(join(out, 'desktop', 'latest.json'), 'utf8')), m);
    assert.equal(m.sha256, createHash('sha256').update('installer').digest('hex'));
    assert.equal(readFileSync(join(out, 'Dango-Setup-1.2.3-x64.exe'), 'utf8'), 'installer');
    // 与 Update.cs 的 Signed() 保持同一格式。
    const valid = (x) =>
      verify(
        'sha256',
        Buffer.from(['dango-desktop-update-v1', x.version, x.size, x.sha256, x.notes].join('\n')),
        createPublicKey(privateKey),
        Buffer.from(x.signature, 'base64'),
      );
    assert.ok(valid(m));
    for (const change of [{ version: '1.2.4' }, { size: 1 }, { sha256: 'x' }, { notes: '' }])
      assert.equal(valid({ ...m, ...change }), false);
    assert.throws(() => release({ setup: join(dir, 'other.exe'), key: privateKey, out }));
    assert.throws(() => release({ setup, key: privateKey, notes: 'a\nb', out }));
    assert.match(publicXml(privateKey), /^<RSAKeyValue><Modulus>[\w+/=]+<\/Modulus><Exponent>AQAB/);
    assert.doesNotMatch(publicXml(privateKey), /<(D|P|Q)>/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('生成密钥时两遍密码都能输入，私钥可用同一密码打开', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dango-key-'));
  try {
    mkdirSync(join(dir, 'desktop', 'installer'), { recursive: true });
    const script = join(dir, 'desktop', 'installer', 'release.mjs');
    copyFileSync(new URL('installer/release.mjs', import.meta.url), script);
    // 用与终端相同暂停规则的流代替键盘。曾经第一遍之后没有恢复输入，程序直接退出。
    const keys = join(dir, 'keys.mjs');
    writeFileSync(
      keys,
      `import { PassThrough } from 'node:stream';
const input = new PassThrough();
input.isTTY = true;
input.setRawMode = () => input;
Object.defineProperty(process, 'stdin', { value: input });
const write = process.stdout.write.bind(process.stdout);
process.stdout.write = (text, ...rest) => {
  if (/：$/.test(text)) setTimeout(() => input.write('test password\\r'), 20);
  return write(text, ...rest);
};`,
    );
    const env = { ...process.env, USERPROFILE: dir, HOME: dir };
    const run = spawnSync(
      process.execPath,
      ['--import', pathToFileURL(keys).href, script, 'new-key'],
      { env, encoding: 'utf8', timeout: 20000 },
    );
    assert.match(run.stdout, /再输一遍/);
    assert.equal(run.stderr, '');
    const key = createPrivateKey({
      key: readFileSync(join(dir, '.dango-release', 'update-key.pem')),
      passphrase: 'test password',
    });
    assert.equal(
      readFileSync(join(dir, 'desktop', 'update-key.xml'), 'utf8').trim(),
      publicXml(key),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
