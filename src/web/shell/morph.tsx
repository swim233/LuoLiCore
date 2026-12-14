import { useLayoutEffect, useRef } from 'react';
import { motion } from 'motion/react';
import { realignSky } from '../components/bubble-sky';
import { createStore, useStore } from '@luoli/ui/store';
import { clamp } from '@luoli/ui/util';
import { bezierAt, cssBezier, EASE_MORPH } from '@luoli/ui/easing';
import { fpsMeter } from '../lib/fps';
import { freezeAt, SLOW } from '../lib/debug';
import { createShell } from './shell';
import { mixRect, snapRect } from './snap';
import { advance, FrameMeter, startSeg, velocityOf, warmMeter, type Clock } from './clock';

/* 外框的做法：?frame=layout 用 Motion 的 layout 动画（两个并列的 layout 元素，对比用）；?frame=pieces 用只动 transform、opacity 的小件（默认） */
const DEFAULT_FRAME: 'layout' | 'pieces' = 'pieces';
const FRAME_MODE = new URLSearchParams(location.search).get('frame') || DEFAULT_FRAME;
export const PIECES = FRAME_MODE === 'pieces';
/* ?reverse=snap：反向用原来干脆折返的做法（整段时长、同一条缓动、不带速度），留给对比。默认是带着速度、按距离缩放时长的 glide */
export const REVERSE_SNAP = new URLSearchParams(location.search).get('reverse') === 'snap';
/* 反向的最短时长（毫秒）：按要走的距离缩放，但不短于这个 */
const REV_MIN = 180;
/* 往目标方向接着走时，起点斜率（以 d 为单位）的上限：超过 3，Hermite 会冲过目标 */
const REV_FWD_SLOPE = 3;
/* 往回折时，转折前外框多往原方向走的距离上限（占整段行程的比例）。开头就按 Esc 要马上收回，多走一截会让人觉得 Esc 没反应：
   至少 2%（约 20 px）；还要走的距离 |d| 大、速度快的时候（几十毫秒内硬折回会像一下子弹回去）放宽到 0.15·|d|，取两者里大的 */
const REV_OVERSHOOT = 0.02;
const REV_OVERSHOOT_REL = 0.15;
/* 为了满足上面的限制缩短后的时长，不短于这个（毫秒，乘 SLOW），约两帧 */
const REV_SHRINK_MIN = 30;

/* ---------- 形变舞台 ----------
   一次形变 = 一个外框（Motion 的 layout 动画）+ 若干内容层（旧内容、新内容）+ 暗层等。
   - 外框（MorphFrame）：一个 position: fixed 的盒子，起点矩形渲染一次，再换成终点矩形，Motion 的 layout 动画做 transform 缩放，
     圆角由 Motion 校正；边线不能校正，用外层盒子的 1px 内边距画（外层是边线色，里面一层是底色，两层各自是 layout 元素，圆角各自校正）。
   - 内容层（旧内容是复制的 DOM，新内容是全屏窗口或复制的新元素）：每一帧读外框此刻的矩形，等比缩放、居中放进去，透明度和模糊由外框的进度 g 决定。
     g 也是从外框的矩形反推的：外框、内容、暗层任何一帧都在同一个进度上，反向时一起退回。 */
export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}
/** 光面的亮边：外面 1 像素的一圈（ring）和一团光晕（glow），里面上沿的一道高光（top），颜色是 [r, g, b, a]（a 是半透明的程度，压在后面的东西上） */
export interface Halo {
  ring: [number, number, number, number];
  glow: [number, number, number, number];
  top: [number, number, number, number];
}
export interface FrameSpec extends Rect {
  radius: number;
  bg: string; // 不透明的底色
  bd: string; // 不透明的边线色（半透明的边线色事先压在底色上）
  /** 外面的亮边；没有就不画（两头都有时随进度从起点的颜色换到终点的） */
  halo?: Halo;
  /** 入场着的卡片（靠 transform 上移，不在像素格上）真正画在的位置，和上面的 left、top 差半个设备像素以内：外框的边在起点附近不吸附，画在这里，见 shellRectAt */
  drawn?: Rect;
  opacity: number;
}
export interface LayerSpec {
  el: HTMLElement; // 整层（挂 transform）
  rect: Rect; // 它自己排版的矩形
  tgt?: HTMLElement; // 接透明度和模糊的那一层（默认 el.firstElementChild）
  role: 'in' | 'out';
  blur: number; // 屏幕上看到的最大模糊半径
  win: [number, number];
  maxS: number;
  /** 局部进度的起点：中途改去别的目标时新加的层，从加进来的那一刻（进度 from）起才开始出现；undefined 就是整段 */
  from?: number;
  /** 中途改去别的目标时，这一层要淡出：记下改道那一刻的进度，之后的透明度再乘上 (1 − 淡出量) */
  fades?: number[];
  at?: (g: number) => Rect;
  /** 光面的层（接透明度的那一层是 .ll-lit）：直接子元素的分组和上一帧写下去的值，第一次用到时取，见 litKids */
  lit?: LitKids;
}
export interface MorphRec extends Clock {
  key: number;
  id: string;
  dur: number;
  /** 起点和终点：进度 p 从 A 走到 B（按创建时的方向）；反向就是 p 走回 A */
  A: FrameSpec;
  B: FrameSpec;
  /** 现在要去的那端：1 去 B，0 回 A */
  dir: 0 | 1;
  layers: LayerSpec[];
  /** 每一帧收到进度 p（0 在起点，1 在终点），用来驱动暗层这些不跟矩形走的东西 */
  drivers: ((g: number) => void)[];
  /** 到达某一端（0 起点、1 终点）时调用；完成后外框和复制的内容层都会被移除 */
  settle: (dir: 0 | 1) => void;
  /** 全屏形变的种类：open 打开、close 关闭、switch 切换 */
  kind?: string;
  /** 外框的矩形不动（切换部件）：进度由计时给，不从矩形反推 */
  timeDriven?: boolean;
  shell?: { update: (p: number, R?: Rect) => void };
  frameEl?: HTMLElement | null;
  layersHost?: HTMLElement | null;
  dead?: boolean;
  g: number;
  startTimer?: number;
  go: boolean;
}
export const morphStore = createStore<{ list: MorphRec[]; rev: number }>({ list: [], rev: 0 });
let keySeq = 0;
const sstep = (x: number, a: number, b: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
/* 光面的光（和抖动）在两端之间换手的进度范围 */
const GLOW_WIN: [number, number] = [0.1, 0.9];
export function lay(
  el: HTMLElement,
  rect: Rect,
  role: 'in' | 'out',
  o: Partial<LayerSpec> = {},
): LayerSpec {
  return Object.assign(
    {
      el,
      rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
      role,
      blur: role === 'out' ? 8 : 10,
      win: [0.16, 0.7] as [number, number],
      maxS: Infinity,
    },
    o,
  );
}
/* 还有形变在走吗。「动画」开关在这时候拨，新设置要等它们都走完才生效：否则 html 上的 .still（所有过渡变成 .12 秒）会立刻套在逐帧写的小件上，速度突变，拨回来又跳一次 */
export const motionBusy = () => morphStore.get().list.some((m) => !m.dead);
const active = () => morphStore.get().list;

/* 外框在两端矩形之间走到哪了：用四条边的位置反推（外框动画对每条边都是同一条缓动，所以每条边的进度都一样） */
function progressOf(m: MorphRec, R: DOMRect) {
  const a = [m.A.left, m.A.top, m.A.left + m.A.width, m.A.top + m.A.height];
  const b = [m.B.left, m.B.top, m.B.left + m.B.width, m.B.top + m.B.height];
  const r = [R.left, R.top, R.right, R.bottom];
  let num = 0,
    den = 0;
  for (let i = 0; i < 4; i++) {
    const d = b[i] - a[i];
    num += (r[i] - a[i]) * d;
    den += d * d;
  }
  return den < 1e-6 ? m.dir : clamp(num / den, 0, 1);
}

/* 光面的层（.ll-lit）形变里的透明度：内容和光各淡各的，直接写各个直接子元素的行内 opacity（不经自定义属性：自定义属性会继承，
   每帧改它，这一层整棵子树都要重算样式；复制的副本、全屏里会话的时间线里元素很多）。
   - 内容：除了光和抖动的所有直接子元素（标题栏、内容、细线……）写内容的值；
   - 光（.ll-lit-glow）：写「它本来的不透明度 × 光的权重」，本来的不透明度读一次记住（复制的副本里是复制那一刻的值，平时 0.15，入场 0.25）；
     要等元素挂到页面上才读得到（副本第一次写样式时还没挂上），读到之前光先不写；
   - 抖动（.ll-lit-grain）：写光的权重。
   子元素的分组第一次用到时取一次，记在层上；个数变了（形变里多出或少了直接子元素）再取。每次写过的元素都记着（touched），收尾时统一清掉。 */
interface LitKids {
  n: number;
  content: HTMLElement[];
  glow: HTMLElement | null;
  grain: HTMLElement | null;
  /** 光本来的不透明度；还没读到是 null */
  base: number | null;
  touched: Set<HTMLElement>;
  /** 上一帧写下去的值（内容、光、抖动），没变就不写 */
  o: string;
  gl: string;
  gr: string;
}
function litKids(t: HTMLElement, prev?: LitKids): LitKids {
  const k: LitKids = {
    n: t.children.length,
    content: [],
    glow: null,
    grain: null,
    base: prev?.base ?? null,
    touched: prev?.touched ?? new Set(),
    o: '',
    gl: '',
    gr: '',
  };
  for (const c of Array.from(t.children) as HTMLElement[]) {
    if (c.classList.contains('ll-lit-glow')) k.glow = c;
    else if (c.classList.contains('ll-lit-grain')) k.grain = c;
    else k.content.push(c);
  }
  return k;
}
function writeLit(k: LitKids, t: HTMLElement, o: string, og: number) {
  if (k.n !== t.children.length) Object.assign(k, litKids(t, k));
  if (o !== k.o) {
    k.o = o;
    for (const c of k.content) {
      c.style.opacity = o;
      k.touched.add(c);
    }
  }
  const g = og < 0.004 ? 0 : og > 0.996 ? 1 : og;
  if (k.glow && k.base === null && k.glow.isConnected) {
    const v = parseFloat(getComputedStyle(k.glow).opacity);
    k.base = Number.isFinite(v) ? v : 0;
  }
  if (k.glow && k.base !== null) {
    const v = (k.base * g).toFixed(4);
    if (v !== k.gl) {
      k.gl = v;
      k.glow.style.opacity = v;
      k.touched.add(k.glow);
    }
  }
  if (k.grain) {
    const v = g.toFixed(3);
    if (v !== k.gr) {
      k.gr = v;
      k.grain.style.opacity = v;
      k.touched.add(k.grain);
    }
  }
}
function clearLit(L: LayerSpec) {
  if (!L.lit) return;
  for (const c of L.lit.touched) c.style.opacity = '';
  L.lit = undefined;
}

function applyLayer(L: LayerSpec, R: Rect, g: number) {
  const gl =
    L.from === undefined ? g : L.from >= 0.999 ? 0 : clamp((g - L.from) / (1 - L.from), 0, 1);
  const b = L.at ? L.at(gl) : R;
  const s = Math.min(b.width / L.rect.width, b.height / L.rect.height, L.maxS);
  const x = b.left + (b.width - L.rect.width * s) / 2 - L.rect.left;
  const y = b.top + (b.height - L.rect.height * s) / 2 - L.rect.top;
  const q = sstep(gl, L.win[0], L.win[1]);
  let o = L.role === 'out' ? 1 - q : q;
  let bl = (L.role === 'out' ? q : (1 - q) * (1 - q)) * L.blur;
  /* 光面的光和抖动不跟内容一起淡：两端各一层，同一条曲线、一头淡出一头淡入，加起来恒为 1，中间不会只剩下一层平的底色 */
  const qg = sstep(gl, GLOW_WIN[0], GLOW_WIN[1]);
  let og = L.role === 'out' ? 1 - qg : qg;
  if (L.fades) {
    for (const p0 of L.fades) {
      const f = sstep(p0 >= 0.999 ? 1 : clamp((g - p0) / (1 - p0), 0, 1), 0, 0.6);
      o *= 1 - f;
      og *= 1 - f;
      bl = Math.max(bl, f * L.blur);
    }
  }
  L.el.style.transform = `translate(${x.toFixed(2)}px, ${y.toFixed(2)}px) scale(${s.toFixed(4)})`;
  const t = L.tgt || (L.el.firstElementChild as HTMLElement) || L.el;
  const fmt = (v: number) => (v < 0.004 ? '0' : v > 0.996 ? '1' : v.toFixed(3));
  if (t.classList.contains('ll-lit')) writeLit((L.lit ??= litKids(t)), t, fmt(o), og);
  else t.style.opacity = fmt(o);
  t.style.filter = bl > 0.08 ? `blur(${(bl / s).toFixed(2)}px)` : 'none';
}

/* 起点是入场着的卡片时，吸附从进度 0 起到这里渐渐加上去（不是一帧就跳到格子上） */
const SNAP_RAMP = 0.04;
/* 复制层、暗层此刻的矩形：两头正好是起点、终点的矩形（交接那一帧里面的东西和真元素一模一样），不吸附 */
function frameRectAt(m: MorphRec, p: number): Rect {
  return mixRect(m.A, m.B, p);
}
/* 外框（shell）此刻的矩形。四条边各自吸附到设备像素（和浏览器画真元素时一样：边落在整数的设备像素上）：
   不吸附时边落在小数位上，一像素宽的边线逐帧在「一条亮线」和「两条淡线」之间换，亮度在 124 到 280 之间来回闪（形变中段每帧位移大时是一闪一闪，尾段是在爬）。
   终点（真窗口、平时的卡片）吸附以后正好是真元素画出来的位置。复制层不吸附：里面是内容，两头要和真元素的矩形一模一样，中间的差不到半个设备像素，看不出。
   例外：起点是入场着的卡片（FrameSpec.drawn）时，真卡片靠 transform 上移，不在像素格上，起点附近不吸附（第一帧和真卡片一样），随进度渐渐吸附上去；
   外框从真卡片画出来的位置起步，复制层仍从卡片的矩形起步，两者差不到半个设备像素，真卡片自己也是这样（边画在这里，里面的字照卡片的矩形排） */
function shellRectAt(m: MorphRec, p: number): Rect {
  const raw = mixRect(m.A.drawn ?? m.A, m.B, p);
  const snapped = snapRect(raw, window.devicePixelRatio || 1);
  const k = m.A.drawn ? sstep(p, 0, SNAP_RAMP) : 1;
  return k >= 1 ? snapped : mixRect(raw, snapped, k);
}
/* ---------- 进度的时钟 ----------
   形变走到哪了（m.p）由 clock.ts 的时钟给，外框、内容层、暗层都读它：按画出来的帧走，一帧最多推进帧间隔的两倍多一点，
   卡住时画面停住、卡完接着走；第一帧画起点，终点那一帧画出来以后才交接（规矩和理由见 clock.ts）。这里管每一帧调它、画、交接和兜底 */
/* 页面被藏起来（rAF 停了）超过这么久，形变直接收尾（没人看）：回来时不会停在半路 */
const STALL_MS = 1000;
const easeMorph = (u: number) => bezierAt(EASE_MORPH, u);
/* 这台机器上的帧间隔：每次形变里画出来的帧都记进来，跨形变留着，上限和第一步按它定。
   页面载入后先用一小段空的 rAF 攒够样本（攒完就停），第一次形变就用对的上限，不用先按 60 Hz 的走头几帧 */
const meter = new FrameMeter();
if (typeof requestAnimationFrame === 'function')
  warmMeter(meter, (cb) => requestAnimationFrame(cb));
const stepOf = (m: MorphRec, ts: number) =>
  advance(m, ts, {
    auto: PIECES ? { to: m.dir, dur: m.dur / 1000, ease: easeMorph } : undefined,
    freeze: freezeAt(),
    meter,
  });

let loopOn = false;
let watch: ReturnType<typeof setTimeout> | undefined;
/* 立刻按此刻的进度把所有层的样式写一遍（新加的层要在浏览器画下一帧之前就位，不然会闪一帧） */
export function applyNow() {
  tick();
}
/* 把每个形变此刻的进度写进外框、内容层、暗层 */
function tick(ts?: number) {
  for (const m of active()) {
    if (m.dead || !m.frameEl) continue;
    const g = clamp(m.p, 0, 1);
    const R = frameRectAt(m, g);
    const dbg = (window as Window & { __morphDebug?: unknown[] }).__morphDebug;
    if (dbg) dbg.push([performance.now(), g, progressOf(m, m.frameEl.getBoundingClientRect()), ts]);
    m.g = g;
    const rr = R;
    for (const L of m.layers) applyLayer(L, rr, g);
    m.shell?.update(g, shellRectAt(m, g));
    for (const d of m.drivers) d(g);
  }
}
/* 每一帧：先让到了终点并且已经画出来的形变交接，其余的时钟走一步，再写样式。
   兜底：形变没走完时每一帧都会再排下一帧；任何一步出错就把所有形变收尾，免得暗层和外框留在屏幕上；
   页面被藏起来、rAF 停了超过 STALL_MS（计时器每画一帧就重排一次，只有帧停了才会走到）也收尾；
   页面可见时不收尾：卡顿过后下一帧就会来，接着走，不会卡死 */
function loop(ts: number) {
  try {
    for (const m of [...active()]) {
      if (m.dead || !m.frameEl) continue;
      if (m.ended) finishMorph(m, m.dir);
      else stepOf(m, ts);
    }
    tick(ts);
  } catch (e) {
    console.error(e);
    finishAll();
  }
  if (active().some((m) => !m.dead)) {
    requestAnimationFrame(loop);
    clearTimeout(watch);
    watch = setTimeout(stalled, STALL_MS);
  } else {
    loopOn = false;
    clearTimeout(watch);
  }
}
/* 把所有形变收尾：一个出错不让其余的收不了尾（出错的那个留在 console 里） */
function finishAll() {
  for (const m of [...active()]) {
    try {
      finishMorph(m, m.dir);
    } catch (e) {
      console.error(e);
    }
  }
}
function stalled() {
  if (!loopOn) return;
  if (document.hidden) finishAll();
  else watch = setTimeout(stalled, STALL_MS);
}
function startLoop() {
  if (loopOn) return;
  loopOn = true;
  requestAnimationFrame(loop);
  clearTimeout(watch);
  watch = setTimeout(stalled, STALL_MS);
}

export function startMorph(
  spec: Omit<MorphRec, 'key' | 'dir' | 'g' | 'p' | 'go' | 'dead'>,
): MorphRec {
  spec.dur *= SLOW;
  const m: MorphRec = Object.assign(spec, {
    key: ++keySeq,
    dir: 1 as 0 | 1,
    g: 0,
    p: 0,
    go: false,
    dead: false,
  });
  fpsMeter.begin();
  morphStore.set((s) => ({ list: [...s.list, m], rev: s.rev + 1 }));
  return m;
}
/* 反向（或再反向）：外框从此刻的位置走向新的那一端，内容层跟着走 */
export function setDir(m: MorphRec, dir: 0 | 1) {
  if (m.dead || m.dir === dir) return;
  m.dir = dir;
  m.go = true;
  m.pTarget = undefined;
  if (PIECES) {
    if (REVERSE_SNAP) snap(m);
    else glide(m);
  } else {
    setTimeout(() => {
      if (!m.dead && m.pTarget !== m.dir) runTime(m);
    }, 100);
  }
  morphStore.set((s) => ({ list: [...s.list], rev: s.rev + 1 }));
}
/* 从此刻的进度、带着此刻的速度走向 m.dir 那一端。
   时长按要走的距离缩放（整段 × 距离），不短于 REV_MIN；曲线是三次 Hermite：起点的斜率等于此刻的速度，终点斜率 0。
   速度朝着目标就接着往前走，背着目标就先往原方向再冲一点点（动量）再折回来，不会在转折那一帧速度突变。
   起点斜率 s = v·D/d 不截断：s 和 D 成正比，起点速度 d·s/D = v，所以任何一条限制（见下）都靠缩短 D 来满足，D 缩短、s 跟着等比变小，起点速度不变。
   限制：往目标方向走时 s ≤ 3（再大会冲过目标）；往回折时冲出去的量不超过 REV_OVERSHOOT 那一档，也不超过原方向剩下的距离的 90%（不冲出 0~1 的范围）。
   缩短时可以低于 REV_MIN：开头按 Esc 本来就该很快收回，减速更急，但起点速度不变，速度仍然连续 */
function hermite(s: number) {
  return (t: number) => s * (t * t * t - 2 * t * t + t) + (-2 * t * t * t + 3 * t * t);
}
export function glide(m: MorphRec) {
  const target = m.dir;
  const p0 = clamp(m.p, 0, 1);
  const v = velocityOf(m, freezeAt() >= 0);
  m.pTarget = target;
  const d = target - p0;
  if (freezeAt() >= 0) return;
  if (Math.abs(d) < 0.003) {
    /* 已经在那一端：下一帧画到位，再交接 */
    startSeg(m, target, 0, (u) => u);
    return;
  }
  let D = Math.max(REV_MIN * SLOW, m.dur * Math.abs(d)) / 1000;
  const head = v > 0 ? 1 - p0 : p0; // 往原方向冲，最多冲到范围的边
  const cap = Math.min(head * 0.9, Math.max(REV_OVERSHOOT, REV_OVERSHOOT_REL * Math.abs(d)));
  const dMin = (REV_SHRINK_MIN * SLOW) / 1000;
  let sl = (v * D) / d;
  for (let i = 0; i < 24; i++) {
    if (sl > REV_FWD_SLOPE) {
      D = (REV_FWD_SLOPE * Math.abs(d)) / Math.abs(v);
      sl = REV_FWD_SLOPE;
      break;
    }
    const e = hermite(sl);
    let mn = 0;
    for (let k = 1; k <= 80; k++) mn = Math.min(mn, e(k / 80));
    const over = -mn * Math.abs(d);
    if (over <= cap || D <= dMin) break;
    /* 冲出量大致和 D 成正比：按超出的比例缩短（每次至少缩 10%、最多缩到 30%），几次就收敛 */
    D = Math.max(dMin, D * clamp((0.9 * cap) / over, 0.3, 0.9));
    sl = (v * D) / d;
  }
  startSeg(m, target, D, hermite(sl));
}
/* 原来的反向：从此刻的值出发，整段时长、同一条缓动曲线，不带速度（起步斜率不是 0，转折那一帧速度突变） */
function snap(m: MorphRec) {
  m.pTarget = m.dir;
  if (freezeAt() >= 0) return;
  startSeg(m, m.dir, m.dur / 1000, easeMorph);
}
/* ?frame=layout：进度的计时和外框的 layout 动画同一帧启动（外框动画开始时的回调里启动它；万一外框没有动画，100 ms 后兜底自己启动）。小件外框（默认）由时钟在第一帧自己起算 */
function runTime(m: MorphRec, fromLayout = false) {
  if (freezeAt() >= 0) return;
  if (m.pTarget === m.dir && m.started && !fromLayout) return;
  startSeg(m, m.dir, m.dur / 1000, easeMorph);
}

/* 等某一类形变都结束了再做某件事（现在没有就马上做）。用来把「会让桌面重排的操作」排在形变后面，或者排在「先退回」后面 */
const waiters: { match: (m: MorphRec) => boolean; fn: () => void }[] = [];
export function whenMorphsDone(match: (m: MorphRec) => boolean, fn: () => void) {
  if (!active().some((m) => !m.dead && match(m))) {
    fn();
    return;
  }
  waiters.push({ match, fn });
}
function runWaiters() {
  for (const w of [...waiters]) {
    if (active().some((m) => !m.dead && w.match(m))) continue;
    waiters.splice(waiters.indexOf(w), 1);
    try {
      w.fn();
    } catch (e) {
      console.error(e);
    }
  }
}
/* 到达一端：清理外框和内容层，回调收尾 */
function finishMorph(m: MorphRec, dir: 0 | 1 = m.dir) {
  if (m.dead) return;
  m.dead = true;
  m.seg = undefined;
  fpsMeter.end();
  for (const L of m.layers) {
    L.el.style.willChange = '';
    const t = L.tgt || (L.el.firstElementChild as HTMLElement);
    if (t) {
      t.style.willChange = '';
      t.style.opacity = '';
      t.style.filter = '';
    }
    clearLit(L);
    L.el.style.transform = '';
  }
  morphStore.set((s) => ({ list: s.list.filter((x) => x !== m), rev: s.rev + 1 }));
  try {
    m.settle(dir);
  } catch (e) {
    console.error(e);
  }
  m.drivers.forEach((d) => d(dir));
  m.layers.forEach((L) => {
    if (L.el.dataset.clone === '1') L.el.remove();
  });
  runWaiters();
}

/* 外框：两个并列的 layout 元素（不是父子）：外面一个是边线色，里面一个缩进 1px 是底色。
   两个元素的矩形各自从起点动画到终点，缓动、时长相同，所以任何一帧里里面那个都正好比外面那个小 1px 一圈：边线始终 1px，圆角各自由 Motion 校正。
   （试过父子嵌套：Motion 会让子元素保持自己最终的大小、不跟着父元素缩放，不是想要的） */
function MorphFrame({ m }: { m: MorphRec }) {
  const dur = m.dur / 1000;
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    m.frameEl = ref.current;
    startLoop();
    tick();
    /* 起点矩形渲染过一次了，下一帧换成终点矩形，Motion 从起点动画到终点 */
    const raf = requestAnimationFrame(() => {
      if (m.dead) return;
      m.go = true;
      m.dir = 1;
      setTimeout(() => {
        if (!m.dead && m.pTarget !== m.dir) runTime(m);
      }, 100);
      morphStore.set((s) => ({ list: [...s.list], rev: s.rev + 1 }));
    });
    return () => cancelAnimationFrame(raf);
  }, [m]);
  const r = m.go ? (m.dir ? m.B : m.A) : m.A;
  const tr = `${dur}s ${cssBezier(EASE_MORPH)}`;
  const t = { layout: { duration: dur, ease: EASE_MORPH } };
  return (
    <>
      <motion.div
        ref={ref}
        layout
        className="mf"
        data-morph={m.id}
        style={{
          left: r.left,
          top: r.top,
          width: r.width,
          height: r.height,
          borderRadius: r.radius,
          background: r.bd,
          opacity: r.opacity,
          willChange: 'transform',
          transition: `background-color ${tr}, opacity ${tr}`,
        }}
        transition={t}
        onLayoutAnimationStart={() => {
          if (m.go) runTime(m, true);
        }}
        onLayoutAnimationComplete={() => {
          if (m.go && !m.dead) finishMorph(m, m.dir);
        }}
      />
      <motion.div
        layout
        className="mf mf-in"
        style={{
          left: r.left + 1,
          top: r.top + 1,
          width: Math.max(0, r.width - 2),
          height: Math.max(0, r.height - 2),
          borderRadius: Math.max(0, r.radius - 1),
          background: r.bg,
          opacity: r.opacity,
          willChange: 'transform',
          transition: `background-color ${tr}, opacity ${tr}`,
        }}
        transition={t}
      />
    </>
  );
}

function PieceFrame({ m }: { m: MorphRec }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    m.shell = createShell(ref.current!, m.A, m.B);
    m.frameEl = ref.current;
    startLoop();
    tick();
  }, [m]);
  return <div className="fs-shell" ref={ref} />;
}
function MorphWrap({ m }: { m: MorphRec }) {
  const ref = useRef<HTMLDivElement>(null);
  /* 内容层和小件挂进容器：要等 MorphFrame 和这个容器的 ref 都就位，所以放在父元素的 layout effect 里 */
  useLayoutEffect(() => {
    const host = ref.current;
    if (!host) return;
    m.layersHost = host;
    for (const L of m.layers) {
      if (L.el.parentNode !== host && L.el.dataset.clone === '1') {
        host.append(L.el);
        (L.el as HTMLElement & { _restore?: () => void })._restore?.();
        realignSky(L.el);
      }
      L.el.style.willChange = 'transform';
      (L.tgt || (L.el.firstElementChild as HTMLElement) || L.el).style.willChange =
        'opacity, filter';
    }
    tick();
  }, [m]);
  return (
    <div className="mf-wrap">
      {FRAME_MODE === 'pieces' ? <PieceFrame m={m} /> : <MorphFrame m={m} />}
      <div className="mf-layers" ref={ref} />
    </div>
  );
}

export function MorphHost() {
  const list = useStore(morphStore, (s) => s.list);
  return (
    <>
      {list.map((m) => (
        <MorphWrap key={m.key} m={m} />
      ))}
    </>
  );
}
