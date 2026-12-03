/* 气泡里「预先糊好」的背景。
   气泡的毛玻璃用实时模糊（lib/glass.ts），气泡自己 backdrop-filter: blur(20px) saturate(1.3)，不需要这个文件。「预先糊好」那一做法在气泡里垫一层背景（app.css 的 .bubble-sky），
   这层背景要和实时模糊出来的样子接得上：气泡后面是窗口的光面（.ll-lit），也就是平的底色加上两团光（.ll-lit-glow 里的 .ll-lit-o1、.ll-lit-o2），再盖一层极淡的抖动；
   抖动糊开以后没有细节，两团光本来就是柔的，糊开几乎看不出变化，所以垫的这层直接画「底色加两团光」就行，不用真的糊。
   做法：气泡挂上时（components/bubble-sky.ts）量这个窗口里两团光此刻的位置、大小、不透明度，把它们画成两层径向渐变，底色是窗口的底色，颜色都先做 saturate(1.3)
   （实时模糊的 backdrop-filter 带着 saturate；颜色的叠加对 (r, g, b) 是线性的，先对各层做 saturate 再叠，和先叠再整体 saturate 一样，这样不用给每个气泡一个 filter）。
   光在慢慢挪（十来秒一个来回），垫的这层只在整层淡入淡出的 0.26 秒里用，取挂上那一刻的样子就行，不逐帧跟。
   样式直接写在这层自己身上（行内），图和颜色都是字面的值，没有 var()：气泡滚动时每帧要改这层的位移（--sk-x、--sk-y），样式每次重算，
   background-image 里要是有 var()，每次都得把整个值重新代入、重新解析；写成字面的值就只剩位置里那两个短的 var()。 */

/** saturate(s) 的 3×3 矩阵（W3C filter effects 规范里的那个），按行排：[R' ← R G B, G' ← R G B, B' ← R G B] */
export function saturateMatrix(s: number): number[] {
  return [
    0.213 + 0.787 * s,
    0.715 - 0.715 * s,
    0.072 - 0.072 * s,
    0.213 - 0.213 * s,
    0.715 + 0.285 * s,
    0.072 - 0.072 * s,
    0.213 - 0.213 * s,
    0.715 - 0.715 * s,
    0.072 + 0.928 * s,
  ];
}
const SKY_SATURATE = 1.3;
export type RGB = [number, number, number];
const clamp255 = (v: number) => Math.max(0, Math.min(255, v));
/** 一个颜色做 saturate */
export function saturate(c: RGB, s = SKY_SATURATE): RGB {
  const m = saturateMatrix(s);
  return [0, 3, 6].map((i) => clamp255(m[i] * c[0] + m[i + 1] * c[1] + m[i + 2] * c[2])) as RGB;
}

/** 一团光的浓度（相对圆心，每 10% 一档），和库的 surfaces/lit.css 里 .ll-lit-glow > i 的渐变一致：圆心 44%，往外按 (1 − r²)² 落到 0 */
const GLOW_STOPS = [44, 43.1, 40.6, 36.4, 31, 24.8, 18, 11.4, 5.7, 1.6, 0];

/** 窗口里的一团光，位置、大小是窗口排版的像素（相对窗口左上角），alpha 是整团的不透明度（光层的 × 这一团自己的） */
export interface LitOrb {
  cx: number;
  cy: number;
  d: number;
  alpha: number;
  rgb: RGB;
}
export interface LitSkyStyle {
  color: string;
  image: string;
  size: string;
  position: string;
  repeat: string;
}
const n2 = (v: number) => String(Math.round(v * 100) / 100);
const rgbStr = (c: RGB) => `${Math.round(c[0])}, ${Math.round(c[1])}, ${Math.round(c[2])}`;

/** 照光面画一层背景：底色，加每团光一层径向渐变（后面的盖在前面的上面，和窗口里的先后一致）。位置里的 --sk-x、--sk-y 是「窗口的左上角相对这个气泡的左上角」 */
export function litSkyStyle(base: RGB, orbs: LitOrb[]): LitSkyStyle {
  const top = [...orbs].reverse();
  const image = top.map((o) => {
    const c = saturate(o.rgb);
    const stops = GLOW_STOPS.map(
      (p, i) => `rgba(${rgbStr(c)}, ${((p / 100) * o.alpha).toFixed(4)}) ${i * 10}%`,
    );
    return `radial-gradient(closest-side, ${stops.join(', ')})`;
  });
  return {
    color: `rgb(${rgbStr(saturate(base))})`,
    image: image.join(', '),
    size: top.map((o) => `${n2(o.d)}px ${n2(o.d)}px`).join(', '),
    position: top
      .map(
        (o) =>
          `calc(var(--sk-x) + ${n2(o.cx - o.d / 2)}px) calc(var(--sk-y) + ${n2(o.cy - o.d / 2)}px)`,
      )
      .join(', '),
    repeat: 'no-repeat',
  };
}

/* 颜色字符串（getComputedStyle 给的 rgb()、color(srgb …)、注册成 <color> 的变量）取 (r, g, b)；认不出返回 null */
export function parseRGB(str: string): RGB | null {
  const s = str.trim();
  let m = /^rgba?\(([^)]+)\)/.exec(s);
  if (m) {
    const p = m[1]
      .split(/[\s,/]+/)
      .filter(Boolean)
      .map(Number);
    return p.length >= 3 && p.slice(0, 3).every(Number.isFinite) ? [p[0], p[1], p[2]] : null;
  }
  m = /^color\(srgb\s+([^)]+)\)/.exec(s);
  if (m) {
    const p = m[1]
      .split(/[\s/]+/)
      .filter(Boolean)
      .map(Number);
    return p.length >= 3 && p.slice(0, 3).every(Number.isFinite)
      ? [p[0] * 255, p[1] * 255, p[2] * 255]
      : null;
  }
  m = /^#([0-9a-f]{6})$/i.exec(s);
  if (m) return [0, 2, 4].map((i) => parseInt(m![1].slice(i, i + 2), 16)) as RGB;
  return null;
}
/** 两个颜色按比例混（a 占 t），和库里小的一团光的颜色（--ll-lit-hue 掺 38% 的白）同一个算法 */
export const mixRGB = (a: RGB, b: RGB, t: number): RGB => [
  a[0] * t + b[0] * (1 - t),
  a[1] * t + b[1] * (1 - t),
  a[2] * t + b[2] * (1 - t),
];

/** 整层光从放大 from 倍换成放大 to 倍（以 (ox, oy) 为不动点）以后，一团光在哪里、多大：入场、退场的过渡还没走完时，垫的这层直接画走完以后的样子 */
export function retarget(o: LitOrb, from: number, to: number, ox: number, oy: number): LitOrb {
  const k = from > 0 ? to / from : 1;
  return { ...o, cx: ox + (o.cx - ox) * k, cy: oy + (o.cy - oy) * k, d: o.d * k };
}

const BASE_FALLBACK: RGB = [15, 20, 50];
/** 读窗口（.w-card.ll-lit）此刻的样子，给 litSkyStyle 用：底色、光的颜色、两团光现在在哪里（取它们的屏幕矩形，除掉窗口自己的缩放）。读不出光时只有底色 */
export function readLitSky(card: HTMLElement): LitSkyStyle | null {
  const cs = getComputedStyle(card);
  const base =
    parseRGB(getComputedStyle(document.documentElement).getPropertyValue('--ll-lit-base')) ??
    BASE_FALLBACK;
  const glow = card.querySelector<HTMLElement>(':scope > .ll-lit-glow');
  const hue = parseRGB(cs.getPropertyValue('--ll-lit-hue'));
  const cr = card.getBoundingClientRect();
  if (!glow || !hue || card.offsetWidth < 1 || card.offsetHeight < 1) return litSkyStyle(base, []);
  const kx = cr.width / card.offsetWidth,
    ky = cr.height / card.offsetHeight;
  /* 入场、退场的过渡（光涨开、变亮，1 秒上下）可能还在走：垫的这层只用 0.26 秒，之后换回实时的，实时的那层已经走得更远了；
     所以画走完以后的样子（入场：放大 --ll-lit-grow 倍、亮度到上限；否则放大 1 倍、平时的亮度）。亮一下是一段动画，不好预测，那时按此刻的样子 */
  const gcs = getComputedStyle(glow);
  const root = getComputedStyle(document.documentElement);
  const tok = (name: string, dflt: number) => {
    const v = parseFloat(root.getPropertyValue(name));
    return Number.isFinite(v) ? v : dflt;
  };
  const settle = !card.hasAttribute('data-lit-flash');
  const entered = card.hasAttribute('data-lit-in');
  const nowScale = new DOMMatrix(gcs.transform === 'none' ? undefined : gcs.transform).a || 1;
  const toScale = settle ? (entered ? tok('--ll-lit-grow', 1.5) : 1) : nowScale;
  /* 暗着（根上有 data-lit-dim，和核心服务的连接断了）：光收到 --ll-lit-dim-glow 倍 */
  const dim = document.documentElement.hasAttribute('data-lit-dim')
    ? tok('--ll-lit-dim-glow', 0.3)
    : 1;
  const layerAlpha = settle
    ? tok('--ll-lit-bright', 0.25) * (entered ? 1 : tok('--ll-lit-rest', 0.6)) * dim
    : parseFloat(gcs.opacity);
  const [ox, oy] = gcs.transformOrigin.split(' ').map(parseFloat);
  const orbs: LitOrb[] = [];
  for (const [cls, rgb] of [
    ['ll-lit-o1', hue],
    ['ll-lit-o2', mixRGB(hue, [255, 255, 255], 0.62)],
  ] as const) {
    const el = glow.querySelector<HTMLElement>(':scope > .' + cls);
    if (!el) continue;
    const r = el.getBoundingClientRect();
    const own = parseFloat(getComputedStyle(el).opacity);
    const alpha = layerAlpha * own;
    if (!(alpha > 0) || r.width < 1) continue;
    const orb: LitOrb = {
      cx: (r.left + r.width / 2 - cr.left) / kx,
      cy: (r.top + r.height / 2 - cr.top) / ky,
      d: r.width / kx,
      alpha,
      rgb,
    };
    orbs.push(
      Number.isFinite(ox) && Number.isFinite(oy) ? retarget(orb, nowScale, toScale, ox, oy) : orb,
    );
  }
  return litSkyStyle(base, orbs);
}
