import { useState, type ReactNode } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Download,
  Hash,
  Search,
  SlidersHorizontal,
  Users,
  X,
} from 'lucide-react';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
} from './ui/dialog';
import { Button } from './ui/button';
import { DangoLogo } from './Brand';
import '../welcome.css';

/** 首登引导的完成或跳过状态，按账号记在本机。换浏览器或清除站点数据后会再出现一次。 */
const VERSION = 1;
function welcomeKey(accountId: string | null | undefined) {
  return `paper-screen:welcome:v${VERSION}:${accountId || 'local'}`;
}
export function welcomeSeen(accountId: string | null | undefined) {
  try {
    return !!localStorage.getItem(welcomeKey(accountId));
  } catch {
    // 读不到本机存储时不主动弹出，帮助入口仍可打开。
    return true;
  }
}
function markWelcome(accountId: string | null | undefined, how: 'done' | 'skipped') {
  try {
    localStorage.setItem(welcomeKey(accountId), how);
  } catch {}
}

interface Step {
  key: string;
  label: string;
  title: string;
  lead: string;
  body: ReactNode;
}

export function Welcome({
  accountId,
  name,
  companionDownload,
  onClose,
}: {
  accountId: string | null | undefined;
  name?: string;
  companionDownload: string;
  onClose: () => void;
}) {
  const [index, setIndex] = useState(0);
  function close(how: 'done' | 'skipped') {
    markWelcome(accountId, how);
    onClose();
  }
  const steps: Step[] = [
    {
      key: 'catalog',
      label: '找番',
      title: '想看什么，搜一下',
      lead: '找番页收录了 Bangumi 的动画目录，番名记不全也能搜到。',
      body: (
        <ul className="welcome-points">
          <li>
            <span className="welcome-icon" aria-hidden="true">
              <Search size={18} />
            </span>
            <span>
              <strong>番名、译名、别名都行</strong>
              简称、只记得几个字或英文开头也能模糊匹配，结果按相关性排列。
            </span>
          </li>
          <li>
            <span className="welcome-icon is-yellow" aria-hidden="true">
              <Hash size={18} />
            </span>
            <span>
              <strong>按标签找</strong>
              点热门标签，或在「添加标签」里输入，可以叠加多个标签一起筛选。
            </span>
          </li>
          <li>
            <span className="welcome-icon is-green" aria-hidden="true">
              <Users size={18} />
            </span>
            <span>
              <strong>默认至少 100 人评分</strong>
              不输入关键词浏览时会隐藏评分人数太少的作品。想看冷门作品，把「评分人数」改为不限。
            </span>
          </li>
          <li>
            <span className="welcome-icon is-purple" aria-hidden="true">
              <SlidersHorizontal size={18} />
            </span>
            <span>
              <strong>筛选与排序</strong>
              年份、季度、类型、评分区间和排序都能调，手机上在「筛选与排序」里打开。
            </span>
          </li>
        </ul>
      ),
    },
    {
      key: 'notes',
      label: '笔记',
      title: '每一集都留点什么',
      lead: '在作品页给单集写手记，追完写总评并打分。笔记默认只有自己能看到。',
      body: (
        <>
          <ul className="welcome-points">
            <li>
              <span className="welcome-icon" aria-hidden="true">
                <BookOpen size={18} />
              </span>
              <span>
                <strong>单集手记、总评与评分</strong>
                看完一集记下观感和名场面，整部看完写总评、打分。都能在「追番」里翻到。
              </span>
            </li>
          </ul>
          <div className="welcome-flows" aria-label="和 Bangumi 的两个方向">
            <div className="welcome-flow">
              <span className="welcome-flow-dir">
                Bangumi <ArrowRight size={14} aria-hidden="true" /> 团子手记
              </span>
              <strong>导入以前的记录</strong>
              <span>在「数据」页预览后导入收藏、观看进度、评分和短评，随时可以再导一次。</span>
            </div>
            <div className="welcome-flow is-yellow">
              <span className="welcome-flow-dir">
                团子手记 <ArrowRight size={14} aria-hidden="true" /> Bangumi
              </span>
              <strong>绑定后回写</strong>
              <span>
                绑定账号后分别开启「已看」和「评分」同步。总评不会自动发出，需要在笔记里单独勾选发送。
              </span>
            </div>
          </div>
          <a
            className="welcome-inline-link"
            href="#/settings?section=bangumi-import"
            onClick={() => close('done')}
          >
            去数据页导入或绑定 Bangumi
          </a>
        </>
      ),
    },
    {
      key: 'companion',
      label: '团子陪看',
      title: '边看边记的浏览器插件',
      lead: '在 B 站等播放页按 Alt + Shift + D，记下时间点和当前画面，看完整理成本集的私密手记。',
      body: (
        <>
          <ol className="welcome-steps">
            <li>
              <strong>下载并加载</strong>
              下载 ZIP 并解压，在 Chrome 或 Edge 的扩展程序页打开开发者模式，加载解压后的文件夹。
            </li>
            <li>
              <strong>连上网站</strong>
              在同一浏览器登录团子手记。插件会自动打开正式站同步。
            </li>
            <li>
              <strong>选集、记录、同步</strong>
              在播放页确认这一集，按快捷键记录。看完点「结束并同步」，回网页继续编辑。
            </li>
          </ol>
          <p className="welcome-note">
            插件需要电脑上的 Chrome 或 Edge。手机上可以从页面底部的「团子陪看教程」查看完整步骤。
          </p>
          <div className="welcome-actions-inline">
            <a className="button button-outline small" href={companionDownload} download>
              <Download size={16} aria-hidden="true" />
              下载团子陪看
            </a>
            <a className="welcome-inline-link" href="#/companion" onClick={() => close('done')}>
              查看完整安装和使用教程
            </a>
          </div>
        </>
      ),
    },
  ];
  const step = steps[index];
  const last = index === steps.length - 1;
  return (
    <Dialog open onOpenChange={(open) => !open && close('skipped')}>
      <DialogPortal>
        <DialogOverlay className="dialog-overlay" />
        <DialogContent className="welcome-dialog" aria-describedby="welcome-lead">
          <header className="welcome-head">
            <DangoLogo size={44} />
            <div className="welcome-head-text">
              <span className="welcome-kicker">
                {name ? `${name}，欢迎来到团子手记` : '欢迎来到团子手记'}
              </span>
              <DialogTitle className="welcome-title font-display">{step.title}</DialogTitle>
            </div>
            <DialogClose asChild>
              <button type="button" className="icon-button" aria-label="跳过引导">
                <X size={20} />
              </button>
            </DialogClose>
          </header>
          <nav className="welcome-tabs" aria-label="引导步骤">
            {steps.map((s, i) => (
              <button
                type="button"
                key={s.key}
                aria-current={i === index ? 'step' : undefined}
                onClick={() => setIndex(i)}
              >
                <span className="welcome-tab-num">{i + 1}</span>
                {s.label}
              </button>
            ))}
          </nav>
          <div className="welcome-body drop-in" key={step.key}>
            <DialogDescription id="welcome-lead" className="welcome-lead">
              {step.lead}
            </DialogDescription>
            {step.body}
          </div>
          <footer className="welcome-foot">
            <button type="button" className="link-button" onClick={() => close('skipped')}>
              跳过
            </button>
            <span className="filter-spacer" />
            {index > 0 && (
              <Button type="button" variant="outline" onClick={() => setIndex(index - 1)}>
                <ArrowLeft size={16} aria-hidden="true" />
                上一步
              </Button>
            )}
            <Button
              type="button"
              className="button-blue"
              onClick={() => (last ? close('done') : setIndex(index + 1))}
            >
              {last ? '开始使用' : '下一步'}
              {!last && <ArrowRight size={16} aria-hidden="true" />}
            </Button>
          </footer>
        </DialogContent>
      </DialogPortal>
    </Dialog>
  );
}
