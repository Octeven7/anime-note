/** 五只观感团子的图形，坐标 48×48。网页（SVG）和分享卡片（画布）共用一份。 */
export interface Shape {
  d: string;
  fill?: string;
  stroke?: string;
  width?: number;
  opacity?: number;
}
const circle = (x: number, y: number, r: number, ry = r) =>
  `M${x - r} ${y}a${r} ${ry} 0 1 0 ${r * 2} 0a${r} ${ry} 0 1 0 ${-r * 2} 0z`;
const INK = '#3a2a2e';
const line = (d: string): Shape => ({ d, stroke: INK, width: 3.2 });

export interface FeelShape {
  skin: string;
  body: Shape;
  eyes: Shape[];
  /** 腮红，和眼睛分开，眨眼时不动 */
  cheeks?: Shape[];
  /** 头顶的小物件：汗珠、星星 */
  extra?: Shape;
  /** 落座时的视觉中心，每只单独调：[x, y, 缩放] */
  seat: [number, number, number];
}
/** 顺序与 feelings 一致：烂透了、不太行、一般、好看、神回。 */
export const FEEL_SHAPES: FeelShape[] = [
  {
    skin: '#c3b1e4',
    body: {
      d: 'M7 41C1.5 41 1.5 34.5 6 33.2C10 32 9.5 26 14 22.5C19 18.6 29 18.6 34 22.5C38.5 26 38 32 42 33.2C46.5 34.5 46.5 41 41 41Z',
      stroke: '#5a4488',
    },
    eyes: [line('M14.5 26.5l5.5 5.5M20 26.5l-5.5 5.5M28 26.5l5.5 5.5M33.5 26.5l-5.5 5.5')],
    seat: [24, 31.7, 1.06],
  },
  {
    skin: '#a6d0ee',
    body: {
      d: 'M9 41C4 41 2.5 37.5 3.2 32.5C4.5 23 12 18 22 17C34 15.8 45 24 45.5 34C45.7 38.5 43.5 41 39 41Z',
      stroke: '#336692',
    },
    eyes: [line('M11.5 32.5l6.5-3M25.5 29.5l6.5 3')],
    extra: { d: 'M40 9q5 7 0 9q-5-2 0-9z', fill: '#e3f4ff', stroke: '#336692', width: 2 },
    seat: [24.7, 29, 1],
  },
  {
    skin: '#f6efdf',
    body: {
      d: 'M11.3 41C6.4 41 4 37.7 4 32.7C4 22 13.3 15 24 15C34.7 15 44 22 44 32.7C44 37.7 41.6 41 36.7 41Z',
      stroke: '#85724d',
    },
    eyes: [line('M13.5 29.5h7M27.5 29.5h7')],
    seat: [24, 28.6, 1.02],
  },
  {
    skin: '#f2a0b2',
    body: {
      d: 'M11 41C5.8 41 3.2 37.5 3.2 32.2C3.2 21 12.8 13.6 24 13.6C35.2 13.6 44.8 21 44.8 32.2C44.8 37.5 42.2 41 37 41Z',
      stroke: '#94405a',
    },
    eyes: [line('M12.5 29.5q3.7-7 7.4 0M28 29.5q3.7-7 7.4 0')],
    cheeks: [
      { d: circle(11.5, 34, 3.2, 2), fill: '#d9506e', opacity: 0.55 },
      { d: circle(36.5, 34, 3.2, 2), fill: '#d9506e', opacity: 0.55 },
    ],
    seat: [24, 28.1, 1],
  },
  {
    skin: '#ffdc5e',
    body: {
      d: 'M11.3 37.5C6.4 37.5 4 34.2 4 29.2C4 18.5 13.3 11.5 24 11.5C34.7 11.5 44 18.5 44 29.2C44 34.2 41.6 37.5 36.7 37.5Z',
      stroke: '#8a6410',
    },
    eyes: [
      { d: circle(17, 25, 4.2), fill: INK },
      { d: circle(31, 25, 4.2), fill: INK },
      { d: circle(18.5, 23.5, 1.5), fill: '#fff' },
      { d: circle(32.5, 23.5, 1.5), fill: '#fff' },
    ],
    cheeks: [
      { d: circle(12, 31, 2.8, 1.7), fill: '#e8702f', opacity: 0.55 },
      { d: circle(36, 31, 2.8, 1.7), fill: '#e8702f', opacity: 0.55 },
    ],
    extra: {
      d: 'M24 .8l2.4 4.6 5.1.8-3.6 3.7.8 5.1L24 12.7l-4.7 2.3.8-5.1-3.6-3.7 5.1-.8z',
      fill: '#ff8a3c',
      stroke: '#8a3d10',
      width: 2,
    },
    seat: [24, 23.6, 0.92],
  },
];
/** 按绘制顺序摊平，画布用。 */
export const feelLayers = (index: number): Shape[] => {
  const s = FEEL_SHAPES[index];
  return [
    { ...s.body, fill: s.skin, width: 2.8 },
    ...s.eyes,
    ...(s.cheeks || []),
    ...(s.extra ? [s.extra] : []),
  ];
};
