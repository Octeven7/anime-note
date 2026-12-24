import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { unzipSync, zipSync } from 'fflate';
import { reportCheck } from './script-results.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const publicDir = join(root, 'public');
const source = join(root, 'companion');
const version = JSON.parse(readFileSync(join(source, 'manifest.json'), 'utf8')).version;
const bundle = join(publicDir, `dango-companion-${version}.zip`);

// Keep the paths used by existing unpacked installs and old download links.
export function restoreLegacyPackages() {
  for (const [directory, release] of [
    ['dango-companion', '0.3.4'],
    ['dango-companion/dango-companion-0.3.1', '0.3.1'],
    ['dango-companion-0.3.2', '0.3.2'],
    ['dango-companion-0.3.4', '0.3.4'],
  ]) {
    const files = unzipSync(readFileSync(join(publicDir, `dango-companion-${release}.zip`)));
    for (const [entry, bytes] of Object.entries(files)) {
      const name = entry.replaceAll('\\', '/');
      if (name.endsWith('/')) continue;
      if (!/^(?:icons\/)?[\w.-]+\.(?:js|html|css|json|png)$/.test(name))
        throw Error('Unexpected historical asset: ' + name);
      const target = join(publicDir, directory, name);
      if (existsSync(target)) continue;
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, bytes);
    }
  }
}

function packageCompanion(mode, port) {
  const files = {};
  for (const entry of readdirSync(source, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    const name = relative(source, path).replaceAll('\\', '/');
    let bytes = readFileSync(path);
    if (/\.(?:js|html|css|json)$/.test(name))
      bytes = Buffer.from(bytes.toString('utf8').replaceAll('\r\n', '\n'));
    if (port && ['worker.js', 'popup-data.js', 'bridge.js', 'manifest.json'].includes(name))
      bytes = Buffer.from(
        bytes
          .toString()
          .replaceAll(
            'https://dangonote.com',
            name === 'manifest.json' ? 'http://127.0.0.1' : 'http://127.0.0.1:' + port,
          ),
      );
    files[name] = bytes;
  }
  const output = port ? join(root, '.local', `dango-companion-dev-${port}.zip`) : bundle;
  if (mode !== '--check') {
    mkdirSync(dirname(output), { recursive: true });
    const sorted = Object.fromEntries(
      Object.keys(files)
        .sort()
        .map((name) => [name, files[name]]),
    );
    writeFileSync(output, zipSync(sorted, { mtime: new Date(2000, 0, 1) }));
  }
  const packed = unzipSync(readFileSync(output));
  if (JSON.parse(Buffer.from(packed['manifest.json']).toString('utf8')).version !== version)
    throw Error('Wrong plugin version');
  reportCheck('manifest-version');
  if (
    Object.keys(files).length !== Object.keys(packed).length ||
    Object.entries(files).some(([name, bytes]) => !packed[name] || !bytes.equals(packed[name]))
  )
    throw Error('Companion ZIP differs from source: ' + output);
  reportCheck('source-bytes');
  console.log('Verified', output);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const mode = process.argv[2];
  if (mode === '--restore-legacy') restoreLegacyPackages();
  else {
    const port = mode === '--dev-port' ? Number(process.argv[3]) : null;
    if (mode && !['--check', '--dev-port'].includes(mode)) throw Error('Unknown packaging option');
    if (mode === '--dev-port' && (!Number.isInteger(port) || port < 1024 || port > 65535))
      throw Error('Invalid development port');
    packageCompanion(mode, port);
  }
}
