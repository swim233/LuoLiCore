/* 动画的曲线和时长：每一条只在这里定义一次，别处都引用。
   - 位移用弹簧 soft（阻尼 .86、劲度 300），弹出来的小东西用 pop（.68、340），整页的长开用 view（.84、250，每帧自己推着走，见面板的 shell/morph.ts）。
     CSS 里用的是把同一种走法记成的 linear(…)，由这里在模块加载时算好、写进 <head> 里一个 <style>；
   - tokens.css 里另有一份近似的值，给只引样式、没有加载这个模块的项目用。 */

export type Bezier = [number, number, number, number];
export const cssBezier = (b: Bezier) => `cubic-bezier(${b.join(',')})`;

/* ---------- 弹簧 ---------- */
export interface Spring {
  /** 阻尼比，1 是不回弹 */
  damping: number;
  /** 劲度（每秒平方） */
  stiffness: number;
}
export const SPRING_VIEW: Spring = { damping: 0.84, stiffness: 250 };
export const SPRING_SOFT: Spring = { damping: 0.86, stiffness: 300 };
export const SPRING_POP: Spring = { damping: 0.68, stiffness: 340 };

/** 弹簧推着走的一个数：位置和速度（每秒） */
export interface Body {
  p: number;
  v: number;
  /** 正在匀减速落地：往哪落，开始时还差多远，走了几秒，一共几秒 */
  land?: { goal: number; left: number; t: number; sec: number } | null;
  /** 回弹的弹簧冲过了哪个终点 */
  over?: number | null;
}
/** 往 goal 走 sec 秒，走到了就正好停在 goal 上。分四小步积分，刷新率高低走出来的样子一样。
    收尾不等弹簧自己停：它最后 0.3 秒只在蹭不到 1% 的路，看着早就到了，字却还糊着。
    等「从这里匀着刹车、正好停在终点」要用的力和弹簧眼下的力一样大时，换成匀减速落地：速度和力都接得上，前面一点不变，不冲过头。
    回弹的（阻尼小于 √½，两个力碰不上）照旧冲过去，弹回来的那一程才落地。落地的半路上换了 goal 就松开刹车，照眼下的速度接着走 */
export function springStep(b: Body, goal: number, sec: number, s: Spring = SPRING_VIEW) {
  const { damping: z, stiffness: k } = s;
  const w = Math.sqrt(k);
  const h = sec / 4;
  const bouncy = 2 * z * z < 1;
  /* 速度是剩下的路的这么多倍时，匀减速要的力 v² ÷ 2r 正好等于弹簧的 2zwv − kr */
  const brake = w * (2 * z + (bouncy ? 0 : Math.sqrt(4 * z * z - 2)));
  if (b.land?.goal !== goal) b.land = null;
  for (let i = 0; i < 4; i++) {
    const left = goal - b.p;
    if (!b.land && (!bouncy || b.over === goal) && b.v * left > 0 && b.v / left >= brake)
      b.land = { goal, left, t: 0, sec: (2 * left) / b.v };
    const l = b.land;
    if (l) {
      l.t += h;
      const q = Math.max(0, 1 - l.t / l.sec);
      b.p = goal - l.left * q * q;
      b.v = ((2 * l.left) / l.sec) * q;
    } else {
      b.v += (k * left - 2 * z * w * b.v) * h;
      b.p += b.v * h;
      if (left * (goal - b.p) < 0) b.over = goal;
    }
    if (l ? b.v === 0 : Math.abs(goal - b.p) < 1e-5 && Math.abs(b.v) < 0.005) {
      Object.assign(b, { p: goal, v: 0, land: null, over: null });
      return;
    }
  }
}
/** 停下来了：正好在终点上，不再动 */
export const settled = (b: Body, goal: number) => b.p === goal && b.v === 0;

/* 弹簧从 0 走到 1，每毫秒走到哪 */
function walk(s: Spring): number[] {
  const b: Body = { p: 0, v: 0 };
  const at = [0];
  while (!settled(b, 1)) {
    springStep(b, 1, 0.001, s);
    at.push(b.p);
  }
  return at;
}
/** 弹簧从 0 走到 1 的样子写成 CSS 的 linear(…)，和它的时长（毫秒） */
export function springCurve(s: Spring): { ms: number; css: string } {
  const at = walk(s);
  const ms = at.length - 1;
  const n = Math.round(ms / 6);
  const pts = Array.from({ length: n + 1 }, (_, i) => +at[Math.round((ms * i) / n)].toFixed(4));
  return { ms, css: `linear(${pts.join(',')})` };
}
export const SOFT = springCurve(SPRING_SOFT);
export const POP = springCurve(SPRING_POP);

/* at 是从 0 到 1 每毫秒走到哪；挪 px 像素时，每一刻离终点都取成整数个设备像素 */
function pixelSteps(at: readonly number[], px: number, dpr: number): string {
  const all = Math.abs(px) * dpr;
  if (all < 0.5) return 'linear';
  const ms = at.length - 1;
  const pts: string[] = [];
  let left = NaN;
  let was = '';
  at.forEach((p, i) => {
    const now = Math.round((1 - p) * all);
    if (now === left) return;
    const when = `${+((i / ms) * 100).toFixed(2)}%`;
    if (was) pts.push(`${was} ${when}`);
    was = String(+(1 - now / all).toFixed(5));
    pts.push(`${was} ${when}`);
    left = now;
  });
  return `linear(${pts.join(',')},1)`;
}
const softWalk = walk(SPRING_SOFT);
/** 自己逐帧算位置的地方用，和 SOFT.css 同一条：时间走到几成（0 到 1），位置走到几成 */
export function softAt(t: number): number {
  const at = Math.min(1, Math.max(0, t)) * (softWalk.length - 1);
  const i = Math.floor(at);
  return i + 1 < softWalk.length ? softWalk[i] + (softWalk[i + 1] - softWalk[i]) * (at - i) : 1;
}
/** 带字的位移用它代替 SOFT.css（时长不变）：px 是一共挪多远，走法一样，但每一刻离终点都是整数个设备像素，一格一格地走。
    位移带着小数时，浏览器把字抹开画在错开的位置上，路上一直是糊的 */
export const softSteps = (px: number, dpr = window.devicePixelRatio || 1): string =>
  pixelSteps(softWalk, px, dpr);
/** 同上，曲线不是弹簧、是 ms 毫秒走完的 cubic-bezier 时用 */
export const bezierSteps = (
  curve: Bezier,
  px: number,
  ms: number,
  dpr = window.devicePixelRatio || 1,
): string =>
  pixelSteps(
    Array.from({ length: ms + 1 }, (_, i) => bezierAt(curve, i / ms)),
    px,
    dpr,
  );

/** 浮层收起：130 毫秒，CSS 的 ease-out */
export const DUR_EXIT = 130;
const CSS_EASE_OUT: Bezier = [0, 0, 0.58, 1];

/* ---------- 曲线 ---------- */
/* 出现、进入、到位：很快到位再收尾。新行淡入、数字滚动 */
export const EASE_OUT: Bezier = [0.2, 0.8, 0.2, 1];
export const EASE_OUT_CSS = cssBezier(EASE_OUT);

/** 按 CSS 的 cubic-bezier(x1, y1, x2, y2) 求值（端点是 (0,0) 和 (1,1)）：t 是 0–1 的时间比例，返回 0–1 的进度。
    给不用 CSS 过渡、自己每帧算进度的地方用（比如数字滚动），曲线和 CSS 里同一条是一样的 */
export function bezierAt([x1, y1, x2, y2]: Bezier, t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  const ax = 3 * x1 - 3 * x2 + 1;
  const bx = 3 * x2 - 6 * x1;
  const cx = 3 * x1;
  const ay = 3 * y1 - 3 * y2 + 1;
  const by = 3 * y2 - 6 * y1;
  const cy = 3 * y1;
  const x = (u: number) => ((ax * u + bx) * u + cx) * u;
  const y = (u: number) => ((ay * u + by) * u + cy) * u;
  const dx = (u: number) => (3 * ax * u + 2 * bx) * u + cx;
  /* 先用牛顿法解 x(u) = t（几步就收敛）；导数太小或没收敛，退回二分 */
  let u = t;
  for (let i = 0; i < 8; i++) {
    const err = x(u) - t;
    if (Math.abs(err) < 1e-7) return y(u);
    const d = dx(u);
    if (Math.abs(d) < 1e-6) break;
    u -= err / d;
  }
  let lo = 0;
  let hi = 1;
  u = t;
  for (let i = 0; i < 60 && lo < hi; i++) {
    const err = x(u);
    if (Math.abs(err - t) < 1e-7) break;
    if (t > err) lo = u;
    else hi = u;
    u = (lo + hi) / 2;
  }
  return y(u);
}

/* ---------- 时长（毫秒） ---------- */
/* 悬停的底色、字色（曲线是 CSS 默认的 ease） */
export const DUR_HOVER = 200;
/* 消失（ease-in）：列表里被移除的条目 */
export const DUR_VANISH = 320;

/* 带字的、挪固定这么多像素的，样式里用 --ll-ease-soft-几 代替 --ll-ease-soft（见 softSteps）：提示条 12（挨着别的东西时 6），弹出框和菜单 8，资料卡、新消息 10，对话框 22，面板右列换内容 22、34 */
const STEPS = [6, 8, 10, 12, 22, 34];
/* 收起时的，用法一样，--ll-ease-exit-几：弹出框和菜单 8，对话框 10 */
const EXIT_STEPS = [8, 10];

/* 没有 document（node 里的测试、服务端渲染）时不写：常量和 bezierAt 在哪里都能用 */
if (typeof document !== 'undefined') {
  document.getElementById('easing-vars')?.remove();
  const vars = document.createElement('style');
  vars.id = 'easing-vars';
  document.head.append(vars);
  /* 缩放变了、拖到另一块屏幕上，设备像素的大小就变了，重写一遍 */
  const write = () => {
    const dpr = window.devicePixelRatio || 1;
    vars.textContent =
      `:root{--ll-ease-soft:${SOFT.css};--ll-dur-soft:${SOFT.ms}ms;` +
      STEPS.map((px) => `--ll-ease-soft-${px}:${softSteps(px, dpr)};`).join('') +
      EXIT_STEPS.map(
        (px) => `--ll-ease-exit-${px}:${bezierSteps(CSS_EASE_OUT, px, DUR_EXIT, dpr)};`,
      ).join('') +
      `--ll-ease-pop:${POP.css};--ll-dur-pop:${POP.ms}ms;` +
      `--ll-ease-out:${EASE_OUT_CSS};--ll-dur-hover:${DUR_HOVER}ms;--ll-dur-exit:${DUR_EXIT}ms}`;
    window
      .matchMedia?.(`(resolution: ${dpr}dppx)`)
      .addEventListener('change', write, { once: true });
  };
  write();
}
