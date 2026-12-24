// 渲染安装界面背景：node desktop/installer/art/render.mjs。用本机 Edge 截图，输出 ready/work/done.png。
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..', '..');
const svg = (name) =>
  'data:image/svg+xml;base64,' +
  readFileSync(join(root, 'docs/brand/dango-family/svg', name + '.svg')).toString('base64');
const font = pathToFileURL(join(root, 'node_modules/@fontsource/zcool-kuaile/index.css')).href;
const edge = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);
if (!edge) throw Error('需要 Microsoft Edge');
const pages = {
  ready: ['#ffe1ec', '一起看番吧', ['momo', 'milk', 'matcha']],
  work: ['#fff2c4', '团子搬家中…', ['orange', 'cocoa', 'lemon']],
  done: ['#e0f4e8', '可以开播啦', ['matcha', 'momo', 'taro']],
};
const work = mkdtempSync(join(tmpdir(), 'dango-art-'));
try {
  for (const [name, [tone, title, [a, b, c]]] of Object.entries(pages)) {
    const html = join(work, name + '.html');
    writeFileSync(
      html,
      `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="${font}"><style>
*{box-sizing:border-box}body{margin:0;width:596px;height:432px;overflow:hidden;position:relative;background:#f2f6ff radial-gradient(#d6e0ff 1.3px,transparent 1.5px) 0 0/16px 16px}
.art{position:absolute;left:20px;top:20px;width:186px;height:344px;background:${tone};border:2px solid #1f2340;border-radius:20px;box-shadow:4px 4px 0 #1f2340;overflow:hidden}
.art img{position:absolute;width:118px}.art img:nth-child(1){left:34px;top:30px}.art img:nth-child(2){left:6px;top:128px}.art img:nth-child(3){left:58px;top:216px}
.card{position:absolute;left:226px;top:20px;width:350px;height:344px;background:#fff;border:2px solid #1f2340;border-radius:20px;box-shadow:4px 4px 0 #1f2340}
h1{position:absolute;left:250px;top:38px;margin:0;font:400 32px/1.2 'ZCOOL KuaiLe';color:#1f2340}
h1::after{content:'';position:absolute;left:-2px;right:-6px;bottom:1px;height:10px;background:#ffd34d;z-index:-1;border-radius:5px}
h1{z-index:0}</style><div class="art"><img src="${svg(a)}"><img src="${svg(b)}"><img src="${svg(c)}"></div><div class="card"></div><h1>${title}</h1>`,
    );
    execFileSync(
      edge,
      [
        '--headless=new',
        '--hide-scrollbars',
        '--allow-file-access-from-files',
        '--force-device-scale-factor=2',
        '--window-size=596,432',
        '--virtual-time-budget=3000',
        '--user-data-dir=' + join(work, 'edge'),
        '--screenshot=' + join(here, name + '.png'),
        pathToFileURL(html).href,
      ],
      { stdio: 'ignore' },
    );
  }
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
