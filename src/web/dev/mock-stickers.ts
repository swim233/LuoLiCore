/* 开发模式里的动态贴纸（真实服务里是 .tgs：gzip 压缩的 Lottie JSON）和它的缩略图：两样从同一份图形描述现生成，缩略图就是动画的第一帧。
   视频贴纸是 dev/media/ 里现成的小文件。 */
export type StickerKind = 'cat' | 'star' | 'heart';

type Color = [number, number, number];
interface Shape {
  type: 'ellipse' | 'rect' | 'star';
  x: number;
  y: number;
  w: number;
  h: number;
  color: Color;
}
interface Layer {
  shapes: Shape[];
  /** 整层的动画：位置的上下偏移、缩放（百分比）、角度，按时间均分的几个关键帧，首尾相同 */
  dy?: number[];
  scale?: [number, number][];
  turn?: number[];
}

const INK: Color = [42, 34, 51];
const WHITE: Color = [255, 255, 255];
const el = (x: number, y: number, w: number, h: number, color: Color): Shape => ({
  type: 'ellipse',
  x,
  y,
  w,
  h,
  color,
});
const eyes: Shape[] = [
  el(205, 232, 16, 16, WHITE),
  el(327, 232, 16, 16, WHITE),
  el(196, 245, 46, 62, INK),
  el(316, 245, 46, 62, INK),
  el(160, 305, 56, 32, [255, 140, 165]),
  el(352, 305, 56, 32, [255, 140, 165]),
  el(256, 312, 40, 24, INK),
];
const tilted = (x: number, y: number, size: number, color: Color): Shape => ({
  type: 'rect',
  x,
  y,
  w: size,
  h: size,
  color,
});

/* 前面的画在上面（Lottie 的顺序） */
const STICKERS: Record<StickerKind, Layer[]> = {
  cat: [
    {
      shapes: [
        ...eyes,
        el(256, 265, 340, 320, [255, 196, 140]),
        tilted(150, 140, 110, [255, 170, 110]),
        tilted(362, 140, 110, [255, 170, 110]),
      ],
      dy: [0, -50, 0, -50, 0],
      scale: [
        [106, 94],
        [96, 104],
        [106, 94],
        [96, 104],
        [106, 94],
      ],
    },
    { shapes: [el(256, 455, 300, 40, [70, 60, 100])] },
  ],
  star: [
    { shapes: eyes.map((s) => ({ ...s, y: s.y + 10 })) },
    {
      shapes: [{ type: 'star', x: 256, y: 265, w: 470, h: 470, color: [255, 214, 82] }],
      turn: [0, 18, 0, -18, 0],
    },
  ],
  heart: [
    { shapes: eyes.map((s) => ({ ...s, y: s.y - 30 })) },
    {
      shapes: [
        el(180, 200, 220, 220, [255, 105, 140]),
        el(332, 200, 220, 220, [255, 105, 140]),
        tilted(256, 270, 216, [255, 105, 140]),
      ],
      scale: [
        [100, 100],
        [112, 112],
        [96, 96],
        [108, 108],
        [100, 100],
      ],
    },
  ],
};
const FRAMES = 120;

const still = (k: unknown) => ({ a: 0, k });
function track(values: number[][]) {
  return {
    a: 1,
    k: values.map((s, i) => ({
      t: (FRAMES * i) / (values.length - 1),
      s,
      i: { x: [0.5], y: [1] },
      o: { x: [0.5], y: [0] },
    })),
  };
}
function lottieShape(s: Shape) {
  const p = still([s.x, s.y]);
  const form =
    s.type === 'ellipse'
      ? { ty: 'el', p, s: still([s.w, s.h]) }
      : s.type === 'star'
        ? {
            ty: 'sr',
            sy: 1,
            p,
            pt: still(5),
            r: still(0),
            or: still(s.w / 2),
            os: still(0),
            ir: still(s.w / 4),
            is: still(0),
          }
        : { ty: 'rc', p: still([0, 0]), s: still([s.w, s.h]), r: still(24) };
  const [r, g, b] = s.color;
  const rect = s.type === 'rect';
  return {
    ty: 'gr',
    it: [
      form,
      { ty: 'fl', c: still([r / 255, g / 255, b / 255, 1]), o: still(100) },
      {
        ty: 'tr',
        p: still(rect ? [s.x, s.y] : [0, 0]),
        a: still([0, 0]),
        s: still([100, 100]),
        r: still(rect ? 45 : 0),
        o: still(100),
      },
    ],
  };
}

export function stickerLottie(kind: StickerKind) {
  return {
    v: '5.7.0',
    w: 512,
    h: 512,
    fr: 60,
    ip: 0,
    op: FRAMES,
    layers: STICKERS[kind].map((l, i) => ({
      ty: 4,
      ind: i + 1,
      ip: 0,
      op: FRAMES,
      st: 0,
      sr: 1,
      ks: {
        o: still(100),
        r: l.turn ? track(l.turn.map((v) => [v])) : still(0),
        a: still([256, 265, 0]),
        p: l.dy ? track(l.dy.map((v) => [256, 265 + v, 0])) : still([256, 265, 0]),
        s: l.scale ? track(l.scale.map(([x, y]) => [x, y, 100])) : still([100, 100, 100]),
      },
      shapes: l.shapes.map(lottieShape),
    })),
  };
}

function svgShape(s: Shape): string {
  const fill = `fill="rgb(${s.color.join(',')})"`;
  if (s.type === 'ellipse')
    return `<ellipse cx="${s.x}" cy="${s.y}" rx="${s.w / 2}" ry="${s.h / 2}" ${fill}/>`;
  if (s.type === 'rect')
    return `<rect x="${s.x - s.w / 2}" y="${s.y - s.h / 2}" width="${s.w}" height="${s.h}" rx="24" transform="rotate(45 ${s.x} ${s.y})" ${fill}/>`;
  const points = Array.from({ length: 10 }, (_, i) => {
    const a = (i * Math.PI) / 5 - Math.PI / 2;
    const r = i % 2 ? s.w / 4 : s.w / 2;
    return `${(s.x + r * Math.cos(a)).toFixed(1)},${(s.y + r * Math.sin(a)).toFixed(1)}`;
  });
  return `<polygon points="${points.join(' ')}" ${fill}/>`;
}

/** 缩略图：动画的第一帧，128×128（和 Telegram 给的动态贴纸缩略图一样大） */
export function stickerThumb(kind: StickerKind): string {
  const layers = [...STICKERS[kind]].reverse().map((l) => {
    const [sx, sy] = l.scale?.[0] ?? [100, 100];
    const shapes = [...l.shapes].reverse().map(svgShape).join('');
    return `<g transform="translate(256 265) scale(${sx / 100} ${sy / 100}) translate(-256 -265)">${shapes}</g>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 512 512">${layers.join('')}</svg>`;
}

const gzip = (text: string) =>
  new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();

/** 模拟的取文件接口里这几种名字（files-plugin.ts）：mock-stk-<种类>.svg 缩略图、.tgs 动画，bad 是坏的动画；别的名字是 null */
export async function stickerFile(
  name: string,
): Promise<{ type: string; body: string | ArrayBuffer } | null> {
  const m = /^mock-stk-(cat|star|heart|bad)\.(svg|tgs)$/.exec(name);
  if (!m) return null;
  const kind = (m[1] === 'bad' ? 'heart' : m[1]) as StickerKind;
  if (m[2] === 'svg') return { type: 'image/svg+xml', body: stickerThumb(kind) };
  const data = m[1] === 'bad' ? { w: 512, h: 512, layers: [] } : stickerLottie(kind);
  return { type: 'application/x-tgsticker', body: await gzip(JSON.stringify(data)) };
}
