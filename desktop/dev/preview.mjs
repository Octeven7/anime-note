// 生成桌面客户端界面的浏览器预览：node desktop/dev/preview.mjs，输出到 .local/desktop-preview。
// 与 build.ps1 一样拼出 shared.js，再在最前面加载模拟宿主 mock-host.js。
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = join(dirname(fileURLToPath(import.meta.url)), '..');
const root = join(desktop, '..');
const out = join(root, '.local', 'desktop-preview');
const read = (...p) => readFileSync(join(root, ...p), 'utf8');
mkdirSync(join(out, 'dango'), { recursive: true });
for (const f of ['app.css', 'app.js', 'desktop.js', 'device.js', 'filename.js'])
  cpSync(join(desktop, f), join(out, f));
cpSync(join(desktop, 'dev', 'mock-host.js'), join(out, 'mock-host.js'));
cpSync(join(root, 'companion', 'repair.js'), join(out, 'repair.js'));
cpSync(join(root, 'docs', 'brand', 'dango-family', 'svg'), join(out, 'dango'), { recursive: true });
writeFileSync(
  join(out, 'shared.js'),
  `((chrome, fetch)=>{(function(){ ${read('companion', 'worker.js')} })(); ${read('companion', 'popup-data.js')} })(desktopChrome, catalogFetch);`,
);
writeFileSync(
  join(out, 'index.html'),
  read('desktop', 'index.html')
    .replace(/<meta\s+http-equiv="Content-Security-Policy"[\s\S]*?\/>/, '')
    .replace(
      '<script src="filename.js"></script>',
      '<script src="mock-host.js"></script>\n  <script src="filename.js"></script>',
    ),
);
console.log('preview written to', out);
