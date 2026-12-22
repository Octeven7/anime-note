// 更新签名。只在本机写文件，不上传。
//   node desktop/installer/release.mjs new-key                 只做一次，生成更新密钥
//   node desktop/installer/release.mjs sign "一句话更新说明"     给 version.txt 对应的正式安装包签名
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
} from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const publicFile = join(root, 'desktop', 'update-key.xml');
const privateFile = join(homedir(), '.dango-release', 'update-key.pem');

/** 客户端（Update.cs）用的 .NET RSA 公钥格式。 */
export function publicXml(key) {
  const { n, e } = createPublicKey(key).export({ format: 'jwk' });
  const b64 = (v) => Buffer.from(v, 'base64url').toString('base64');
  return `<RSAKeyValue><Modulus>${b64(n)}</Modulus><Exponent>${b64(e)}</Exponent></RSAKeyValue>`;
}
/** 签名并写出站点要提供的文件；清单最后写，不会指向还没放好的安装包。 */
export function release({ setup, key, notes = '', out }) {
  const version = basename(setup).match(/^Dango-Setup-(\d+\.\d+\.\d+)-x64\.exe$/)?.[1];
  if (!version) throw Error('不是正式安装包：' + setup);
  if (notes.length > 60 || /[\r\n]/.test(notes)) throw Error('更新说明限一行、60 字以内');
  const file = readFileSync(setup);
  const sha256 = createHash('sha256').update(file).digest('hex');
  const text = ['dango-desktop-update-v1', version, file.length, sha256, notes].join('\n');
  const signature = sign('sha256', Buffer.from(text), key).toString('base64');
  mkdirSync(join(out, 'desktop'), { recursive: true });
  const target = join(out, basename(setup));
  if (resolve(target) !== resolve(setup)) copyFileSync(setup, target);
  const manifest = { version, size: file.length, sha256, notes, signature };
  writeFileSync(join(out, 'desktop', 'latest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return manifest;
}
function password(label) {
  return new Promise((done, fail) => {
    const input = process.stdin;
    if (!input.isTTY) return fail(Error('请在终端窗口里运行，密码不能从别处传入'));
    process.stdout.write(label);
    let value = '';
    input.setRawMode(true);
    input.setEncoding('utf8');
    // 上一次输入结束时暂停过，不恢复的话程序会直接退出。
    input.resume();
    input.on('data', function read(chunk) {
      for (const ch of chunk) {
        if (ch === '\u0003') process.exit(1);
        if (ch === '\r' || ch === '\n') {
          input.off('data', read);
          input.setRawMode(false);
          input.pause();
          process.stdout.write('\n');
          return done(value);
        }
        value = ch === '\b' || ch === '\u007f' ? value.slice(0, -1) : value + ch;
      }
    });
  });
}
async function newKey() {
  if (existsSync(publicFile) || existsSync(privateFile))
    throw Error('更新密钥已经存在。装好的客户端只认第一把，不能重新生成');
  const passphrase = await password('给私钥设一个密码（至少 12 位，记到密码管理器里）：');
  if (passphrase.length < 12) throw Error('密码太短');
  if ((await password('再输一遍：')) !== passphrase) throw Error('两次输入不一致');
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 3072 });
  mkdirSync(dirname(privateFile), { recursive: true });
  const options = { type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase };
  writeFileSync(privateFile, privateKey.export(options), { flag: 'wx' });
  writeFileSync(publicFile, publicXml(privateKey) + '\n', { flag: 'wx' });
  console.log(
    `公钥 ${publicFile}，随代码提交\n私钥 ${privateFile}，请再备份一份到别的地方，不要提交`,
  );
}
async function signRelease(notes) {
  const version = readFileSync(join(root, 'desktop', 'version.txt'), 'utf8').trim();
  const passphrase = await password('私钥密码：');
  const key = createPrivateKey({ key: readFileSync(privateFile), passphrase });
  // 公钥对不上时，装好的客户端会拒绝这次更新。
  if (publicXml(key) !== readFileSync(publicFile, 'utf8').trim())
    throw Error('私钥和 update-key.xml 不是一对');
  const setup = join(root, 'artifacts', `Dango-Setup-${version}-x64.exe`);
  console.log(release({ setup, key, notes, out: join(root, 'public') }));
  console.log('先上传安装包，再上传 desktop/latest.json。');
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , command, notes] = process.argv;
  const run = { 'new-key': newKey, sign: () => signRelease(notes) }[command];
  if (!run) throw Error('用法：release.mjs new-key | sign "更新说明"');
  run().catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
}
