import { execFileSync, spawn } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createGunzip } from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { PassThrough } from 'node:stream';
import { collect, recover, failureCode } from './offsite.mjs';

const remote = '/var/backups/dangonote-managed/';
const directory = join(process.cwd(), 'vault');
const ssh = join(process.env.SystemRoot, 'System32', 'OpenSSH', 'ssh.exe');
const { host, identity, keep } = JSON.parse(
  readFileSync('source.json', 'utf8').replace(/^\uFEFF/, ''),
);
if (!/^[a-z][a-z0-9_-]*@[a-z0-9.-]+$/i.test(host)) throw Error('Invalid source');
const args = [
  '-T',
  '-o',
  'BatchMode=yes',
  '-o',
  'StrictHostKeyChecking=yes',
  '-o',
  'UpdateHostKeys=no',
  '-o',
  'IdentitiesOnly=yes',
  '-o',
  'ConnectTimeout=20',
  '-o',
  'ServerAliveInterval=15',
  '-o',
  'ServerAliveCountMax=3',
  '-i',
  identity,
  host,
];
function query(command) {
  return execFileSync(ssh, [...args, command], {
    windowsHide: true,
    timeout: 60000,
    maxBuffer: 65536,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
}
function latest() {
  const name = query('sudo -n ls -1 ' + remote)
    .split('\n')
    .filter((n) => /^daily-\d{8}-\d{6}\.sqlite\.sha256$/.test(n))
    .sort()
    .at(-1)
    ?.slice(0, -7);
  if (!name) throw Error('Missing daily');
  const path = remote + name;
  const info = query(
    'sudo -n stat -c "%s %Y" ' + path + ' && sudo -n cat ' + path + '.sha256',
  ).match(/^(\d+) (\d+)\n([0-9a-f]{64})  (.+)$/);
  if (!info || info[4] !== name) throw Error('Invalid daily marker');
  return { name, size: Number(info[1]), mtime: Number(info[2]) * 1000, sha: info[3] };
}
async function* stream(name) {
  // Never put database bytes through a shell text pipe on Windows.
  const child = spawn(ssh, [...args, 'sudo -n gzip -1c -- ' + remote + name], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 7200000,
  });
  const exit = new Promise((resolve) => {
    child.once('error', () => resolve(-1));
    child.once('close', resolve);
  });
  const decoded = new PassThrough();
  const transfer = pipeline(child.stdout, createGunzip(), decoded).then(
    () => true,
    () => false,
  );
  try {
    yield* decoded;
    if (!(await transfer) || (await exit) !== 0) throw Error('Transfer failed');
  } catch (cause) {
    throw Object.assign(Error('Transfer failed'), { code: 'SOURCE_TRANSFER', cause });
  } finally {
    decoded.destroy();
    if (child.exitCode === null) child.kill();
  }
}
const key = Buffer.from(readFileSync(0, 'utf8').trim(), 'base64');
try {
  if (key.length !== 32) throw Error('Key unavailable');
  if (process.argv[2] === 'recover') {
    const [name, target] = process.argv.slice(3);
    if (!target || !readdirSync(directory).includes(name))
      throw Error('Specify a managed backup and a new path');
    const { size, integrity, foreignKeys } = await recover({
      file: join(directory, name),
      key,
      target,
    });
    console.log(JSON.stringify({ size, integrity, foreignKeys }));
  } else if (process.argv[2] === 'pull') {
    const meta = latest();
    const { created, count, size, mtime } = await collect({
      dir: directory,
      key,
      meta,
      open: () => stream(meta.name),
      keep,
    });
    console.log(
      JSON.stringify({
        created,
        count,
        size,
        mtime: new Date(mtime).toISOString(),
        daily: meta.name,
      }),
    );
  } else throw Error('Expected pull or recover');
} catch (e) {
  // Never echo SSH arguments, raw stderr, local identities or backup contents to task history.
  console.log(JSON.stringify({ error: failureCode(e) }));
  process.exitCode = 1;
} finally {
  key.fill(0);
}
