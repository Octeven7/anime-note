import { useEffect, useState, useRef } from 'react';
import { flushSync } from 'react-dom';
import { fetchPoster, recordPosterMetric } from '../lib/posterClient';
import {
  assignDefaultPoster,
  defaultPosterHtml,
  rememberPosterSeed,
  subjectDefaultPoster,
  subjectPosterId,
  upcomingDefaultPosters,
} from '../lib/defaultPosters';
import { RefreshCw, LoaderCircle } from 'lucide-react';
import { DangoLogo } from './Brand';
import { FEEL_SHAPES, type Shape } from '../motion/feelShapes';
import { inView, mid, play, still, stop } from '../motion/core';
import { posterFlips } from '../motion/flip-queue';
import { cachedPoster, keepPoster } from '../lib/posterCache';
import { Button } from './ui/button';
import { feelings, type Feeling } from '../types';
export function LoadingIndicator() {
  return (
    <div role="status" aria-label="正在加载" className="flex justify-center py-4 text-muted">
      <LoaderCircle
        className="animate-spin motion-reduce:animate-none"
        size={18}
        aria-hidden="true"
      />
    </div>
  );
}
const posterSrc = (bangumiId: number) => '/api/posters/' + bangumiId;
interface PosterProps {
  url?: string | null;
  bangumiId?: number;
  /** 传入后，点进详情时占位海报与列表里是同一款 */
  subjectId?: string;
  title?: string;
  className?: string;
  priority?: boolean;
}
export function Poster(props: PosterProps) {
  const src = props.bangumiId ? posterSrc(props.bangumiId) : props.url;
  // 换成别的作品时整个重来，上一部的图一帧都不留。
  return <PosterImage key={src ?? ''} {...props} src={src} />;
}
function PosterImage({
  src,
  url,
  bangumiId,
  subjectId,
  title = '',
  className = '',
  priority = false,
}: PosterProps & { src?: string | null }) {
  const ref = useRef<HTMLDivElement>(null);
  // 这次打开网站看过的海报直接显示，换页时不会先退回默认海报。
  const [ready] = useState(() => cachedPoster(src));
  const [visible, setVisible] = useState(priority),
    [image, setImage] = useState<string | null>(ready),
    [state, setState] = useState(ready ? 'ready' : 'loading'),
    [attempt, setAttempt] = useState(0),
    [nextAt, setNextAt] = useState(0),
    [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (priority) {
      setVisible(true);
      return;
    }
    const element = ref.current;
    if (!element) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '300px' },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [priority, src]);
  useEffect(() => {
    if (!nextAt) return;
    const update = () => setSeconds(Math.max(0, Math.ceil((nextAt - Date.now()) / 1000)));
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [nextAt]);
  useEffect(() => {
    // 已经画出来的图不再动，缓存满了把它挤掉也一样。
    if (image) return;
    const known = cachedPoster(src);
    setImage(known);
    setState(known ? 'ready' : 'loading');
    if (known || !src || !visible) return;
    const controller = new AbortController();
    let cancelFlip = () => {};
    const started = performance.now();
    void fetchPoster(src, controller.signal, (until) => {
      if (!controller.signal.aborted) {
        setNextAt(until);
        setState('waiting');
      }
    })
      .then(async (result) => {
        if (controller.signal.aborted) return;
        setNextAt(0);
        if (!result.blob) {
          setState(result.error || 'temporary');
          recordPosterMetric({
            id: bangumiId || 0,
            state: result.error || 'temporary',
            totalMs: performance.now() - started,
            retries: result.retries,
            serverTiming: result.serverTiming,
          });
          return;
        }
        const loaded = URL.createObjectURL(result.blob);
        const decoded = new Image();
        decoded.src = loaded;
        const decodeAt = performance.now();
        try {
          await decoded.decode();
        } catch (error) {
          URL.revokeObjectURL(loaded);
          throw error;
        }
        const objectUrl = keepPoster(src, loaded);
        if (controller.signal.aborted) return;
        cancelFlip = flipTo(ref.current, () => {
          if (controller.signal.aborted) return;
          setImage(objectUrl);
          setState('ready');
        });
        const resource = performance.getEntriesByName(new URL(src, location.href).href).at(-1) as
          PerformanceResourceTiming | undefined;
        // Includes connection setup and browser scheduling; it is not pure queue time.
        const browser = resource
          ? {
              beforeRequestMs: Math.max(0, resource.requestStart - resource.fetchStart),
              dnsMs: resource.domainLookupEnd - resource.domainLookupStart,
              connectMs: resource.connectEnd - resource.connectStart,
              responseWaitMs: resource.responseStart - resource.requestStart,
              transferMs: resource.responseEnd - resource.responseStart,
              transferBytes: resource.transferSize,
              bodyBytes: resource.encodedBodySize,
            }
          : undefined;
        if (ref.current) {
          ref.current.dataset.posterMs = String(Math.round(performance.now() - started));
          ref.current.dataset.posterProtocol = resource?.nextHopProtocol || 'unknown';
          ref.current.dataset.posterRetries = String(result.retries);
          ref.current.dataset.posterTiming = result.serverTiming;
          ref.current.dataset.posterBrowser = JSON.stringify(browser);
          ref.current.dataset.posterDecodeMs = String(performance.now() - decodeAt);
        }
        recordPosterMetric({
          id: bangumiId || 0,
          state: 'ready',
          totalMs: performance.now() - started,
          decodeMs: performance.now() - decodeAt,
          browser,
          protocol: resource?.nextHopProtocol,
          retries: result.retries,
          serverTiming: result.serverTiming,
        });
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setNextAt(0);
          setState('temporary');
        }
      });
    return () => {
      controller.abort();
      cancelFlip();
    };
  }, [src, visible, attempt, bangumiId]);
  const failed = ['none', 'forbidden', 'temporary', 'network_error'].includes(state);
  // 第一帧就是团子海报；真海报画出来之后，再撤掉垫底的那张。
  const [covered, setCovered] = useState(false);
  useEffect(() => {
    if (!image) setCovered(false);
  }, [image]);
  // 每次渲染都询问，让款式按页面顺序分配，而不是按加载失败的先后
  const scene = assignDefaultPoster(bangumiId || title || url || '');
  if (subjectId && bangumiId) rememberPosterSeed(subjectId, bangumiId);
  return (
    <div
      ref={ref}
      className={`poster ${className}`}
      data-poster-state={state}
      data-poster-id={bangumiId}
    >
      {!(image && covered) && (
        // 直接嵌入图形，和卡片同一帧画出来；用 <img> 会先空一下等解码。
        <div
          className="poster-default"
          role="img"
          aria-label={(title ? title + ' ' : '') + '默认海报'}
          aria-hidden={image ? true : undefined}
          dangerouslySetInnerHTML={defaultPosterHtml(scene)}
        />
      )}
      {image ? (
        <img
          className="poster-arrive"
          src={image}
          alt={title ? title + ' 海报' : '番剧海报'}
          decoding="sync"
          onLoad={() => setCovered(true)}
        />
      ) : failed && src ? (
        <div className="poster-empty">
          {state !== 'none' && state !== 'forbidden' && (
            <button
              type="button"
              className="poster-retry"
              aria-label={`重新加载${title ? title + ' 的' : ''}海报`}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setAttempt((n) => n + 1);
              }}
            >
              <RefreshCw size={14} strokeWidth={2.6} aria-hidden="true" />
            </button>
          )}
        </div>
      ) : state === 'waiting' ? (
        <span className="sr-only">{seconds}秒后重试</span>
      ) : null}
    </div>
  );
}

/** 默认海报翻过去，翻回来就是真海报。屏幕外或不播动画时直接换。 */
function flipTo(el: HTMLElement | null, swap: () => void) {
  if (!el || still() || !inView(el.getBoundingClientRect())) {
    swap();
    return () => {};
  }
  return posterFlips.add({
    at: () => mid(el),
    run() {
      const own = getComputedStyle(el).transform,
        rest = own === 'none' ? '' : ` ${own}`;
      const turn = (t: string) => ({ transform: `perspective(700px)${t}${rest}` });
      void play(el, [turn(''), turn(' rotateY(90deg) scale(1.05)')], 85, {
        easing: 'ease-in',
        fill: 'both',
      }).then(() => {
        flushSync(swap);
        stop(el);
        void play(
          el,
          [
            turn(' rotateY(-90deg) scale(1.05)'),
            { ...turn(' rotateY(10deg)'), offset: 0.65 },
            turn(''),
          ],
          135,
        );
      });
    },
  });
}

/** 只有团子海报的占位，不请求真海报。 */
export function StandInPoster({ scene }: { scene: number }) {
  return (
    <div className="poster">
      <div className="poster-default" dangerouslySetInnerHTML={defaultPosterHtml(scene)} />
    </div>
  );
}
/** 详情页资料没回来时的占位。这部番的海报已经看过就接着显示，没看过才放团子。 */
export function DetailSkeleton({ subjectId }: { subjectId: string }) {
  const [scene] = useState(() => subjectDefaultPoster(subjectId));
  const [seen] = useState(() => {
    const id = subjectPosterId(subjectId);
    return id && cachedPoster(posterSrc(id)) ? id : null;
  });
  return (
    <div className="detail-page" role="status" aria-label="正在加载" aria-busy="true">
      <div className="detail-hero" aria-hidden="true">
        <div className="detail-poster">
          <span className="tape" />
          {seen ? <Poster bangumiId={seen} priority /> : <StandInPoster scene={scene} />}
        </div>
        <div className="detail-info">
          <span className="skeleton-line short" />
          <span className="skeleton-line title" />
          <span className="skeleton-line" />
          <span className="skeleton-line short" />
        </div>
      </div>
    </div>
  );
}
/** 放送表的占位。 */
export function AiringSkeleton() {
  const [scenes] = useState(() => upcomingDefaultPosters(6));
  return (
    <div role="status" aria-label="正在加载" aria-busy="true" className="airing-grid is-skeleton">
      {scenes.map((scene, n) => (
        <div className="airing-card card card-shadow" aria-hidden="true" key={n}>
          <div className="airing-poster">
            <StandInPoster scene={scene} />
          </div>
          <div className="airing-info">
            <span className="skeleton-line short" />
            <span className="skeleton-line" />
          </div>
        </div>
      ))}
    </div>
  );
}
/** 番剧列表的占位：数据没回来时，海报位先摆好团子海报。 */
export function PosterGridSkeleton({ className = '' }: { className?: string }) {
  const [scenes] = useState(() => upcomingDefaultPosters(15));
  return (
    <div
      role="status"
      aria-label="正在加载"
      aria-busy="true"
      className={`catalog-grid poster-grid-skeleton ${className}`}
    >
      {scenes.map((scene, n) => (
        <div className="catalog-card" aria-hidden="true" key={n}>
          <div className="catalog-poster">
            <StandInPoster scene={scene} />
          </div>
          <div className="catalog-card-body">
            <span className="skeleton-line" />
            <span className="skeleton-line short" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** 五只观感团子：轮廓、眼睛和颜色都不同，色弱用户也能分辨。seat 为真时按视觉中心居中。 */
export function FeelFace({
  value,
  size = 20,
  seat = false,
}: {
  value: Feeling;
  size?: number;
  seat?: boolean;
}) {
  const index = feelings.findIndex((f) => f.value === value);
  if (index < 0) return null;
  const shape = FEEL_SHAPES[index];
  const draw = (part: Shape, key: number) => (
    <path
      key={key}
      d={part.d}
      fill={part.fill ?? 'none'}
      stroke={part.stroke}
      strokeWidth={part.width}
      opacity={part.opacity}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  );
  const [x, y, k] = shape.seat,
    w = 48 / k;
  return (
    <svg
      width={size}
      height={size}
      viewBox={seat ? `${x - w / 2} ${y - w / 2} ${w} ${w}` : '0 0 48 48'}
      aria-hidden="true"
      className="feel-face"
    >
      <g className="fd-all">
        <path
          d={shape.body.d}
          fill={shape.skin}
          stroke={shape.body.stroke}
          strokeWidth="2.8"
          strokeLinejoin="round"
        />
        <g className="fd-eyes">{shape.eyes.map(draw)}</g>
        {shape.cheeks?.map(draw)}
        {shape.extra && <g className="fd-extra">{draw(shape.extra, 0)}</g>}
      </g>
    </svg>
  );
}
export function Feel({ value }: { value: Feeling | null | undefined }) {
  const index = feelings.findIndex((f) => f.value === value);
  return index >= 0 ? (
    <span className={`feel feel-${index}`}>
      <FeelFace value={feelings[index].value} size={20} />
      {feelings[index].label}
    </span>
  ) : null;
}
export function SectionTitle({ title, en }: { title: string; en: string }) {
  return (
    <div>
      <p className="eyebrow">{en}</p>
      <h2 className="section-title">{title}</h2>
    </div>
  );
}
export function Empty({
  title = '还没有记录',
  description,
  children,
}: {
  title?: string;
  description?: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="empty">
      <DangoLogo size={56} />
      <h3>{title}</h3>
      {description && <p>{description}</p>}
      {children}
    </div>
  );
}
export function ErrorNotice({ message, retry }: { message: string; retry?: () => void }) {
  return (
    <div className="alert" role="alert">
      <p>{message}</p>
      {retry && (
        <Button type="button" variant="ghost" onClick={retry}>
          <RefreshCw size={15} />
          重试
        </Button>
      )}
    </div>
  );
}
export function Skeleton() {
  return (
    <div role="status" aria-label="正在加载" aria-busy="true" className="skeleton-layout">
      {[1, 2, 3, 4, 5].map((n) => (
        <div className={`skeleton ${n === 1 ? 'h-12 w-2/3' : 'h-16 w-full'}`} key={n} />
      ))}
    </div>
  );
}
