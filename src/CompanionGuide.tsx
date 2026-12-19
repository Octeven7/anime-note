import type { ReactNode } from 'react';
import { Download, Keyboard, MonitorSmartphone, Puzzle } from 'lucide-react';
import { DangoLogo } from './components/Brand';

const SECTIONS: { id: string; title: string; body: ReactNode }[] = [
  {
    id: 'guide-install',
    title: '下载并加载插件',
    body: (
      <>
        <ol className="guide-list">
          <li>点上方按钮下载 ZIP，解压到一个固定的文件夹，之后不要移动或删除它。</li>
          <li>
            Chrome 打开 <code>chrome://extensions</code>，Edge 打开 <code>edge://extensions</code>
            ，打开右上角（Edge 在左侧）的「开发者模式」。
          </li>
          <li>点「加载已解压的扩展程序」，选中解压出来、里面直接有 manifest.json 的文件夹。</li>
          <li>点浏览器工具栏的拼图图标，把「团子陪看」固定出来，方便随时打开。</li>
        </ol>
        <p className="guide-tip">
          <strong>更新版本</strong>
          下载新版后解压覆盖原来的文件夹，再到扩展程序页点团子陪看的刷新按钮。换了文件夹重新加载会被当成另一个插件，旧的待同步记录不会跟过去。
        </p>
      </>
    ),
  },
  {
    id: 'guide-site',
    title: '连接团子手记',
    body: (
      <ol className="guide-list">
        <li>
          团子陪看的正式版固定同步到 <code>dangonote.com</code>。
        </li>
        <li>在同一个浏览器里登录团子手记网页版。同步时网页用这个登录状态，把记录存进你的账号。</li>
      </ol>
    ),
  },
  {
    id: 'guide-allow',
    title: '允许播放页访问',
    body: (
      <>
        <p>
          B
          站播放页默认已经可用。在其他视频网站上，打开插件后点「在此站自动待命」，浏览器询问时选择允许，以后在这个网站播放时会自动待命。
        </p>
        <p>
          待命后可以点「播放页浮窗」，把面板贴在播放器旁边。浮窗可以拖动、收起，双击顶栏回到默认位置。
        </p>
      </>
    ),
  },
  {
    id: 'guide-pick',
    title: '确认这一集',
    body: (
      <>
        <p>
          插件会读取播放页标题，自动识别作品和集数，识别结果标为「播放页识别」。不对时点「更换」，用番名、译名或别名搜索，再在集数格子里点这次在看的那一集。留空搜索框会列出书架里在看的番剧。
        </p>
        <p>来不及选也没关系，可以先记，看完同步前再选集。</p>
      </>
    ),
  },
  {
    id: 'guide-record',
    title: '边看边记',
    body: (
      <>
        <p>
          看到想留下的地方按 <kbd>Alt</kbd> + <kbd>Shift</kbd> + <kbd>D</kbd>
          ，插件会记下当前时间点，并在能截图时截下这一帧。随后弹出「刚记下」，可以改时间、写一句此刻的想法，不想写直接点「不改了」。
        </p>
        <p>
          在「截图画质」里可选默认的 720p 或限时免费的 1080p。设置从下一张截图生效，清晰度最高以当前视频源为准。
        </p>
        <p>
          打开「专注」后按快捷键只记录、不弹窗，适合连续记。快捷键可以从插件底部的「快捷键」进入浏览器设置修改。
        </p>
      </>
    ),
  },
  {
    id: 'guide-sync',
    title: '同步成本集手记',
    body: (
      <>
        <ol className="guide-list">
          <li>一次观看的记录会汇成一条「待同步」，显示番名和名场面数量。</li>
          <li>
            看完点「结束并同步」，网页会打开并导入为这一集的私密手记草稿。没选集的会先让你确认作品和集数。
          </li>
          <li>导入后继续编辑，点击「保存记录」。网页保存成功后，插件会清除这批本机记录。</li>
          <li>截图属于私密内容，只有自己能看到。</li>
        </ol>
        <p className="guide-tip">
          <strong>最多五条待同步</strong>
          满了之后会暂停截图，同步或删除一条就能继续。删除会一起清掉这条记录在本机的时间点、截图和想法。
        </p>
      </>
    ),
  },
];

const FAQ: [string, ReactNode][] = [
  [
    '提示「此画面无法截图」',
    '部分播放器或受保护的视频不允许截图。时间点和想法照常保存，同步后可以在手记里补文字。',
  ],
  [
    '搜番很慢，或提示「暂时无法读取团子手记目录」',
    '网络或代理不稳定时稍等再试。已经记下的内容保存在插件里。',
  ],
  [
    '显示「还没检测到视频」或「当前页不是视频网页」',
    '等视频开始播放后再打开插件，仍然不行就刷新播放页。',
  ],
  ['同步时提示要登录', '在同一个浏览器登录团子手记，回到打开的同步页面再试一次。'],
  [
    '手机上能用吗',
    '浏览器插件只能装在电脑上的 Chrome 或 Edge。手机上可以从页面底部的「团子陪看教程」打开这一页，回到电脑再安装。',
  ],
];

export default function CompanionGuide({
  download,
  version,
}: {
  download: string;
  version: string;
}) {
  const jump = (id: string) =>
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  return (
    <article className="companion-guide pass">
      <header className="guide-hero card">
        <DangoLogo size={64} />
        <div className="guide-hero-text">
          <h1 className="font-display">团子陪看</h1>
          <p>在播放页按快捷键留下时间点、画面和随想，看完一键整理成本集的私密手记。</p>
          <div className="guide-hero-actions">
            <a className="button button-primary" href={download} download>
              <Download size={18} aria-hidden="true" />
              下载浏览器插件 {version}
            </a>
            <span className="guide-req">
              <MonitorSmartphone size={16} aria-hidden="true" />
              电脑上的 Chrome 或 Edge
            </span>
          </div>
          <div className="guide-hero-actions">
            <a className="button button-primary" href="/DangoPotPlayer-win-x64-0.3.7.zip" download>
              <Download size={18} aria-hidden="true" />
              下载 PotPlayer 陪看 · Windows x64
            </a>
          </div>
          <p>解压后运行 Dango.exe，在客户端打开主站并登录。用 PotPlayer 播放本地视频，按 Alt+Shift+D 记录画面。截图需要 FFmpeg，可放在程序目录或系统 PATH 中。客户端需要 WebView2 和 .NET Framework 4.8。</p>
        </div>
      </header>

      <nav className="guide-toc" aria-label="教程目录">
        {SECTIONS.map((s, i) => (
          <button type="button" key={s.id} onClick={() => jump(s.id)}>
            <span>{i + 1}</span>
            {s.title}
          </button>
        ))}
        <button type="button" onClick={() => jump('guide-faq')}>
          <span>?</span>
          常见问题
        </button>
      </nav>

      <div className="guide-sections">
        {SECTIONS.map((s, i) => (
          <section
            key={s.id}
            id={s.id}
            className="guide-section card"
            aria-labelledby={`${s.id}-t`}
          >
            <span className="guide-num" aria-hidden="true">
              {i + 1}
            </span>
            <div className="guide-section-body">
              <h2 id={`${s.id}-t`}>{s.title}</h2>
              {s.body}
            </div>
          </section>
        ))}
      </div>

      <section id="guide-faq" className="guide-faq card" aria-labelledby="guide-faq-t">
        <h2 id="guide-faq-t">
          <Puzzle size={20} aria-hidden="true" />
          常见问题
        </h2>
        {FAQ.map(([q, a]) => (
          <details key={q}>
            <summary>{q}</summary>
            <p>{a}</p>
          </details>
        ))}
      </section>

      <p className="guide-foot">
        <Keyboard size={16} aria-hidden="true" />
        记录快捷键默认 Alt + Shift + D，与其他插件冲突时可以改掉。
      </p>
    </article>
  );
}
