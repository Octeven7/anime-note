import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
