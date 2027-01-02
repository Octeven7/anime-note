/**
 * 默认海报：番剧自己的海报没加载出来时使用，主角是团子家族。
 * 全部是随脚本下发的 SVG 字符串，断网也能显示，不产生额外请求。画布 300×400（3:4）。
 */

const INK = '#3A2A2E';
const BODY =
  'M49.2 148C29.6 148 20 134.7 20 114.7C20 71.9 57.2 44 100 44C142.8 44 180 71.9 180 114.7C180 134.7 170.4 148 150.8 148Z';

const line = (d: string, color: string, width: number, extra = '') =>
  `<path d="${d}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" ${extra}/>`;
const shape = (d: string, fill: string, extra = '') => `<path d="${d}" fill="${fill}" ${extra}/>`;
const dot = (x: number, y: number, r: number, fill: string, extra = '') =>
  `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}" ${extra}/>`;
const oval = (x: number, y: number, rx: number, ry: number, fill: string, extra = '') =>
  `<ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}" fill="${fill}" ${extra}/>`;
const box = (x: number, y: number, w: number, h: number, fill: string, r = 0, extra = '') =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" ${extra}/>`;
const at = (x: number, y: number, body: string, scale = 1, rotate = 0) =>
  `<g transform="translate(${x} ${y}) rotate(${rotate}) scale(${scale})">${body}</g>`;
/** 固定的伪随机散点，保证每次画出来都一样 */
const scatter = (n: number, seed: number, draw: (x: number, y: number, i: number) => string) =>
  Array.from({ length: n }, (_, i) =>
    draw((i * 97 + seed * 53) % 300, (i * i * 31 + i * 59 + seed * 17) % 400, i),
  ).join('');
const stars = (n: number, seed: number, maxY: number, color = '#FFF6D6') =>
  scatter(n, seed, (x, y, i) => dot(x, y % maxY, i % 4 ? 1.4 : 2.4, color));
const sparkle = (x: number, y: number, s: number, color = '#FFE79A') =>
  at(x, y, shape('M0 -10Q1.6 -1.6 10 0Q1.6 1.6 0 10Q-1.6 1.6 -10 0Q-1.6 -1.6 0 -10Z', color), s);
const cloud = (x: number, y: number, s: number, color = '#fff', opacity = 1) =>
  at(
    x,
    y,
    `<g fill="${color}" opacity="${opacity}"><circle cx="0" cy="0" r="18"/><circle cx="24" cy="-10" r="24"/><circle cx="52" cy="-2" r="18"/><rect x="-18" y="-2" width="88" height="20" rx="10"/></g>`,
    s,
  );

const eye = (x: number) => line(`M${x} 80l2.6 29`, INK, 8.2);
const shut = (x: number) => line(`M${x} 94q10 10 20 0`, INK, 6.5);
const joy = (x: number) => line(`M${x} 100q10-18 20 0`, INK, 7);
const blush = (a: number, b: number) =>
  oval(a, 115, 10, 6, '#F2738F', 'opacity=".42"') + oval(b, 115, 10, 6, '#F2738F', 'opacity=".42"');
const FAMILY = {
  momo: ['#E89AA8', '#A9506A', eye(60) + eye(80) + blush(46, 98)],
  milk: ['#F6EFDF', '#B5A383', eye(86) + eye(112) + blush(68, 132)],
  matcha: ['#B8DBA4', '#5C8F4C', shut(72) + shut(108) + blush(70, 130)],
  soda: ['#A6D0EE', '#4A83B2', eye(112) + eye(134) + blush(100, 152)],
  lemon: ['#F9DE85', '#BE962A', joy(72) + joy(108) + blush(66, 134)],
  taro: [
    '#CCB8EA',
    '#7860A6',
    eye(75) +
      eye(121) +
      `<g fill="#fff" fill-opacity=".3" stroke="#4A3A5E" stroke-width="4.4"><circle cx="76" cy="94" r="21"/><circle cx="124" cy="94" r="21"/><path d="M97 93h6"/></g>`,
  ],
  orange: [
    '#F8B78A',
    '#C2683A',
    oval(80, 95, 9, 11.5, INK) +
      oval(116, 95, 9, 11.5, INK) +
      dot(83, 90, 3.6, '#fff') +
      dot(119, 90, 3.6, '#fff') +
      blush(60, 136),
  ],
  cocoa: ['#C9A27E', '#7D5536', shut(78) + shut(112) + blush(74, 134)],
} as const;
const SPROUT = shape(
  'M100 46V26M100 31C91 20 78 22 78 30C86 37 95 36 100 31ZM100 26C110 13 125 16 124 25C115 32 105 31 100 26Z',
  '#8CC47A',
  'stroke="#4F7F43" stroke-width="3.6" stroke-linejoin="round"',
);
/** 以团子底边中点为锚点摆放；under 画在身后，over 画在身上，坐标沿用 200×170 的团子画布 */
function dango(
  who: keyof typeof FAMILY,
  x: number,
  y: number,
  scale: number,
  { rotate = 0, under = '', over = '' } = {},
) {
  const [skin, edge, face] = FAMILY[who];
  const body =
    under +
    (who === 'matcha' ? SPROUT : '') +
    `<path d="${BODY}" fill="${skin}" stroke="${edge}" stroke-width="5.4" stroke-linejoin="round"/>` +
    face +
    over;
  return `<g transform="translate(${x} ${y}) rotate(${rotate}) scale(${scale}) translate(-100 -148)">${body}</g>`;
}
const sky = (...colors: string[]) =>
  `<linearGradient id="s" x2="0" y2="1">${colors
    .map((c, i) => `<stop offset="${(i / (colors.length - 1)).toFixed(2)}" stop-color="${c}"/>`)
    .join('')}</linearGradient><rect width="300" height="400" fill="url(#s)"/>`;

const lastTrain = () =>
  sky('#1B2456', '#3A4C9C', '#8D7CC4') +
  stars(34, 2, 210) +
  dot(222, 78, 36, '#FFE9A8') +
  dot(210, 70, 6, '#F4D888') +
  dot(233, 90, 9, '#F4D888') +
  cloud(26, 122, 0.8, '#C9C6F2', 0.35) +
  shape('M0 262Q60 214 126 250T300 226V400H0Z', '#2B3778') +
  shape('M0 286Q90 256 170 284T300 270V400H0Z', '#1F2A60') +
  box(-12, 222, 250, 104, '#F4EFE2', 22, 'stroke="#1F2340" stroke-width="5"') +
  box(-12, 286, 248, 14, '#4A83B2') +
  [14, 158]
    .map((x) => box(x, 242, 56, 34, '#FFE08A', 8, 'stroke="#1F2340" stroke-width="4"'))
    .join('') +
  box(82, 236, 66, 62, '#FFE08A', 10, 'stroke="#1F2340" stroke-width="4"') +
  dango('soda', 116, 297, 0.36) +
  dot(226, 306, 7, '#FFF6C9') +
  shape('M234 300L300 286V340L234 312Z', '#FFF3B8', 'opacity=".5"') +
  [30, 74, 156, 200].map((x) => dot(x, 330, 13, '#1F2340') + dot(x, 330, 5, '#8E96C4')).join('') +
  line('M0 346H300', '#C3C8EE', 5) +
  scatter(9, 1, (_, __, i) => box(i * 36 - 6, 352, 20, 9, '#5A5F94', 3)) +
  box(0, 368, 300, 32, '#151C46');

const morning = () =>
  sky('#FCE9C4', '#FBDDB4') +
  box(48, 34, 204, 178, '#BFE3F5', 10, 'stroke="#9A6B43" stroke-width="8"') +
  dot(196, 84, 26, '#FFF1B0') +
  cloud(72, 118, 0.7) +
  shape('M52 176Q104 140 158 172T248 164V208H52Z', '#93C48A') +
  line('M150 36V210M50 122H250', '#9A6B43', 6) +
  shape('M30 24H94Q88 130 56 224H30Z', '#F3A6B0') +
  shape('M270 24H206Q212 130 244 224H270Z', '#F3A6B0') +
  line(
    'M46 30Q50 130 40 220M66 30Q66 120 50 220M254 30Q250 130 260 220M234 30Q234 120 250 220',
    '#DB8394',
    3,
  ) +
  line('M20 24H280', '#9A6B43', 9) +
  shape('M70 34L196 34L286 400H40Z', '#FFF8DC', 'opacity=".28"') +
  box(0, 292, 300, 108, '#D9A873') +
  line('M0 326H300M0 362H300M90 292V326M210 326V362M130 362V400', '#BF8B58', 3) +
  box(34, 286, 88, 34, '#fff', 16, 'stroke="#B7C4DA" stroke-width="4"') +
  dango('matcha', 132, 324, 0.68, { rotate: -5 }) +
  shape(
    'M52 326Q92 282 164 296T284 314Q292 352 276 366H60Q44 350 52 326Z',
    '#7FAFD6',
    'stroke="#4B78A3" stroke-width="5"',
  ) +
  scatter(7, 3, (_, __, i) => dot(84 + i * 29, 326 + (i % 2) * 20, 6, '#DCEEFA')) +
  line('M206 224h20l-20 20h20M238 196h14l-14 15h14', '#5C8F4C', 5) +
  box(248, 262, 30, 32, '#E2475F', 6, 'stroke="#8E2438" stroke-width="3"') +
  dot(263, 277, 9, '#fff') +
  line('M263 277V271M263 277h5', INK, 2.4);

const afterSchool = () =>
  sky('#6E4C8F', '#F0796B', '#FFC36E') +
  dot(150, 212, 70, '#FFE79A', 'opacity=".45"') +
  dot(150, 212, 52, '#FFF0B4') +
  cloud(18, 96, 0.8, '#FFD2B0', 0.75) +
  cloud(196, 142, 0.7, '#FFD2B0', 0.65) +
  shape('M0 262h34v-34h30v22h28v-46h34v52h36v-24h26v20h30v-44h32v34h50V400H0Z', '#7C3F66') +
  scatter(14, 4, (_, __, i) => box(12 + i * 21, 250 + ((i * 13) % 26), 6, 9, '#FFCF7D')) +
  line('M250 60V330M222 82h56M228 100h44', '#40264D', 7) +
  line('M0 60Q120 118 226 82T300 74M0 88Q130 138 230 100T300 96', '#40264D', 2.6) +
  line('M58 56q8-9 16 0q8-9 16 0M100 34q6-7 12 0q6-7 12 0', '#40264D', 4) +
  box(0, 318, 300, 82, '#4C2A52') +
  line(
    'M0 270H300M0 294H300' + Array.from({ length: 13 }, (_, i) => `M${i * 25} 262V322`).join(''),
    '#5F3763',
    4,
  ) +
  dango('lemon', 134, 368, 0.72, {
    over:
      shape('M44 140Q100 158 156 140L150 158H50Z', '#3F5FA8') +
      shape('M88 146h24l-6 26-6 6-6-6z', '#E2475F'),
  }) +
  box(222, 338, 50, 36, '#8A4B35', 7, 'stroke="#40264D" stroke-width="4"') +
  line('M236 338v-10h22v10M222 354h50', '#40264D', 4) +
  sparkle(58, 270, 0.9) +
  sparkle(214, 262, 0.7);

const detective = () =>
  sky('#3B2F66', '#6A559E', '#A78FCF') +
  shape('M66 42A28 28 0 1 0 94 74A24 24 0 0 1 66 42Z', '#F3E9C7') +
  shape('M0 190h40v-50h46v34h30v-64h44v80h40v-46h44v30h56V400H0Z', '#2C2350') +
  scatter(20, 6, (x, y, i) =>
    box(8 + ((i * 37) % 280), 196 + (y % 72), 9, 12, i % 3 ? '#4B3D7C' : '#FFD77A', 2),
  ) +
  line('M236 330V132Q236 108 212 108H198', '#1C1638', 8) +
  shape('M176 122Q180 100 200 100T224 122Z', '#1C1638') +
  shape('M180 122H220L280 344H90Z', '#FFE79A', 'opacity=".36"') +
  oval(184, 346, 112, 20, '#FFE79A', 'opacity=".5"') +
  box(0, 330, 300, 70, '#40336E') +
  oval(170, 350, 116, 22, '#F1D98E', 'opacity=".55"') +
  [
    [34, 384],
    [66, 372],
    [98, 384],
  ]
    .map(([x, y]) => oval(x, y, 9, 5, '#241C46', 'transform="rotate(-18 ' + x + ' ' + y + ')"'))
    .join('') +
  dango('taro', 172, 356, 0.74, {
    over:
      shape(
        'M38 78Q46 18 100 18T162 78Q100 58 38 78Z',
        '#9A6B43',
        'stroke="#5F3F28" stroke-width="5"',
      ) +
      shape(
        'M18 86Q100 48 182 86Q176 98 158 88Q100 70 42 88Q24 98 18 86Z',
        '#B98455',
        'stroke="#5F3F28" stroke-width="5"',
      ) +
      line('M66 24L82 62M126 22L118 60M44 56Q100 34 156 56', '#5F3F28', 3),
  }) +
  at(
    76,
    316,
    line('M14 14L34 38', '#5F3F28', 10) +
      dot(0, 0, 21, '#CFEAF6', 'fill-opacity=".8" stroke="#D9B45B" stroke-width="7"') +
      line('M-9 -5q4-8 11-8', '#fff', 4),
  );

const seaside = () =>
  sky('#58B9EA', '#BDEBF7') +
  dot(238, 66, 30, '#FFF3B0') +
  dot(238, 66, 44, '#FFF3B0', 'opacity=".35"') +
  cloud(34, 110, 1.15) +
  cloud(172, 142, 0.75, '#fff', 0.85) +
  box(0, 184, 300, 110, '#2F8FD0') +
  shape('M0 220q25-12 50 0t50 0t50 0t50 0t50 0t50 0V310H0Z', '#4FB3E3') +
  shape('M0 256q25-12 50 0t50 0t50 0t50 0t50 0t50 0V320H0Z', '#8BD8F0') +
  at(
    74,
    184,
    shape('M-26 0H26L16 14H-16Z', '#E2475F') +
      line('M0 0V-44', '#7D5536', 4) +
      shape('M4 -44V-6H30Z', '#fff') +
      shape('M-4 -36V-6H-22Z', '#FFE1EC'),
  ) +
  shape('M0 296q40-14 80 0t80 0t80 0t60-4V400H0Z', '#fff') +
  shape('M0 306q40-12 80 0t80 0t80 0t60-2V400H0Z', '#F7DFA6') +
  line('M214 372L188 190', '#fff', 7) +
  shape(
    'M96 226Q108 146 184 160T276 200Q230 188 188 200T96 226Z',
    '#FF7D9C',
    'stroke="#A9506A" stroke-width="5"',
  ) +
  shape(
    'M126 212Q140 168 184 160Q160 180 158 206ZM188 200Q196 176 184 160Q220 166 244 191Z',
    '#fff',
  ) +
  dango('momo', 142, 368, 0.7, {
    over:
      `<g fill="#FFD34D" stroke="#BE962A" stroke-width="5"><path d="M18 134Q100 176 182 134Q190 158 160 162Q100 176 40 162Q10 158 18 134Z"/></g>` +
      line('M50 146L42 162M100 154V169M150 146L158 162', '#fff', 11),
  }) +
  at(
    256,
    358,
    shape(
      'M0 -15L4.6 -5L15 -4L7 3.6L9.6 14L0 8.6L-9.6 14L-7 3.6L-15 -4L-4.6 -5Z',
      '#FF9E7A',
      'stroke="#C2683A" stroke-width="3" stroke-linejoin="round"',
    ),
  ) +
  scatter(12, 8, (x, y) => dot(x, 330 + (y % 62), 2, '#D9B873'));

const festival = () => {
  const burst = (x: number, y: number, r: number, color: string) =>
    Array.from({ length: 14 }, (_, i) => {
      const a = (i / 14) * Math.PI * 2;
      const p = (k: number) =>
        `${(x + Math.cos(a) * r * k).toFixed(1)} ${(y + Math.sin(a) * r * k).toFixed(1)}`;
      const [ex, ey] = p(1.16).split(' ').map(Number);
      return line(`M${p(0.35)}L${p(0.95)}`, color, 4) + dot(ex, ey, 3, '#FFF6D6');
    }).join('');
  const lantern = (x: number, y: number, color: string) =>
    at(
      x,
      y,
      line('M0 -22V-14', '#2A1D3E', 3) +
        oval(0, 6, 19, 21, color, 'stroke="#7A2438" stroke-width="3.6"') +
        line('M-17 0H17M-17 12H17', '#7A2438', 1.8) +
        box(-9, -18, 18, 6, '#2A1D3E', 2) +
        box(-9, 25, 18, 6, '#2A1D3E', 2),
    );
  return (
    sky('#191B47', '#3F2F72', '#8E4A7E') +
    stars(20, 9, 160) +
    burst(88, 82, 58, '#FF8FB8') +
    burst(216, 112, 46, '#FFD34D') +
    burst(160, 44, 28, '#8BD8F0') +
    line('M-4 168Q150 224 304 168', '#2A1D3E', 4) +
    [
      [28, 202, '#FF7D6B'],
      [90, 217, '#FFD34D'],
      [152, 221, '#FF7D6B'],
      [214, 217, '#FFD34D'],
      [274, 202, '#FF7D6B'],
    ]
      .map(([x, y, c]) => lantern(x as number, y as number, c as string))
      .join('') +
    box(0, 336, 300, 64, '#4A2B57') +
    box(204, 268, 88, 76, '#B9653F', 4) +
    shape('M196 268L208 244H290L300 268Z', '#fff') +
    shape(
      'M196 268L208 244H224L216 268ZM238 268L242 244H258L260 268ZM282 268L274 244H290L300 268Z',
      '#E2475F',
    ) +
    box(212, 278, 72, 26, '#FFE79A', 3) +
    dot(228, 292, 8, '#fff') +
    dot(248, 292, 8, '#FF9EC2') +
    dot(268, 292, 8, '#9FD4A6') +
    dango('milk', 150, 368, 0.5, {
      over: shape('M40 132Q100 156 160 132L166 146Q100 170 34 146Z', '#E2475F'),
    }) +
    dango('momo', 76, 376, 0.62, {
      over: at(
        150,
        60,
        oval(0, 0, 25, 27, '#fff', 'stroke="#A9506A" stroke-width="4"') +
          shape(
            'M-22 -12L-18 -36L-4 -25ZM22 -12L18 -36L4 -25Z',
            '#fff',
            'stroke="#A9506A" stroke-width="4"',
          ) +
          line('M-12 -2q5-6 9 0M3 -2q5-6 9 0', '#C22F4B', 4) +
          dot(0, 9, 3, '#C22F4B'),
        1,
        14,
      ),
    }) +
    line('M130 336L150 288', '#C99A5B', 4) +
    dot(150, 288, 9, '#E2475F')
  );
};

const witch = () =>
  sky('#142B4F', '#2F5C86', '#7FB2B8') +
  stars(30, 11, 230) +
  dot(164, 134, 84, '#FFF1C2', 'opacity=".25"') +
  dot(164, 134, 68, '#FFF1C2') +
  dot(134, 112, 10, '#F0DC9E') +
  dot(196, 168, 14, '#F0DC9E') +
  dot(186, 98, 6, '#F0DC9E') +
  cloud(-6, 222, 0.95, '#CFE4EA', 0.55) +
  cloud(222, 246, 0.9, '#CFE4EA', 0.55) +
  shape(
    'M0 330L34 290L66 326V306L84 282L104 306V338L142 300L178 338V288L190 262L202 288V332L244 296L300 340V400H0Z',
    '#16243F',
  ) +
  scatter(12, 5, (_, y, i) => box(14 + i * 24, 342 + (y % 38), 8, 11, '#FFD77A', 3)) +
  `<g transform="rotate(-9 150 190)">` +
  line('M52 204H246', '#9A6B43', 8) +
  shape(
    'M62 204Q36 176 -2 184Q12 204 -2 226Q38 232 62 204Z',
    '#E5B960',
    'stroke="#9A6B43" stroke-width="4"',
  ) +
  line('M50 204H10M50 199L14 193M50 209L14 216', '#9A6B43', 3) +
  dango('momo', 150, 206, 0.58, {
    under: shape('M150 118Q214 96 238 128Q206 124 160 148Z', '#40336E'),
    over:
      shape(
        'M30 66Q100 40 170 66Q150 84 100 78T30 66Z',
        '#40336E',
        'stroke="#241C46" stroke-width="5"',
      ) +
      shape(
        'M56 60Q84 28 92 -26Q116 -34 134 -18Q118 -12 122 4T146 60Q100 74 56 60Z',
        '#54448C',
        'stroke="#241C46" stroke-width="5" stroke-linejoin="round"',
      ) +
      line('M58 54Q100 68 144 54', '#FFD34D', 9),
  }) +
  at(
    222,
    192,
    shape(
      'M-15 8Q-17 -12 0 -12T15 8Q16 14 0 14T-15 8ZM-13 -4L-12 -20L-3 -11ZM13 -4L12 -20L3 -11Z',
      '#1C1638',
    ) +
      dot(-5, -1, 2.4, '#FFE79A') +
      dot(5, -1, 2.4, '#FFE79A') +
      line('M-14 10q-14 4-12-12', '#1C1638', 4),
  ) +
  '</g>' +
  sparkle(58, 60, 1.1) +
  sparkle(254, 74, 0.8);

const space = () =>
  sky('#0E1238', '#2B2466', '#5B3F8F') +
  stars(46, 13, 400) +
  oval(70, 300, 120, 46, '#7A5BC0', 'opacity=".28" transform="rotate(-24 70 300)"') +
  dot(226, 92, 44, '#FF9E7A') +
  shape('M184 78Q226 96 269 82L270 96Q226 112 182 94Z', '#FFC39A') +
  line('M190 116Q226 130 262 116', '#E07A5F', 6) +
  `<ellipse cx="226" cy="94" rx="72" ry="15" fill="none" stroke="#FFE79A" stroke-width="7" transform="rotate(-14 226 94)" stroke-dasharray="142 60 999"/>` +
  dot(46, 84, 17, '#8BD8F0') +
  dot(40, 79, 5, '#5FB4D6') +
  dot(52, 91, 4, '#5FB4D6') +
  shape('M0 358Q150 296 300 358V400H0Z', '#C9C2E8') +
  oval(66, 364, 19, 7, '#A69CD2') +
  oval(228, 368, 26, 9, '#A69CD2') +
  oval(150, 384, 14, 5, '#A69CD2') +
  line('M178 306Q246 316 252 262T300 214', '#EDEAFB', 5) +
  `<g transform="rotate(-8 140 260)">` +
  box(78, 224, 124, 82, '#D7DBF2', 24, 'stroke="#5A5F94" stroke-width="5"') +
  dot(140, 236, 78, '#F2F4FF', 'stroke="#5A5F94" stroke-width="6"') +
  dot(140, 238, 63, '#2C3470') +
  dango('milk', 140, 284, 0.62) +
  line('M92 206Q104 184 128 178', '#fff', 8, 'opacity=".85"') +
  line('M140 158V138', '#5A5F94', 5) +
  dot(140, 134, 8, '#FF6FA3') +
  box(118, 300, 44, 13, '#FFD34D', 5, 'stroke="#5A5F94" stroke-width="3"') +
  '</g>' +
  at(
    256,
    338,
    line('M0 26V-26', '#5A5F94', 4) +
      shape('M0 -26H34L26 -14L34 -2H0Z', '#FF9EC2', 'stroke="#5A5F94" stroke-width="3"'),
  ) +
  sparkle(98, 130, 1) +
  sparkle(276, 176, 0.7);

const rainy = () =>
  sky('#6C8FA8', '#A9C6CF', '#D4E2DC') +
  cloud(10, 58, 1.2, '#E6EEF2', 0.8) +
  cloud(170, 40, 1.35, '#DCE7EC', 0.85) +
  shape('M0 236Q80 196 150 230T300 216V400H0Z', '#7FA79B') +
  scatter(38, 7, (x, y) => line(`M${x} ${y % 320}l-5 17`, '#F1F8FA', 2.4, 'opacity=".75"')) +
  box(0, 326, 300, 74, '#5F7F8C') +
  oval(160, 368, 124, 17, '#8FB4C2') +
  line('M96 368h42M182 374h52M130 380h24', '#D5E8EE', 3) +
  line('M178 356V166', '#7D5536', 6) +
  dango('soda', 136, 366, 0.66, {
    over: shape('M42 138Q100 156 158 138L156 154Q100 166 44 154Z', '#FFD34D'),
  }) +
  shape(
    'M50 214Q58 118 170 112T292 208Q272 194 252 211Q230 194 206 213Q178 196 150 215Q124 198 98 217Q74 200 50 214Z',
    '#FF8FB8',
    'stroke="#A9506A" stroke-width="5" stroke-linejoin="round"',
  ) +
  line(
    'M170 112Q116 146 98 217M170 112Q156 160 150 215M170 112Q198 158 206 213M170 112Q236 146 252 211',
    '#A9506A',
    3,
  ) +
  line('M170 112V98', '#7D5536', 6) +
  [
    [34, 318, '#8E9BE0'],
    [72, 338, '#B79BE0'],
    [272, 326, '#B79BE0'],
  ]
    .map(([x, y, c]) =>
      at(
        x as number,
        y as number,
        shape('M-34 16Q-24 -6 0 6Q24 -6 34 16Q14 30 0 16Q-14 30 -34 16Z', '#4F8464') +
          [
            [0, -14],
            [-14, -6],
            [14, -6],
            [-8, 7],
            [8, 7],
            [0, -2],
          ]
            .map(([a, b]) => dot(a, b, 10, c as string) + dot(a, b, 3, '#fff', 'opacity=".8"'))
            .join(''),
      ),
    )
    .join('') +
  at(
    232,
    366,
    dot(0, 0, 11, '#8CC47A', 'stroke="#4F7F43" stroke-width="3"') +
      dot(-6, -10, 5, '#8CC47A', 'stroke="#4F7F43" stroke-width="3"') +
      dot(6, -10, 5, '#8CC47A', 'stroke="#4F7F43" stroke-width="3"') +
      dot(-6, -10, 1.8, INK) +
      dot(6, -10, 1.8, INK),
  );

const snowfield = () => {
  const pine = (x: number, y: number, s: number) =>
    at(
      x,
      y,
      box(-5, -6, 10, 16, '#7D5536') +
        shape('M0 -92L26 -52H-26ZM0 -66L34 -22H-34ZM0 -38L42 -2H-42Z', '#3E7F79') +
        shape(
          'M0 -92L13 -72Q0 -64 -13 -72ZM0 -60L17 -44Q0 -36 -17 -44ZM0 -32L22 -20Q0 -10 -22 -20Z',
          '#fff',
        ),
      s,
    );
  return (
    sky('#5E86C9', '#A9CBEE', '#E8F2FB') +
    dot(66, 70, 25, '#FFF6D0') +
    shape('M-20 262L84 116L150 210L212 132L330 270V400H-20Z', '#7F9BCB') +
    shape(
      'M84 116L114 158L98 152L84 168L70 152L54 158ZM212 132L240 164L224 160L212 174L200 160L186 164Z',
      '#fff',
    ) +
    shape('M0 268Q90 226 180 262T300 250V400H0Z', '#D8E6F6') +
    pine(40, 290, 0.8) +
    pine(262, 282, 0.95) +
    pine(222, 270, 0.55) +
    shape('M0 318Q110 268 300 366V400H0Z', '#fff') +
    line('M8 330Q100 300 176 338M0 344Q90 314 168 350', '#C6D8EE', 4) +
    `<g transform="rotate(15 158 340)">` +
    line('M92 346H214Q230 346 234 334M88 356H206Q222 356 226 344', '#E2475F', 7) +
    dango('milk', 152, 344, 0.62, {
      under: shape('M36 128Q-24 116 -42 146Q-10 138 34 146Z', '#E2475F'),
      over:
        shape('M34 126Q100 152 166 126L170 143Q100 168 30 143Z', '#E2475F') +
        shape('M40 74Q48 34 100 34T160 74Q100 54 40 74Z', '#4A83B2') +
        shape('M32 82Q100 46 168 82L164 66Q100 34 36 66Z', '#fff') +
        dot(100, 26, 13, '#fff'),
    }) +
    line('M196 288L228 352M204 344l28 4', '#40516E', 4) +
    '</g>' +
    scatter(34, 10, (x, y, i) => dot(x, y, i % 3 ? 2.6 : 4, '#fff')) +
    cloud(52, 372, 0.6) +
    cloud(6, 380, 0.7)
  );
};

const noodles = () =>
  sky('#3F2430', '#6B3B3B') +
  scatter(
    4,
    0,
    (_, __, i) =>
      box(16 + i * 70, 98, 58, 72, '#8C5644', 3) +
      line(`M${30 + i * 70} 112h30M${30 + i * 70} 126h22M${30 + i * 70} 140h30`, '#E5B98A', 4),
  ) +
  box(0, 0, 300, 18, '#2A171F') +
  Array.from(
    { length: 5 },
    (_, i) =>
      shape(`M${i * 60 + 3} 16H${i * 60 + 57}V70Q${i * 60 + 30} 80 ${i * 60 + 3} 70Z`, '#2F5C86') +
      dot(i * 60 + 30, 44, 13, '#F6EFDF') +
      shape(`M${i * 60 + 20} 48a10 10 0 0 1 20 0z`, '#E89AA8'),
  ).join('') +
  line('M150 74V116', '#1D1016', 4) +
  shape('M116 142Q122 112 150 112T184 142Z', '#E2475F', 'stroke="#1D1016" stroke-width="4"') +
  shape('M122 144H178L262 330H38Z', '#FFE08A', 'opacity=".22"') +
  dot(150, 146, 9, '#FFF3B8') +
  dango('cocoa', 150, 294, 0.84, {
    over:
      shape('M34 78Q100 36 166 78L164 62Q100 24 36 62Z', '#fff') +
      shape('M160 60l28-10-8 16 14 8-30 2z', '#fff') +
      dot(100, 52, 7, '#E2475F'),
  }) +
  box(0, 292, 300, 108, '#C98B52') +
  box(0, 292, 300, 12, '#E5AE72') +
  shape(
    'M74 314H226Q222 378 186 384H114Q78 378 74 314Z',
    '#E2475F',
    'stroke="#7A2438" stroke-width="5"',
  ) +
  line('M86 344q12-14 24 0t24 0t24 0t24 0t24 0', '#FFE1C2', 5) +
  oval(150, 314, 77, 17, '#F6EFDF', 'stroke="#7A2438" stroke-width="5"') +
  oval(150, 315, 64, 11, '#E9A24B') +
  line('M106 314q10-8 20 0t20 0t20 0', '#FFE9A8', 5) +
  oval(186, 312, 14, 7, '#fff') +
  oval(186, 312, 7, 4, '#FFB02E') +
  oval(118, 309, 13, 6, '#fff') +
  line('M112 309q6-5 11 0t-5 3', '#FF6FA3', 2.4) +
  shape('M140 306L148 282L168 286L160 308Z', '#2D4B3C') +
  line('M206 306L262 262M214 312L272 274', '#7A4A2C', 5) +
  line(
    'M118 280q-12-14 0-28t0-28M150 270q-12-14 0-28t0-26M182 280q-12-14 0-28t0-28',
    '#fff',
    6,
    'opacity=".5"',
  ) +
  at(
    38,
    318,
    shape('M-12 -18H12L9 26H-9Z', '#D5E8EE', 'opacity=".9"') +
      shape('M-11 -6H11L9 24H-9Z', '#8CC47A'),
  );

const blossom = () => {
  const petal = (x: number, y: number, r: number, s = 1) =>
    at(x, y, shape('M0 -8Q7 -2 0 8Q-7 -2 0 -8Z', '#FF9EC2'), s, r);
  const bloom = (x: number, y: number, s: number) =>
    at(
      x,
      y,
      [0, 72, 144, 216, 288]
        .map((r) => `<ellipse cy="-8" rx="6.4" ry="8" fill="#FFE1EC" transform="rotate(${r})"/>`)
        .join('') + dot(0, 0, 3.6, '#FF6FA3'),
      s,
    );
  return (
    sky('#A9DDF2', '#E4F4F5', '#FDEFF4') +
    shape('M0 300Q70 246 150 282T300 268V400H0Z', '#B9DDA6') +
    shape(
      'M36 400Q62 270 26 178L48 172Q58 206 74 222Q88 176 134 150L142 162Q96 196 90 254Q82 330 104 400Z',
      '#8A5A48',
    ) +
    [
      [8, 92, 62, '#FFB3CC'],
      [82, 60, 66, '#FFC4D8'],
      [158, 90, 50, '#FFB3CC'],
      [40, 152, 50, '#FFC4D8'],
      [128, 134, 40, '#FFD3E2'],
      [214, 48, 40, '#FFC4D8'],
    ]
      .map(([x, y, r, c]) => dot(x as number, y as number, r as number, c as string))
      .join('') +
    [
      [20, 74, 1],
      [64, 34, 1.2],
      [104, 86, 1.1],
      [152, 72, 1],
      [44, 128, 1.1],
      [134, 134, 0.9],
      [206, 44, 1],
      [178, 106, 0.8],
      [6, 142, 0.9],
    ]
      .map(([x, y, s]) => bloom(x, y, s))
      .join('') +
    shape('M0 346Q120 316 300 340V400H0Z', '#9CCB88') +
    shape('M80 366L238 350L286 384L116 398Z', '#fff') +
    shape('M80 366L119 362L160 395L116 398ZM159 358L199 354L244 387L202 391Z', '#8BB8E8') +
    dango('matcha', 184, 376, 0.56) +
    dango('milk', 186, 325, 0.48, { rotate: -3 }) +
    dango('momo', 182, 281, 0.42, { rotate: 5, over: bloom(142, 54, 2.2) }) +
    box(244, 346, 34, 20, '#40336E', 4) +
    line('M250 342L262 316M262 344L272 318', '#C99A5B', 3) +
    [
      [251, 338],
      [255, 330],
      [259, 322],
    ]
      .map(([x, y], i) => dot(x, y, 5.4, ['#9FD4A6', '#fff', '#F4A7B9'][i]))
      .join('') +
    [
      [230, 116, 30],
      [252, 176, 80],
      [206, 200, 10],
      [120, 232, 60],
      [274, 240, 120],
      [140, 330, 45],
      [30, 330, 95],
      [262, 300, 20],
    ]
      .map(([x, y, r]) => petal(x, y, r))
      .join('')
  );
};

const concert = () =>
  sky('#1F1140', '#5B2A7D', '#C24C8C') +
  shape('M40 0H70L190 300H90ZM260 0H230L110 300H210Z', '#FFE79A', 'opacity=".3"') +
  shape('M150 0H172L286 300H214ZM150 0H128L14 300H86Z', '#8BD8F0', 'opacity=".25"') +
  box(0, 0, 300, 22, '#130A2B') +
  [48, 126, 174, 252]
    .map((x) => box(x - 12, 14, 24, 20, '#130A2B', 5) + oval(x, 34, 9, 4, '#FFF6C9'))
    .join('') +
  [24, 44, 64, 236, 256, 276]
    .map((x, i) =>
      box(x - 7, 212 - ((i * 23) % 54), 14, 100, i % 2 ? '#FF9EC2' : '#FFD34D', 3, 'opacity=".75"'),
    )
    .join('') +
  box(18, 296, 264, 34, '#3A1D5E', 6) +
  scatter(9, 0, (_, __, i) => dot(38 + i * 28, 313, 5, i % 2 ? '#FFD34D' : '#FF8FB8')) +
  dango('orange', 150, 298, 0.82, {
    under:
      line('M24 104C20 8 180 8 176 104', '#3E7F79', 13) +
      line('M24 104C20 8 180 8 176 104', '#7FC7C0', 6),
    over:
      `<g fill="#7FC7C0" stroke="#3E7F79" stroke-width="4"><rect x="8" y="84" width="26" height="40" rx="12"/><rect x="166" y="84" width="26" height="40" rx="12"/></g>` +
      shape('M88 112Q98 128 108 112Z', '#8E2438'),
  }) +
  at(
    222,
    256,
    line('M0 10L18 40', '#2A1D3E', 9) +
      dot(-4, 2, 13, '#C3C8EE', 'stroke="#2A1D3E" stroke-width="4"') +
      line('M-12 -2L4 8M-7 -8L8 4', '#2A1D3E', 2),
    1,
    8,
  ) +
  at(
    56,
    140,
    oval(0, 0, 10, 8, '#fff', 'transform="rotate(-20)"') + line('M9 -3V-38L30 -30', '#fff', 5),
    1,
    -8,
  ) +
  at(
    238,
    122,
    oval(0, 0, 9, 7, '#FFE79A') +
      oval(26, 4, 9, 7, '#FFE79A') +
      line('M8 -2V-34L34 -30V2', '#FFE79A', 5),
  ) +
  Array.from({ length: 9 }, (_, i) => {
    const x = i * 36 + 6,
      y = 366 + (i % 2) * 12;
    return (
      line(`M${x + 14} ${y - 8}L${x + 22} ${y - 42}`, ['#8BD8F0', '#FFD34D', '#FF8FB8'][i % 3], 6) +
      dot(x, y + 14, 23, '#130A2B')
    );
  }).join('');

const adventure = () =>
  sky('#4FA7D8', '#B4E3EE', '#F3F6D8') +
  cloud(16, 70, 0.9) +
  cloud(206, 100, 0.75, '#fff', 0.9) +
  shape('M-10 250L70 158L120 214L196 130L310 250V320H-10Z', '#87B4C9') +
  shape('M196 130L222 160L206 157L196 168L184 156L172 158Z', '#fff') +
  `<g fill="#F1E9DA" stroke="#7E7093" stroke-width="3.4" stroke-linejoin="round"><path d="M196 232V176h12v8h10v-8h12v8h10v-8h12v56z"/><path d="M186 232v-72h22v72zM240 232v-72h22v72z"/></g>` +
  shape(
    'M182 162L197 128L212 162ZM236 162L251 128L266 162Z',
    '#E2475F',
    'stroke="#8E2438" stroke-width="3"',
  ) +
  shape('M216 232v-20a8 8 0 0 1 16 0v20z', '#7E7093') +
  line('M197 128V112M251 128V112', '#7E7093', 3) +
  shape('M197 112h16l-5 5 5 5h-16zM251 112h16l-5 5 5 5h-16z', '#FFD34D') +
  shape('M0 262Q90 214 190 244T300 228V400H0Z', '#A6D07F') +
  shape('M226 236Q176 262 222 284T112 400H210Q226 330 262 296T242 236Z', '#F3DFA8') +
  shape('M0 326Q80 280 168 322T300 336V400H0Z', '#7FB765') +
  dango('lemon', 112, 366, 0.74, {
    under: shape(
      'M52 118Q-34 104 -52 166Q-24 156 -10 170Q14 150 56 148Z',
      '#E2475F',
      'stroke="#8E2438" stroke-width="5" stroke-linejoin="round"',
    ),
    over:
      line('M34 72Q100 32 166 72', '#D9A32B', 13) +
      line('M34 72Q100 32 166 72', '#FFD34D', 6) +
      shape('M100 32l13 15-13 15-13-15z', '#5FB4D6', 'stroke="#2F5C86" stroke-width="4"'),
  }) +
  at(
    214,
    304,
    shape(
      'M-6 -74L0 -86L6 -74V4H-6Z',
      '#EAF2FA',
      'stroke="#5A6A86" stroke-width="4" stroke-linejoin="round"',
    ) +
      box(-19, 2, 38, 9, '#D9A32B', 4) +
      box(-5, 10, 10, 24, '#8A5A48', 3) +
      dot(0, 37, 7, '#E2475F'),
    1,
    22,
  ) +
  [
    [28, 372],
    [178, 384],
    [262, 372],
    [60, 392],
  ]
    .map(
      ([x, y], i) =>
        [0, 72, 144, 216, 288]
          .map(
            (r) =>
              `<ellipse cx="${x}" cy="${y - 6}" rx="4" ry="5" fill="${i % 2 ? '#fff' : '#FFC4D8'}" transform="rotate(${r} ${x} ${y})"/>`,
          )
          .join('') + dot(x, y, 3, '#FFD34D'),
    )
    .join('') +
  sparkle(248, 210, 0.9, '#fff');

/** 顺序会决定每部番剧分到哪张，新增请追加在末尾 */
const SCENES = [
  lastTrain,
  morning,
  afterSchool,
  detective,
  seaside,
  festival,
  witch,
  space,
  rainy,
  snowfield,
  noodles,
  blossom,
  concert,
  adventure,
];
export const DEFAULT_POSTER_COUNT = SCENES.length;

/** 每部番剧的首选款，由编号决定 */
export function defaultPosterIndex(seed: string | number) {
  let hash = 2166136261;
  for (const char of String(seed)) hash = Math.imul(hash ^ char.codePointAt(0)!, 16777619);
  hash = Math.imul(hash ^ (hash >>> 15), 2246822507);
  return ((hash ^ (hash >>> 13)) >>> 0) % SCENES.length;
}

/** 直接嵌进页面使用，渐变编号带上款式，不同款同屏时不会互相串色 */
export const defaultPosterSvg = (index: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 400" width="600" height="800">${SCENES[
    index % SCENES.length
  ]()
    .replaceAll('id="s"', `id="dango-sky-${index}"`)
    .replaceAll('url(#s)', `url(#dango-sky-${index})`)}</svg>`;

/** 页面上挨着的 7 张不撞款：首选款刚用过就顺延。分好之后本次访问内不再变。 */
const APART = 7;
const assigned = new Map<string, number>();
const recent: number[] = [];
function pick(seed: string) {
  let index = defaultPosterIndex(seed);
  while (recent.includes(index)) index = (index + 1) % SCENES.length;
  recent.push(index);
  if (recent.length >= APART) recent.shift();
  return index;
}
/**
 * 列表数据还没回来时，先给占位卡片排好款式。
 * 数据回来后，新番剧按顺序接手这些款式，画面不会从一张团子跳到另一张。
 */
const planned: number[] = [];
let plans = 0;
export function upcomingDefaultPosters(count: number) {
  while (planned.length < count) planned.push(pick('plan' + plans++));
  return planned.slice(0, count);
}
export function assignDefaultPoster(seed: string | number) {
  const key = String(seed);
  let index = assigned.get(key);
  if (index === undefined) {
    index = planned.shift() ?? pick(key);
    assigned.set(key, index);
  }
  return index;
}

/** 从列表点进详情时，资料还没回来也能接着显示同一款团子海报 */
const subjectSeeds = new Map<string, number>();
export function rememberPosterSeed(subjectId: string, bangumiId: number) {
  subjectSeeds.set(subjectId, bangumiId);
}
/** 这部番的海报编号。没在列表里见过时不知道。 */
export const subjectPosterId = (subjectId: string) => subjectSeeds.get(subjectId);
export function subjectDefaultPoster(subjectId: string) {
  const seed = subjectSeeds.get(subjectId);
  return seed === undefined ? upcomingDefaultPosters(1)[0] : assignDefaultPoster(seed);
}

const cache = new Map<number, { __html: string }>();
export function defaultPosterHtml(index: number) {
  let html = cache.get(index);
  if (!html) {
    html = { __html: defaultPosterSvg(index) };
    cache.set(index, html);
  }
  return html;
}
