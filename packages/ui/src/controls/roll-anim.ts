import { bezierAt, EASE_OUT } from '../easing';

/* 数字滚动的动画：从 from 走到 to，ROLL_MS 毫秒，曲线是 EASE_OUT（和能量槽宽度的过渡同一条）。
   每帧用 requestAnimationFrame 算进度（bezierAt），写进 node；滚动期间 node 上有 data-rolling，结束后 ROLL_HOLD_MS 毫秒再去掉。
   不依赖 React 和 Motion：Roll 组件只是调它。返回「停掉」的函数（卸载、值又变了时调）：取消下一帧和还没到的收尾计时。
   格式（fmt）是传进来的一个函数，每一帧、收尾时都调它：调用方想让格式随时能换，就传一个「调当前 fmt」的固定函数（createRoll 就是这么做的），
   这样滚到一半换了格式，下一帧起用的就是新的。 */
export const ROLL_MS = 900;
export const ROLL_HOLD_MS = 500;

/** 动画里要碰的节点：只用到这三样（测试里用假的，浏览器里是 HTMLElement） */
export interface RollNode {
  textContent: string | null;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
}

/** 走到 elapsed 毫秒时的值 */
export const rollValue = (from: number, to: number, elapsed: number) =>
  from + (to - from) * bezierAt(EASE_OUT, elapsed / ROLL_MS);

export function runRoll(
  node: RollNode,
  from: number,
  to: number,
  fmt: (n: number) => string,
  onValue: (n: number) => void,
): () => void {
  node.setAttribute('data-rolling', '');
  let raf = 0;
  let hold: ReturnType<typeof setTimeout> | undefined;
  let t0 = -1;
  const step = (now: number) => {
    if (t0 < 0) t0 = now;
    const elapsed = now - t0;
    if (elapsed >= ROLL_MS) {
      onValue(to);
      node.textContent = fmt(to);
      hold = setTimeout(() => node.removeAttribute('data-rolling'), ROLL_HOLD_MS);
      return;
    }
    const cur = rollValue(from, to, elapsed);
    onValue(cur);
    node.textContent = fmt(cur);
    raf = requestAnimationFrame(step);
  };
  raf = requestAnimationFrame(step);
  return () => {
    cancelAnimationFrame(raf);
    clearTimeout(hold);
  };
}

/* 值变了该怎么走（Roll 组件的 effect 里就调这一个）：
   - 值和现在显示的数一样（比如 0→100→0 赶在同一帧之前：前一次滚动已经停掉、一帧都没走）：不用滚，只把 data-rolling 去掉（前一次开头加上的），字也写回这个数；
   - 动画关着：直接到新值，去掉 data-rolling；
   - 其他：滚（见 runRoll）。
   onValue 记着当前数（中途换值从这个数接着滚）。返回「停掉」的函数，没有滚动时没有。 */
export function rollTo(
  node: RollNode,
  from: number,
  to: number,
  fmt: (n: number) => string,
  animated: boolean,
  onValue: (n: number) => void,
): (() => void) | undefined {
  if (to === from || !animated) {
    onValue(to);
    node.textContent = fmt(to);
    node.removeAttribute('data-rolling');
    return undefined;
  }
  return runRoll(node, from, to, fmt, onValue);
}

/* 一个数字滚动的现场（Roll 组件只是每次渲染把 value、fmt 交给它）：记着现在显示着的数和当前的格式。
   - setFormat：记下当前的格式，每次渲染都可以调（面板里 fmt 每次渲染都是新函数也行），不起滚动；
   - reformat：把现在显示着的数按当前的格式写一遍，写出来的字和显示着的一样就不写，所以每次渲染都调也不闪、不碰 data-rolling；
     格式换了：不在滚时马上改成新格式的同一个数，滚到一半时从这一刻起显示新格式、接着滚；
   - to：值变了（滚过去，规矩见 rollTo），返回停掉的函数；
   - show：直接显示一个数，不滚（首次挂上）。
   判断「格式变没变」不看函数是不是同一个，而是看按它写出来的字和显示着的字一样不一样。 */
export interface RollDriver {
  setFormat(fmt: (n: number) => string): void;
  reformat(): void;
  to(value: number, animated: boolean): (() => void) | undefined;
  show(value: number): void;
}
export function createRoll(node: RollNode): RollDriver {
  let cur = 0;
  let fmt: (n: number) => string = String;
  /* 固定的一个函数交给动画：每一帧调到的总是当前的 fmt */
  const format = (n: number) => fmt(n);
  return {
    setFormat(next) {
      fmt = next;
    },
    reformat() {
      const text = fmt(cur);
      if (node.textContent !== text) node.textContent = text;
    },
    to(value, animated) {
      return rollTo(node, cur, value, format, animated, (n) => {
        cur = n;
      });
    },
    show(value) {
      cur = value;
      node.textContent = fmt(value);
    },
  };
}
