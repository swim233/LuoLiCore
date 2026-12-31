import { motionOn } from '../motion';
import { toLocalPx, zoomOf } from '../zoom';
import { FOLLOW, followStep } from './follow';

/* 一条消息变高变矮时的补间：逐字多出一行、工具的一步做完、换了状态，外框的高度不是一下跳过去，下面的东西跟着平滑地挪。
   外框 .ll-msg-body 里面是 .ll-msg-in（所有内容）。内容一直在正常的排版里，补间时只把外框写死高度、裁住多出来的一截，
   停下来就去掉，所以补间前后、途中字的位置都一样。
   - 只补内容自己变了的（DOM 有增删、文字变了）。改了窗口大小引起的重新折行、折叠的展开收起（它自己有过渡）不在这里；
   - 在变化的那个微任务里就开始（布局之前），这一帧不会先露出变了以后的高度；
   - 直接到位的：刚挂上、关掉动画、整页在形变（installBubbleFrame 的 busy）、量到有缩放（形变里的复制品）。
   外框的高就是时间线里这一行的高，贴着底时长列表每一帧跟到底 */
let busy: () => boolean = () => false;

export interface InstallBubbleFrameOptions {
  /** 此刻有大动画在走，不要补 */
  busy?: () => boolean;
}

/** 告诉消息的补间什么时候不要补，返回还原的函数 */
export function installBubbleFrame(options: InstallBubbleFrameOptions = {}): () => void {
  busy = options.busy ?? (() => false);
  return () => {
    busy = () => false;
  };
}

/** 第一帧当作已经过了这么久（毫秒），内容一变外框就动 */
const FIRST_DT = 5;
/** 两次计算隔得比这近（毫秒）就留给下一帧：同一帧里内容变化和 rAF 各来一次 */
const MIN_DT = 2;

export function attachBubbleFrame(f: HTMLElement, c: HTMLElement): () => void {
  /* 变之前的高：ResizeObserver 在布局之后才报，内容变化的微任务比它早 */
  let last: number | null = null;
  let run: { h: number; t: number; raf: number; goal: number; still: number } | null = null;

  const ro = new ResizeObserver((es) => {
    const b = es[es.length - 1]!.borderBoxSize?.[0];
    last = b ? b.blockSize : f.offsetHeight;
  });
  ro.observe(f, { box: 'border-box' });

  /** 内容现在多高，元素自己的 css 像素；量到有缩放是 null */
  const natural = () => {
    const r = c.getBoundingClientRect();
    const z = zoomOf(c);
    if (c.offsetWidth > 0 && Math.abs(toLocalPx(r.width, z) - c.offsetWidth) > 1) return null;
    return toLocalPx(r.height, z);
  };

  const end = () => {
    if (!run) return;
    cancelAnimationFrame(run.raf);
    run = null;
    f.removeAttribute('data-tw');
    f.style.height = '';
  };
  const next = () => {
    if (run && !run.raf)
      run.raf = requestAnimationFrame(() => {
        if (!run) return;
        run.raf = 0;
        tick();
      });
  };
  const tick = () => {
    if (!run) return;
    const now = performance.now();
    const dt = now - run.t;
    if (dt < MIN_DT) return next();
    run.t = now;
    const goal = !motionOn() || busy() || !f.isConnected ? null : natural();
    if (goal === null) return end();
    run.still = Math.abs(goal - run.goal) < 0.2 ? run.still + 1 : 0;
    run.goal = goal;
    run.h = followStep(run.h, goal, dt);
    if (Math.abs(goal - run.h) < FOLLOW.eps && run.still >= 2) return end();
    f.style.height = run.h.toFixed(2) + 'px';
    next();
  };
  const start = () => {
    if (!last || !motionOn() || busy()) return;
    const goal = natural();
    if (goal === null || Math.abs(goal - last) < 0.5) return;
    run = { h: last, t: performance.now() - FIRST_DT, raf: 0, goal, still: 0 };
    f.setAttribute('data-tw', '');
    tick();
  };

  const mo = new MutationObserver(() => (run ? tick() : start()));
  mo.observe(c, { childList: true, characterData: true, subtree: true });
  return () => {
    mo.disconnect();
    ro.disconnect();
    end();
  };
}
