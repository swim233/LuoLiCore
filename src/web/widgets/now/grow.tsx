import { createContext, useContext, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { bezierAt, EASE_OUT, EASE_OUT_CSS } from '@luoli/ui/easing';
import { motionOn } from '@luoli/ui/motion';

/* 终端里展开内容的高度过渡。
   - Grow：它里面的东西变高变矮、开合时，外框的高度从现在的位置走到新的高度（中途又变了就从当前位置接着走）；
   - Clip：限高的一块。到了限高以后来新行，里面的字平滑地往上走（只动 transform）；「显示全部」、收起时框高过渡。
   高度是逐帧真改的（要重排）：下面的行、终端的滚动范围都要跟着走，虚拟列表按量到的行高定位，只能用真实的高度。
   每走一帧调一次 onStep（0–1 的时间进度），终端当场把新行高交给虚拟器 */

/** 开合、显示全部：和库的折叠同一个时长（controls/fold.css） */
const FOLD_MS = 200;
/** 内容自己长高：和终端的上推同一个时长、曲线，合起来是一个动作 */
export const PUSH_MS = 300;

/** 「此刻」里逐字出来的字，末尾同时最多这么几个没落定（再多就看不清） */
export const UNSETTLED = 4;

export type OnStep = (p: number) => void;

/** 里面的内容改好了（还没上屏）：叫外面的各层重新量 */
const Remeasure = createContext<() => void>(() => {});
export const useRemeasure = () => useContext(Remeasure);

const heightOf = (el: Element) => parseFloat(getComputedStyle(el).height) || 0;

/** 一段高度过渡：run 重新定起点和终点，已经在走的话下一帧接着走（不停一帧） */
function useTween(apply: (h: number, p: number) => void, done: () => void) {
  const s = useRef({ raf: 0, from: 0, to: 0, h: 0, start: 0, ms: 0 });
  const fns = useRef({ apply, done });
  fns.current = { apply, done };
  const api = useRef<{
    running(): boolean;
    at(): number;
    run(from: number, to: number, ms: number): void;
    stop(): void;
  } | null>(null);
  if (!api.current) {
    const tick = () => {
      const t = s.current;
      const p = Math.min(1, (performance.now() - t.start) / t.ms);
      t.h = t.from + (t.to - t.from) * bezierAt(EASE_OUT, p);
      t.raf = p < 1 ? requestAnimationFrame(tick) : 0;
      fns.current.apply(t.h, p);
      if (p >= 1) fns.current.done();
    };
    api.current = {
      running: () => !!s.current.raf,
      at: () => s.current.h,
      run(from, to, ms) {
        const t = s.current;
        Object.assign(t, { from, to, ms, h: from, start: performance.now() });
        if (!t.raf) t.raf = requestAnimationFrame(tick);
      },
      stop() {
        cancelAnimationFrame(s.current.raf);
        s.current.raf = 0;
      },
    };
  }
  /* 要在 layout 这一步停：卸载时 ref 先清空，普通 effect 的清理晚一步，中间来一帧就读到 null */
  useLayoutEffect(() => () => api.current!.stop(), []);
  return api.current;
}

/** open 为假时收到 0，收完才把内容拿掉。stamp：用户的开合状态，它变了引起的高度变化用折叠的时长。
 *  挂上时就有的内容、宽度变了（折行变化）、关了动画：直接到位 */
export function Grow({
  open = true,
  stamp = '',
  onStep,
  children,
}: {
  open?: boolean;
  stamp?: string;
  onStep: OnStep;
  children: ReactNode;
}) {
  const [keep, setKeep] = useState(open);
  if (open && !keep) setKeep(true);
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const last = useRef<{ to: number; width: number; stamp: string } | null>(null);
  const settle = () => {
    const o = outer.current!;
    tween.stop();
    if (openRef.current || !inner.current?.firstChild) o.style.height = o.style.overflow = '';
    else {
      /* 收完了：内容拿掉之前高度留在 0，不然会露出一帧 */
      o.style.height = '0px';
      o.style.overflow = 'clip';
      setKeep(false);
    }
  };
  useLayoutEffect(() => {
    if (!keep) outer.current!.style.height = outer.current!.style.overflow = '';
  }, [keep]);
  const tween = useTween(
    (h, p) => {
      outer.current!.style.height = h + 'px';
      onStep(p);
    },
    () => settle(),
  );
  const openRef = useRef(open);
  openRef.current = open;
  const stampRef = useRef(stamp);
  stampRef.current = stamp;
  const parent = useRemeasure();
  /* 挂上时就带着内容：头两帧里「显示全部」一类才量出来，这时的变高也直接到位 */
  const fresh = useRef(false);
  const measure = () => {
    const o = outer.current;
    const i = inner.current;
    if (!o || !i) return;
    const width = o.clientWidth; /* 藏着的时候是 0 */
    const to = openRef.current ? heightOf(i) : 0;
    const prev = last.current;
    if (prev && Math.abs(to - prev.to) < 0.5 && width === prev.width) return;
    last.current = { to, width, stamp: stampRef.current };
    /* 里面的限高块自己在过渡（显示全部）：跟着它走，不再叠一层 */
    if (!prev && to > 0) {
      fresh.current = true;
      requestAnimationFrame(() => requestAnimationFrame(() => (fresh.current = false)));
    }
    if (
      !prev ||
      fresh.current ||
      width !== prev.width ||
      !motionOn() ||
      i.querySelector('[data-tweening]')
    ) {
      settle();
      return;
    }
    const from = tween.running() ? tween.at() : prev.to;
    o.style.height = from + 'px';
    o.style.overflow = 'clip';
    tween.run(from, to, prev.stamp === stampRef.current ? PUSH_MS : FOLD_MS);
  };
  const measureRef = useRef(measure);
  measureRef.current = measure;
  useLayoutEffect(() => {
    measure();
  });
  useLayoutEffect(() => {
    const ro = new ResizeObserver(() => measureRef.current());
    ro.observe(inner.current!);
    return () => ro.disconnect();
  }, []);
  const again = useRef(() => {
    measureRef.current();
    parent();
  }).current;
  return (
    <Remeasure.Provider value={again}>
      <div ref={outer} className="tl-grow">
        <div ref={inner}>{keep ? children : null}</div>
      </div>
    </Remeasure.Provider>
  );
}

/** 限高的一块。anchor：end 留最后几行（上边淡出），start 留开头几行（下边淡出） */
export function Clip({
  lines,
  anchor,
  all,
  mono,
  onClipped,
  onStep,
  children,
}: {
  lines: number;
  anchor: 'start' | 'end';
  all: boolean;
  mono?: boolean;
  onClipped: (clipped: boolean) => void;
  onStep: OnStep;
  children: ReactNode;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const [cut, setCut] = useState(false);
  /* 上一次因为来新行往上走是什么时候 */
  const moved = useRef(0);
  /* 上一次量到的：框高、滚掉了多高、是不是不限高 */
  const last = useRef<{ box: number; over: number; all: boolean } | null>(null);
  const tween = useTween(
    (h, p) => {
      boxRef.current!.style.height = h + 'px';
      onStep(p);
    },
    () => {
      const box = boxRef.current!;
      box.style.height = box.style.maxHeight = '';
      delete box.dataset.tweening;
    },
  );
  const parent = useRemeasure();
  const measure = () => {
    const box = boxRef.current;
    const inner = innerRef.current;
    /* 头一次提交时里面的字先于外框挂好；藏着的时候量不出来 */
    if (!box?.clientHeight || !inner) return;
    const full = heightOf(inner);
    const cap = lines * parseFloat(getComputedStyle(box).lineHeight);
    const next = full > cap + 1;
    setCut(next);
    onClipped(next);
    const height = all ? full : Math.min(full, cap);
    const over = anchor === 'end' && !all ? Math.max(0, full - cap) : 0;
    const prev = last.current;
    last.current = { box: height, over, all };
    if (!prev || !motionOn()) return;
    if (prev.all !== all) {
      const from = tween.running() ? tween.at() : prev.box;
      if (Math.abs(from - height) < 0.5) return;
      box.dataset.tweening = '';
      box.style.maxHeight = 'none';
      box.style.height = from + 'px';
      tween.run(from, height, FOLD_MS);
    } else if (!all && !prev.all && over > prev.over + 0.5) {
      /* 排版上字已经一下子上去了 d：从下面 d 处走回来。叠加的动画，一行没走完又来一行从当前位置接着走 */
      /* 来得快时一行行匀速往上：时长取两行之间隔了多久，线性，前后接得上；慢时和上推同一条曲线 */
      const now = performance.now();
      const gap = now - moved.current;
      moved.current = now;
      const busy = gap < PUSH_MS;
      inner.animate(
        [{ transform: `translateY(${over - prev.over}px)` }, { transform: 'translateY(0px)' }],
        {
          duration: busy ? Math.max(80, gap) : PUSH_MS,
          easing: busy ? 'linear' : EASE_OUT_CSS,
          composite: 'add',
        },
      );
    }
  };
  const measureRef = useRef(measure);
  measureRef.current = measure;
  useLayoutEffect(() => {
    measure();
  });
  useLayoutEffect(() => {
    const ro = new ResizeObserver(() => measureRef.current());
    ro.observe(boxRef.current!);
    ro.observe(innerRef.current!);
    return () => ro.disconnect();
  }, []);
  const again = useRef(() => {
    measureRef.current();
    parent();
  }).current;
  return (
    <Remeasure.Provider value={again}>
      <div
        ref={boxRef}
        className="tl-clip"
        data-anchor={anchor}
        data-cut={cut && !all ? '' : undefined}
        data-all={all ? '' : undefined}
        data-mono={mono ? '' : undefined}
        style={{ '--tl-lines': lines } as CSSProperties}
      >
        <div ref={innerRef}>{children}</div>
      </div>
    </Remeasure.Provider>
  );
}
