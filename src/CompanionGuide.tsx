import { useState, type ReactNode } from 'react';
import { Download, Globe, Keyboard, MonitorPlay, Puzzle } from 'lucide-react';
import { DangoLogo } from './components/Brand';

type Section = { id: string; title: string; body: ReactNode };

const BROWSER_SECTIONS: { id: string; title: string; body: ReactNode }[] = [
  {
    id: 'b-install',
    title: '下载并加载插件',
    body: (
      <>
        <ol className="guide-list">
          <li>点上面的按钮下载 ZIP，解压到一个固定的文件夹，之后不要移动或删除它。</li>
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
    id: 'b-site',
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
    id: 'b-allow',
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
    id: 'b-pick',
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
    id: 'b-record',
    title: '边看边记',
    body: (
      <>
        <p>
          看到想留下的地方按 <kbd>Alt</kbd> + <kbd>Shift</kbd> + <kbd>D</kbd>
          ，插件会记下当前时间点，并在能截图时截下这一帧。随后弹出「刚记下」，可以改时间、写一句此刻的想法，不想写直接点「不改了」。
        </p>
        <p>
          在「截图画质」里可选默认的 720p 或限时免费的
          1080p。设置从下一张截图生效，清晰度最高以当前视频源为准。
        </p>
        <p>
          打开「专注」后按快捷键只记录、不弹窗，适合连续记。快捷键可以从插件底部的「快捷键」进入浏览器设置修改。
        </p>
      </>
    ),
  },
  {
    id: 'b-sync',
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

const BROWSER_FAQ: [string, ReactNode][] = [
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
];

const DESKTOP_SECTIONS: Section[] = [
  {
    id: 'd-install',
    title: '下载并安装',
    body: (
      <ol className="guide-list">
        <li>请先安装 PotPlayer。退出旧版团子陪看，下载并运行 Windows x64 安装程序。</li>
        <li>安装时保持联网，程序会检查运行库并从上游获取 FFmpeg 截图组件。网络受限时可先使用文字和时间点记录。</li>
        <li>从桌面或开始菜单打开团子陪看。卸载时保留本机草稿。</li>
      </ol>
    ),
  },
  {
    id: 'd-login',
    title: '在客户端里登录',
    body: (
      <>
        <p>
          点顶栏的「打开团子手记」，在客户端自己的窗口里登录 <code>dangonote.com</code>
          ，核对右上角是不是你的账号。
        </p>
        <p className="guide-tip">
          <strong>和浏览器分开</strong>
          客户端和浏览器各自保存登录状态和待同步记录，浏览器里登录过，客户端里也要登录一次。
        </p>
      </>
    ),
  },
  {
    id: 'd-pick',
    title: '播放并确认这一集',
    body: (
      <>
        <p>用 PotPlayer 播放本地视频，客户端顶栏的圆点变绿就是认出了播放器。</p>
        <p>
          点顶栏的作品胶囊，核对作品和集数。虚线框表示还没确认。网页里选好的集会出现在浮层顶部，点「用这一集」即可。同一个视频文件下次打开时沿用这次的选择。
        </p>
      </>
    ),
  },
  {
    id: 'd-record',
    title: '边看边记',
    body: (
      <>
        <p>
          按 <kbd>Alt</kbd> + <kbd>Shift</kbd> + <kbd>D</kbd>{' '}
          或点底栏「记下这一帧」。名场面按时间排成卡片，点卡片在右侧改时间、写随想或删除。
        </p>
        <p>设置里可选截图画质：默认 720p，也可以切到限时免费的 1080p，从下一张截图生效。</p>
        <p>顶栏左数第一个按钮会把窗口收成置顶的迷你条，截图后在下面写一句随想，回车保存。</p>
      </>
    ),
  },
  {
    id: 'd-sync',
    title: '看完同步并保存',
    body: (
      <>
        <ol className="guide-list">
          <li>点底栏「看完了，同步」。还没确认集数的会先让你选集。</li>
          <li>客户端会打开主站窗口，导入为这一集的私密手记草稿，编辑后点保存。</li>
          <li>主站保存成功后，客户端收到确认，再清理这批本机记录。</li>
        </ol>
        <p className="guide-tip">
          <strong>在客户端的窗口里保存</strong>
          在其他浏览器里保存，客户端收不到确认，「待同步」会一直显示「去保存 ↗」。每批最多 25
          个名场面，最多 5 批待同步。
        </p>
      </>
    ),
  },
];

const DESKTOP_FAQ: [string, ReactNode][] = [
  [
    '双击 Dango.exe 没反应或闪退',
    '确认是完整解压后运行的，DLL 和 ui 文件夹都在 Dango.exe 旁边。不要直接在压缩包里双击运行。',
  ],
  [
    '圆点一直不变绿，认不出播放器',
    '确认 PotPlayer 正在播放本地视频。PotPlayer 以管理员身份运行时，客户端也要以管理员身份运行。',
  ],
  ['按快捷键没反应', 'Alt + Shift + D 可能被其他软件占用，在客户端设置里换一组快捷键。'],
  [
    '只记下了时间点，没有图片',
    '截图需要 FFmpeg。把 ffmpeg.exe 放在 Dango.exe 旁边，或加入系统 PATH，再记下一张试试。',
  ],
  [
    '已经同步了，还提示「去保存」',
    '多半是在别的浏览器里保存的。从「待同步」点「去保存 ↗」，在客户端打开的主站窗口里再保存一次。',
  ],
  [
    '本机记录存在哪里',
    <>
      在 <code>%LOCALAPPDATA%\DangoPotPlayer</code>
      。清空这个文件夹会丢掉还没同步的记录，排查问题时请不要删除。
    </>,
  ],
];

const TRACKS = {
  browser: {
    label: '浏览器看番',
    icon: Globe,
    env: '电脑上的 Chrome 或 Edge，B 站等视频网站',
    sections: BROWSER_SECTIONS,
    faq: BROWSER_FAQ,
  },
  desktop: {
    label: 'PotPlayer 看本地视频',
    icon: MonitorPlay,
    env: 'Windows 10 / 11（x64），PotPlayer',
    sections: DESKTOP_SECTIONS,
    faq: DESKTOP_FAQ,
  },
} as const;
type Track = keyof typeof TRACKS;

const DESKTOP_DOWNLOAD = `${import.meta.env.BASE_URL}Dango-Setup-0.3.8-x64.exe`;

function readTrack(): Track {
  const query = window.location.hash.split('?')[1] ?? '';
  return new URLSearchParams(query).get('client') === 'desktop' ? 'desktop' : 'browser';
}

export default function CompanionGuide({
  download,
  version,
}: {
  download: string;
  version: string;
}) {
  const [track, setTrack] = useState<Track>(readTrack);
  const current = TRACKS[track];
  const choose = (next: Track) => {
    setTrack(next);
    // 保留 history.state，滚动记忆依赖其中的 navKey。
    history.replaceState(
      history.state,
      '',
      next === 'desktop' ? '#/companion?client=desktop' : '#/companion',
    );
  };
  const jump = (id: string) =>
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const desktopReady = track === 'browser' || import.meta.env.PROD;
  return (
    <article className="companion-guide pass">
      <header className="guide-hero card">
        <DangoLogo size={64} />
        <div className="guide-hero-text">
          <h1 className="font-display">团子陪看</h1>
          <p>看番时按快捷键留下时间点、画面和随想，看完整理成本集的私密手记。</p>
        </div>
      </header>

      <div className="guide-tracks" role="tablist" aria-label="选择你看番的方式">
        {(Object.keys(TRACKS) as Track[]).map((key) => {
          const t = TRACKS[key];
          return (
            <button
              key={key}
              type="button"
              role="tab"
              id={`guide-tab-${key}`}
              aria-selected={track === key}
              aria-controls="guide-track-panel"
              className="guide-track card"
              onClick={() => choose(key)}
            >
              <t.icon size={26} aria-hidden="true" />
              <span className="guide-track-text">
                <strong>{t.label}</strong>
                <small>{t.env}</small>
              </span>
            </button>
          );
        })}
      </div>

      <div
        id="guide-track-panel"
        role="tabpanel"
        aria-labelledby={`guide-tab-${track}`}
        className="guide-track-panel"
      >
        <div className="guide-get card">
          <div className="guide-get-text">
            <strong>
              {track === 'browser' ? `浏览器插件 ${version}` : 'PotPlayer 客户端 0.3.8'}
            </strong>
            <span>
              {track === 'browser'
                ? '免费，加载到浏览器里使用。手机上不能安装，可以先读教程。'
                : 'Windows 10/11 x64 联网安装，需自备 PotPlayer。'}
            </span>
          </div>
          {desktopReady ? (
            <a
              className="button button-primary"
              href={track === 'browser' ? download : DESKTOP_DOWNLOAD}
              download
            >
              <Download size={18} aria-hidden="true" />
              {track === 'browser' ? '下载浏览器插件' : '下载 Windows 客户端'}
            </a>
          ) : (
            <span className="guide-req">开发环境不提供客户端下载</span>
          )}
        </div>

        <nav className="guide-toc" aria-label="教程目录">
          {current.sections.map((s, i) => (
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
          {current.sections.map((s, i) => (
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
          {current.faq.map(([q, a]) => (
            <details key={q}>
              <summary>{q}</summary>
              <p>{a}</p>
            </details>
          ))}
        </section>
      </div>

      <p className="guide-foot">
        <Keyboard size={16} aria-hidden="true" />
        两个版本的快捷键默认都是 Alt + Shift + D，冲突时可以改掉。
      </p>
    </article>
  );
}
