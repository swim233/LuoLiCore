import type { Accent } from '@luoli/ui/accent';

/* 窗口的颜色：每个窗口（桌面卡片、全屏窗口、「此刻」的小窗）里，控件和内容用这个部件自己的颜色，不用全局的青。
   做法是组件库的「换强调色」（@luoli/ui/accent、tokens.css）：窗口最外层写 --ll-accent 和 --ll-state，里面的东西继承；
   选中的底、按钮、开关、链接、聚焦的框、光标这些由强调色算出来的变量在这一层重新算；浮层（下拉、菜单、弹出框、对话框）挂在页面最外层继承不到，
   经 React 的上下文（AccentProvider）取打开它的窗口的颜色。不在任何窗口里的东西（顶栏状态钮的焦点框、提示条、悬停说明）仍是全局的青。

   两种颜色分开用：
   - 强调色 = 部件定义里固定的 lit.hue，「点中的、能操作的」用它（选中的底、按钮、开关、链接、聚焦的框、「N 分钟后」这类跟着窗口走的标签）。
     不用跟着状态变的那个（litHue）：「此刻」固定是淡蓝，回复中、出错时控件不变色，只有窗口的光照旧变。
   - 状态色 = 每个窗口另配的一种，「现在是什么情况」用它（任务的条件成立、设置的未保存和正在请求、「此刻」的等待合并），
     Tag、Dot、Spinner、Badge 的 tone="state"。窗口的强调色已经用在每个控件上，状态得有另一种颜色才看得出来：
     它和强调色同一路（色相往一边转开约 33 度，亮度、饱和度相近），又和出错的红、洛璃的金、成功的绿分得开。没有配的窗口（今日概况没有用到状态色的地方）状态色就是部件色。
   表示「是什么」的颜色不跟窗口走：工具的青、思考中的颜色、成功的绿、出错的红、重试的橙、洛璃的金、洛璃和自己的气泡的靛蓝、别人气泡的灰。 */

/** 各窗口的状态色 */
const STATE_COLORS: Readonly<Record<string, string>> = {
  sessions: '#31cbee',
  tasks: '#d69afd',
  settings: '#7ac4f3',
  now: '#71c4fe',
};

const cache = new Map<string, Accent>();
/** 一个窗口用的强调色和状态色。同一个窗口每次给同一个对象：写进上下文（AccentProvider）的值不变，里面的浮层不会白白重画 */
export function winAccent(id: string, hue: string): Accent {
  const key = `${id}\n${hue}`;
  let a = cache.get(key);
  if (!a) {
    a = { accent: hue, state: STATE_COLORS[id] ?? hue };
    cache.set(key, a);
  }
  return a;
}

/* ---------- 颜色换算 ---------- */

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
function linearToSrgb(c: number): number {
  return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
}

export interface Oklch {
  L: number;
  C: number;
  /** 度，0–360 */
  H: number;
}
/** 十六进制颜色（6 位）的 OKLCH；不是 6 位十六进制时返回 null */
export function oklchOf(hex: string): Oklch | null {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return null;
  const [r, g, b] = [0, 2, 4].map((i) =>
    srgbToLinear(parseInt(m[1]!.slice(i, i + 2), 16) / 255),
  ) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const mm = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const a = 1.9779984951 * l - 2.428592205 * mm + 0.4505937099 * s;
  const bb = 0.0259040371 * l + 0.7827717662 * mm - 0.808675766 * s;
  return {
    L: 0.2104542553 * l + 0.793617785 * mm - 0.0040720468 * s,
    C: Math.hypot(a, bb),
    H: ((Math.atan2(bb, a) * 180) / Math.PI + 360) % 360,
  };
}
function oklchToLinear({ L, C, H }: Oklch): [number, number, number] {
  const a = C * Math.cos((H * Math.PI) / 180);
  const b = C * Math.sin((H * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}
/** OKLCH 转十六进制；超出 sRGB 色域时保持亮度和色相、把色度降到刚好装得下 */
export function oklchToHex(c: Oklch): string {
  let C = c.C;
  let rgb = oklchToLinear({ ...c, C });
  while (C > 0 && rgb.some((x) => x < -0.0005 || x > 1.0005)) {
    C = Math.max(0, C - 0.002);
    rgb = oklchToLinear({ ...c, C });
  }
  return (
    '#' +
    rgb
      .map((x) =>
        Math.round(Math.min(1, Math.max(0, linearToSrgb(Math.min(1, Math.max(0, x))))) * 255)
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
  );
}

/* ---------- 顶栏选中的底 ---------- */

/* 顶栏的标签条的滑块、「设置」钮开着时的底也用窗口的颜色，但它们不在窗口里，不能换强调色，由这里算出一个颜色直接写上去。
   窗口里选中的底是 15% 的强调色，顶栏的深底（--ll-lit-base，#080a13）偏蓝，同样的做法在这里行不通，按颜色分两种：
   - 蓝系（会话、此刻、设置）：窗口色和深底的色相相近，掺进去只是变亮、看不出蓝，又暗又灰（会话的蓝掺 26% 后还偏青）。
     改在 OKLCH 里取一个实色：亮度 0.46，色度取窗口色的 80%，色相不动，只有色相在纯蓝（262 度）以下的会话往纯蓝挪 80%（250 度到 260 度）。
     白字对比度 6.8 以上。
   - 其余（任务的粉、今日概况的青绿）：窗口色掺在透明上，份额按色相离深底多远补偿（compensatedMix）。 */

/** 深底（--ll-lit-base，#080a13）的 OKLCH 色相 */
const BASE_HUE = 273;
/** 纯蓝的 OKLCH 色相 */
const PURE_BLUE = 262;
/** 蓝系取实色的做法：亮度 L，色度是窗口色的 k 倍，色相向纯蓝挪 shift 成（只往蓝挪，已经在纯蓝上面的不动） */
const BLUE_PICK = { L: 0.46, k: 0.8, shift: 0.8 } as const;

/** 顶栏选中的底占窗口色的份额（百分数）：色相离深底 90 度以上的占 15%，和深底同色相的占 30%，中间线性。
    窗口色离深底的色相越近，掺进去越只亮不显色，所以越多掺；粉、青绿离底色远，掺 15% 已经看得出颜色 */
export function compensatedMix(hex: string): number {
  const o = oklchOf(hex);
  if (!o) return 15;
  const d = Math.abs(o.H - BASE_HUE);
  const dist = Math.min(d, 360 - d);
  return Math.round(15 + 15 * Math.max(0, 1 - dist / 90));
}

/** 蓝系：色相在 200–300 度的窗口色（会话、此刻、设置） */
export function isBlueFamily(hex: string): boolean {
  const o = oklchOf(hex);
  return !!o && o.H >= 200 && o.H <= 300;
}

/** 一个窗口色在顶栏选中的底该用的颜色（CSS 颜色）；不是 6 位十六进制颜色时是 undefined（用全局强调色的 15%） */
export function topBarBg(hue: string): string | undefined {
  const o = oklchOf(hue);
  if (!o) return undefined;
  if (isBlueFamily(hue)) {
    const H = o.H < PURE_BLUE ? o.H + (PURE_BLUE - o.H) * BLUE_PICK.shift : o.H;
    return oklchToHex({ L: BLUE_PICK.L, C: o.C * BLUE_PICK.k, H });
  }
  return `color-mix(in srgb, ${hue} ${compensatedMix(hue)}%, transparent)`;
}
