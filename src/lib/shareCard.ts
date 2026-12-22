import { api } from './api';
import { feelings, type Feeling } from '../types';
import { feelLayers } from '../motion/feelShapes';
import type { YearStats } from './community';

/** POST /api/me/share-card 的三种响应。接口只返回当前账号自己的资料。 */
export interface CardSubject {
  id: string;
  title: string;
  posterPath: string | null;
}
interface Brand {
  siteName: string;
  siteUrl: string;
}
export type CurveCard = Brand & {
  kind: 'curve';
  subject: CardSubject;
  points: { episodeId: string; episodeNumber: number; feeling: Feeling | null }[];
};
export type EpisodeCard = Brand & {
  kind: 'episode';
  subject: CardSubject;
  episodeNumber: number;
  episodeTitle: string;
  feeling: Feeling | null;
  hasText: boolean;
  spoiler: boolean;
  spoilerUnknown: boolean;
  title?: string;
  body?: string;
};
export type YearCard = Brand & { kind: 'year' } & YearStats;
export type ShareCardData = CurveCard | EpisodeCard | YearCard;

export type ShareRequest =
  | { kind: 'curve'; subjectId: string }
  | { kind: 'episode'; noteId: string; includeText?: boolean; includePotentialSpoilers?: boolean }
  | { kind: 'year'; year: number };

export function fetchShareCard(
  accountId: string | null,
  request: ShareRequest,
  signal?: AbortSignal,
) {
  return api<ShareCardData>('/api/me/share-card', {
    method: 'POST',
    body: request,
    accountId,
    signal,
  });
}

// ===== 绘制 =====
// 卡片固定用亮色手账配色，与网站暗色模式无关，保存后在任何相册里都一样。
export const CARD_W = 1080;
export const CARD_H = 1440;
const INK = '#1F2340';
const MUTED = '#4A5078';
const PAPER = '#FFFBEA';
const DOT = '#EADFB8';
const SURFACE = '#FFFFFF';
const BRAND = '#3A5BD9';
const FEEL_BG = ['#C3B1E4', '#A6D0EE', '#EFE2C4', '#F2A0B2', '#FFDC5E'];
const DISPLAY = '"ZCOOL KuaiLe", "Noto Sans SC", "Microsoft YaHei", sans-serif';
const SANS = '"Noto Sans SC", "Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", sans-serif';
const PAD = 72;

type Ctx = CanvasRenderingContext2D;
const feelIndex = (f: Feeling | null | undefined) =>
  f ? feelings.findIndex((x) => x.value === f) : -1;

/** 粗略去掉 Markdown 记号，卡片上只放纯文字。 */
export function plainText(markdown: string) {
  return markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/(\*\*|__|\*|_|~~|`)/g, '')
    .replace(/\|\|/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 按字符折行（中文没有空格可断），超出行数时末行加省略号。 */
export function wrapText(
  measure: (text: string) => number,
  text: string,
  width: number,
  maxLines: number,
) {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const char of Array.from(paragraph)) {
      if (measure(line + char) > width && line) {
        lines.push(line);
        line = char.trimStart();
      } else line += char;
    }
    lines.push(line);
  }
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  let last = kept[maxLines - 1];
  while (last && measure(last + '……') > width) last = Array.from(last).slice(0, -1).join('');
  kept[maxLines - 1] = last + '……';
  return kept;
}

function roundRect(ctx: Ctx, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}
/** 手账贴纸：粗描边加右下实色投影。 */
function sticker(ctx: Ctx, x: number, y: number, w: number, h: number, r: number, fill: string) {
  roundRect(ctx, x + 8, y + 8, w, h, r);
  ctx.fillStyle = INK;
  ctx.fill();
  roundRect(ctx, x, y, w, h, r);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = INK;
  ctx.stroke();
}
function text(ctx: Ctx, value: string, x: number, y: number, font: string, color = INK) {
  ctx.font = font;
  ctx.fillStyle = color;
  ctx.fillText(value, x, y);
}
function face(ctx: Ctx, index: number, cx: number, cy: number, size: number) {
  const scale = size / 48;
  ctx.save();
  ctx.translate(cx - size / 2, cy - size / 2);
  ctx.scale(scale, scale);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const part of feelLayers(index)) {
    const path = new Path2D(part.d);
    ctx.globalAlpha = part.opacity ?? 1;
    if (part.fill) {
      ctx.fillStyle = part.fill;
      ctx.fill(path);
    }
    if (part.stroke) {
      ctx.strokeStyle = part.stroke;
      ctx.lineWidth = part.width ?? 2;
      ctx.stroke(path);
    }
  }
  ctx.restore();
}
function dango(ctx: Ctx, x: number, y: number, size: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size / 48, size / 48);
  const body = new Path2D(
    'M11.3 37C6.4 37 4 33.7 4 28.7C4 18 13.3 11 24 11C34.7 11 44 18 44 28.7C44 33.7 41.6 37 36.7 37Z',
  );
  ctx.fillStyle = '#E89AA8';
  ctx.fill(body);
  ctx.lineWidth = 2.2;
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#A9506A';
  ctx.stroke(body);
  ctx.lineCap = 'round';
  ctx.lineWidth = 2.1;
  ctx.strokeStyle = '#3A2A2E';
  ctx.stroke(new Path2D('M13.7 19.6L14.3 27.1M18.7 19.6L19.3 27.1'));
  ctx.restore();
}

function background(ctx: Ctx) {
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, CARD_W, CARD_H);
  ctx.fillStyle = DOT;
  for (let y = 24; y < CARD_H; y += 36)
    for (let x = 24; x < CARD_W; x += 36) {
      ctx.beginPath();
      ctx.arc(x, y, 2.4, 0, Math.PI * 2);
      ctx.fill();
    }
}
function footer(ctx: Ctx, brand: Brand) {
  const y = CARD_H - 112;
  ctx.strokeStyle = INK;
  ctx.lineWidth = 3;
  ctx.setLineDash([14, 10]);
  ctx.beginPath();
  ctx.moveTo(PAD, y - 28);
  ctx.lineTo(CARD_W - PAD, y - 28);
  ctx.stroke();
  ctx.setLineDash([]);
  dango(ctx, PAD - 6, y - 12, 76);
  text(ctx, brand.siteName, PAD + 82, y + 30, `40px ${DISPLAY}`);
  ctx.textAlign = 'right';
  text(ctx, brand.siteUrl.replace(/^https?:\/\//, ''), CARD_W - PAD, y + 28, `26px ${SANS}`, MUTED);
  ctx.textAlign = 'left';
}

/** 海报区。图片缺失时画一张纯文字的书脊贴纸，卡片照样成立。 */
function poster(
  ctx: Ctx,
  image: CanvasImageSource | null,
  title: string,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  sticker(ctx, x, y, w, h, 22, '#E3E9FF');
  ctx.save();
  roundRect(ctx, x, y, w, h, 22);
  ctx.clip();
  if (image) {
    const iw = (image as HTMLImageElement).naturalWidth || w;
    const ih = (image as HTMLImageElement).naturalHeight || h;
    const scale = Math.max(w / iw, h / ih);
    ctx.drawImage(
      image,
      x + (w - iw * scale) / 2,
      y + (h - ih * scale) / 2,
      iw * scale,
      ih * scale,
    );
  } else {
    ctx.font = `44px ${DISPLAY}`;
    ctx.fillStyle = INK;
    const lines = wrapText((t) => ctx.measureText(t).width, title, w - 48, 5);
    lines.forEach((line, i) => ctx.fillText(line, x + 24, y + 70 + i * 56));
  }
  ctx.restore();
  roundRect(ctx, x, y, w, h, 22);
  ctx.lineWidth = 4;
  ctx.strokeStyle = INK;
  ctx.stroke();
}

function header(ctx: Ctx, data: CurveCard | EpisodeCard, image: CanvasImageSource | null) {
  const pw = 300,
    ph = 424;
  poster(ctx, image, data.subject.title, PAD, PAD, pw, ph);
  const x = PAD + pw + 48,
    width = CARD_W - PAD - x;
  const tag = data.kind === 'curve' ? '观感曲线' : `EP.${data.episodeNumber}`;
  ctx.font = `30px ${DISPLAY}`;
  const tw = ctx.measureText(tag).width + 44;
  sticker(ctx, x, PAD + 6, tw, 56, 28, data.kind === 'curve' ? '#FFF2C4' : '#FFE1EC');
  text(ctx, tag, x + 22, PAD + 46, `30px ${DISPLAY}`);
  ctx.font = `60px ${DISPLAY}`;
  const titleLines = wrapText((t) => ctx.measureText(t).width, data.subject.title, width, 3);
  titleLines.forEach((line, i) => text(ctx, line, x, PAD + 150 + i * 74, `60px ${DISPLAY}`));
  let y = PAD + 150 + titleLines.length * 74;
  if (data.kind === 'episode') {
    ctx.font = `32px ${SANS}`;
    const sub = `第 ${data.episodeNumber} 话${data.episodeTitle ? ` · ${data.episodeTitle}` : ''}`;
    wrapText((t) => ctx.measureText(t).width, sub, width, 2).forEach((line, i) =>
      text(ctx, line, x, y + 10 + i * 44, `32px ${SANS}`, MUTED),
    );
  } else {
    const rated = data.points.filter((p) => p.feeling).length;
    text(ctx, `已记 ${rated} / ${data.points.length} 话的观感`, x, y + 10, `32px ${SANS}`, MUTED);
  }
  return PAD + ph;
}

function drawCurve(ctx: Ctx, data: CurveCard, image: CanvasImageSource | null) {
  const top = header(ctx, data, image) + 64;
  const boxX = PAD,
    boxW = CARD_W - PAD * 2,
    boxH = 600;
  sticker(ctx, boxX, top, boxW, boxH, 28, SURFACE);
  const left = boxX + 120,
    right = boxX + boxW - 56,
    chartTop = top + 70,
    chartBottom = top + boxH - 110;
  const levelY = (index: number) => chartBottom - (index / 4) * (chartBottom - chartTop);
  // 五档横线，左侧标观感表情
  for (let i = 0; i < 5; i++) {
    const y = levelY(i);
    ctx.strokeStyle = '#D6E0FF';
    ctx.lineWidth = 2;
    ctx.setLineDash([8, 10]);
    ctx.beginPath();
    ctx.moveTo(left, y);
    ctx.lineTo(right, y);
    ctx.stroke();
    ctx.setLineDash([]);
    face(ctx, i, boxX + 64, y, 46);
  }
  const n = data.points.length;
  const xAt = (i: number) => (n <= 1 ? (left + right) / 2 : left + (i / (n - 1)) * (right - left));
  const dot = Math.max(10, Math.min(26, ((right - left) / Math.max(n, 1)) * 0.42));
  // 相邻两话都有观感才连线；中间空着的话断开，不替用户补数据。
  ctx.strokeStyle = INK;
  ctx.lineWidth = 5;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  for (let i = 1; i < n; i++) {
    const a = feelIndex(data.points[i - 1].feeling),
      b = feelIndex(data.points[i].feeling);
    if (a < 0 || b < 0) continue;
    ctx.beginPath();
    ctx.moveTo(xAt(i - 1), levelY(a));
    ctx.lineTo(xAt(i), levelY(b));
    ctx.stroke();
  }
  data.points.forEach((p, i) => {
    const index = feelIndex(p.feeling);
    ctx.beginPath();
    if (index < 0) {
      ctx.arc(xAt(i), chartBottom + 44, 5, 0, Math.PI * 2);
      ctx.fillStyle = '#C9CEE6';
      ctx.fill();
      return;
    }
    ctx.arc(xAt(i), levelY(index), dot, 0, Math.PI * 2);
    ctx.fillStyle = FEEL_BG[index];
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = INK;
    ctx.stroke();
  });
  // 横轴：首、尾和大约每五分之一处标话数
  ctx.textAlign = 'center';
  const step = Math.max(1, Math.ceil(n / 6));
  data.points.forEach((p, i) => {
    // 末尾一格总标出来，前一个刻度离它太近时让位，避免数字挤在一起。
    if ((i % step === 0 && i <= n - 1 - step) || i === n - 1)
      text(ctx, String(p.episodeNumber), xAt(i), top + boxH - 30, `26px ${SANS}`, MUTED);
  });
  ctx.textAlign = 'left';

  // 统计：神回与好看的话数
  const counts = feelings.map((f) => data.points.filter((p) => p.feeling === f.value).length);
  const y = top + boxH + 64;
  let x = PAD;
  ctx.font = `30px ${SANS}`;
  for (let i = 4; i >= 0; i--) {
    if (!counts[i]) continue;
    const label = `${feelings[i].label} ${counts[i]}`;
    const w = ctx.measureText(label).width + 84;
    if (x + w > CARD_W - PAD) break;
    sticker(ctx, x, y, w, 60, 30, FEEL_BG[i]);
    face(ctx, i, x + 34, y + 30, 36);
    text(ctx, label, x + 60, y + 41, `bold 28px ${SANS}`);
    x += w + 20;
  }
}

function feelingSticker(ctx: Ctx, index: number, cx: number, cy: number, size: number) {
  const label = feelings[index].label;
  const font = `${size}px ${DISPLAY}`;
  ctx.font = font;
  const h = size * 1.9,
    w = ctx.measureText(label).width + size * 3;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(-0.04);
  sticker(ctx, -w / 2, -h / 2, w, h, h / 2, FEEL_BG[index]);
  face(ctx, index, -w / 2 + size * 1.1, 0, size * 1.25);
  text(ctx, label, -w / 2 + size * 2, size * 0.35, font);
  ctx.restore();
  return w;
}

/** 没有正文时：五档观感排成一行，选中的一档放大，其余淡出，画面不留大片空白。 */
function feelingScale(ctx: Ctx, index: number, top: number, bottom: number) {
  const boxH = bottom - top;
  sticker(ctx, PAD, top, CARD_W - PAD * 2, boxH, 28, SURFACE);
  const cy = top + boxH * 0.42;
  ctx.textAlign = 'center';
  text(ctx, '这一话，我的观感是', CARD_W / 2, top + 92, `40px ${DISPLAY}`, MUTED);
  ctx.textAlign = 'left';
  const slot = (CARD_W - PAD * 2 - 80) / 5;
  feelings.forEach((f, i) => {
    const cx = PAD + 40 + slot * i + slot / 2;
    if (i === index) return;
    ctx.globalAlpha = 0.35;
    face(ctx, i, cx, cy + boxH * 0.3, 64);
    ctx.globalAlpha = 1;
  });
  feelingSticker(ctx, index, CARD_W / 2, cy, 88);
  // 被选中的一档在刻度行里用实心标出
  const cx = PAD + 40 + slot * index + slot / 2;
  face(ctx, index, cx, cy + boxH * 0.3, 80);
  ctx.beginPath();
  ctx.arc(cx, cy + boxH * 0.3 + 62, 7, 0, Math.PI * 2);
  ctx.fillStyle = INK;
  ctx.fill();
}

function drawEpisode(ctx: Ctx, data: EpisodeCard, image: CanvasImageSource | null) {
  const top = header(ctx, data, image) + 64;
  const bottom = CARD_H - 190;
  const index = feelIndex(data.feeling);
  const hasBody = !!(data.title?.trim() || data.body?.trim());
  if (!hasBody) {
    if (index >= 0) feelingScale(ctx, index, top, bottom);
    else {
      ctx.textAlign = 'center';
      text(ctx, '看完了这一话。', CARD_W / 2, (top + bottom) / 2, `56px ${DISPLAY}`);
      ctx.textAlign = 'left';
    }
    return;
  }
  // 有正文：观感贴纸在上，正文卡在下；正文短时整组在剩余空间里居中，不撑出大片空白。
  const width = CARD_W - PAD * 2 - 96;
  ctx.font = `44px ${DISPLAY}`;
  const titleLines = data.title?.trim()
    ? wrapText((t) => ctx.measureText(t).width, data.title.trim(), width, 2)
    : [];
  const titleH = titleLines.length ? titleLines.length * 58 + 14 : 0;
  const stickerH = index >= 0 ? 160 : 0;
  const maxBox = bottom - top - stickerH;
  ctx.font = `32px ${SANS}`;
  const bodyLines = wrapText(
    (t) => ctx.measureText(t).width,
    plainText(data.body || ''),
    width,
    Math.max(1, Math.floor((maxBox - 116 - titleH) / 50)),
  ).filter((line, i, all) => line || i < all.length - 1);
  const boxH = Math.min(maxBox, 116 + titleH + bodyLines.length * 50);
  const groupTop = top + Math.max(0, (maxBox - boxH) / 2);
  if (index >= 0) {
    ctx.font = `60px ${DISPLAY}`;
    const w = ctx.measureText(feelings[index].label).width + 180;
    feelingSticker(ctx, index, PAD + w / 2, groupTop + 58, 60);
  }
  const boxTop = groupTop + stickerH;
  sticker(ctx, PAD, boxTop, CARD_W - PAD * 2, boxH, 28, SURFACE);
  let y = boxTop + 76;
  for (const line of titleLines) {
    text(ctx, line, PAD + 48, y, `44px ${DISPLAY}`);
    y += 58;
  }
  if (titleLines.length) y += 14;
  for (const line of bodyLines) {
    text(ctx, line, PAD + 48, y, `32px ${SANS}`);
    y += 50;
  }
}

function drawYear(ctx: Ctx, data: YearCard) {
  text(ctx, `${data.year}`, PAD, PAD + 120, `140px ${DISPLAY}`);
  ctx.font = `140px ${DISPLAY}`;
  const yw = ctx.measureText(String(data.year)).width;
  text(ctx, '年观感', PAD + yw + 24, PAD + 120, `64px ${DISPLAY}`);
  text(ctx, `这一年给 ${data.total} 集留下了观感`, PAD, PAD + 190, `34px ${SANS}`, MUTED);

  // 五档柱状图
  const top = PAD + 250,
    boxH = 470;
  sticker(ctx, PAD, top, CARD_W - PAD * 2, boxH, 28, SURFACE);
  const max = Math.max(1, ...feelings.map((f) => data.distribution[f.value] || 0));
  const colW = (CARD_W - PAD * 2 - 80) / 5,
    base = top + boxH - 110,
    height = boxH - 210;
  feelings.forEach((f, i) => {
    const n = data.distribution[f.value] || 0;
    const cx = PAD + 40 + colW * i + colW / 2;
    const h = Math.max(n ? 14 : 0, (n / max) * height);
    if (h) {
      roundRect(ctx, cx - colW * 0.3, base - h, colW * 0.6, h, 14);
      ctx.fillStyle = FEEL_BG[i];
      ctx.fill();
      ctx.lineWidth = 4;
      ctx.strokeStyle = INK;
      ctx.stroke();
    }
    ctx.textAlign = 'center';
    text(ctx, String(n), cx, base - h - 16, `bold 34px ${SANS}`);
    face(ctx, i, cx, base + 46, 48);
    text(ctx, f.label, cx, base + 98, `26px ${SANS}`, MUTED);
    ctx.textAlign = 'left';
  });

  // 神回榜
  const rankTop = top + boxH + 56;
  text(ctx, '神回榜', PAD, rankTop + 40, `48px ${DISPLAY}`);
  const ranking = data.masterpieceRanking.slice(0, 5);
  if (!ranking.length) {
    text(ctx, '这一年还没有标过神回。', PAD, rankTop + 110, `32px ${SANS}`, MUTED);
    return;
  }
  ranking.forEach((row, i) => {
    const y = rankTop + 80 + i * 92;
    sticker(ctx, PAD, y, CARD_W - PAD * 2, 72, 36, i === 0 ? '#FFF2C4' : SURFACE);
    text(ctx, String(i + 1), PAD + 30, y + 49, `40px ${DISPLAY}`, i === 0 ? INK : MUTED);
    ctx.font = `bold 32px ${SANS}`;
    const [title] = wrapText((t) => ctx.measureText(t).width, row.title, CARD_W - PAD * 2 - 280, 1);
    text(ctx, title, PAD + 88, y + 47, `bold 32px ${SANS}`);
    ctx.textAlign = 'right';
    text(ctx, `${row.count} 集神回`, CARD_W - PAD - 30, y + 47, `28px ${SANS}`, MUTED);
    ctx.textAlign = 'left';
  });
}

/** 同源海报转成本地 blob 再画，避免画布被跨域图片污染而无法导出。失败时返回 null。 */
const posterCache = new Map<string, HTMLImageElement>();
export async function loadPoster(path: string | null, signal?: AbortSignal) {
  if (!path) return null;
  const cached = posterCache.get(path);
  if (cached) return cached;
  try {
    const response = await fetch(path, { signal, credentials: 'same-origin' });
    if (!response.ok || !response.headers.get('content-type')?.startsWith('image/')) return null;
    const url = URL.createObjectURL(await response.blob());
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      // 切换「附上正文」等选项会重画卡片，同一张海报不重复下载。
      posterCache.set(path, image);
      return image;
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch {
    return null;
  }
}

/** 等卡片要用的字形下载完。ZCOOL KuaiLe 按字符分片加载，传入实际文字才会取到对应分片。 */
async function ensureFonts(sample: string) {
  if (!document.fonts) return;
  try {
    await Promise.race([
      Promise.all([document.fonts.load(`40px "ZCOOL KuaiLe"`, sample)]),
      new Promise((resolve) => setTimeout(resolve, 4000)),
    ]);
  } catch {
    // 字体加载失败时退回系统字体
  }
}

/** 只收集用展示字体画的文字；正文、话标题和榜单用系统黑体，不必等网络字体。 */
function sampleText(data: ShareCardData) {
  const fixed = `0123456789${data.siteName}观感曲线年观感神回榜这一话我的是样看完了。EP.${feelings.map((f) => f.label).join('')}`;
  if (data.kind === 'year') return fixed;
  return fixed + data.subject.title + (data.kind === 'episode' ? data.title || '' : '');
}

/** 画出卡片画布。画布本身可直接当预览显示；PNG 编码较慢（约 1 秒），另用 cardBlob 在后台完成。 */
export async function renderShareCard(data: ShareCardData, image: CanvasImageSource | null) {
  await ensureFonts(sampleText(data));
  const canvas = document.createElement('canvas');
  canvas.width = CARD_W;
  canvas.height = CARD_H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('浏览器不支持生成图片');
  ctx.textBaseline = 'alphabetic';
  background(ctx);
  if (data.kind === 'curve') drawCurve(ctx, data, image);
  else if (data.kind === 'episode') drawEpisode(ctx, data, image);
  else drawYear(ctx, data);
  footer(ctx, data);
  return canvas;
}

export function cardBlob(canvas: HTMLCanvasElement) {
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('图片生成失败'))),
      'image/png',
    ),
  );
}

export function shareFileName(data: ShareCardData) {
  const base =
    data.kind === 'year'
      ? `${data.year}年观感`
      : data.kind === 'curve'
        ? `${data.subject.title}-观感曲线`
        : `${data.subject.title}-第${data.episodeNumber}话`;
  return `团子手记-${base.replace(/[\\/:*?"<>|]/g, '_')}.png`;
}
