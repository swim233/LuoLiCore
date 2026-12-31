import { createContext, useContext, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { SOFT, softAt, softSteps } from '@luoli/ui/easing';
import { motionOn } from '@luoli/ui/motion';

/* 终端里展开内容的高度过渡。
   - Grow：它里面的东西变高变矮、开合时，外框的高度从现在的位置走到新的高度（中途又变了就从当前位置接着走，点回去就原路退回）；
     开合时的深浅在 now-step.css（data-shut）；
   - Clip：限高的一块。来新行、「显示全部」、收起时框高过渡；到了限高以后来新行，里面的字平滑地往上走（只动 transform）。
   高度是逐帧真改的（要重排）：下面的行、终端的滚动范围都要跟着走，虚拟列表按量到的行高定位，只能用真实的高度。
   每走一帧调一次 onStep（0–1 的时间进度），终端当场把新行高交给虚拟器 */

/** 开合：和库的折叠、终端的上推同一条曲线、同一个时长，合起来是一个动作 */
const GROW_MS = SOFT.ms;
/** 限高的那块自己变高变矮（来了新的一行、「显示全部」、收起）。要短：一行接一行来的时候，露出来的不能落在后面 */
const CLIP_MS = 180;
/** 头一帧最多算走了这么久：点下去那一帧要重排，常有二三十毫秒，照实算一上来就跳一截 */
const FIRST_MS = 8;

/** 「此刻」里逐字出来的字，末尾同时最多这么几个没落定（再多就看不清） */
export const UNSETTLED = 4;

export type OnStep = (p: number) => void;

/** 里面的内容改好了（还没上屏）：叫外面的各层重新量 */
const Remeasure = createContext<() => void>(() => {});
export const useRemeasure = () => useContext(Remeasure);

const heightOf = (el: Element) => parseFloat(getComputedStyle(el).height) || 0;

/** 一段高度过渡：run 重新定起点和终点，已经在走的话下一帧接着走（不停一帧）。
    半路点回去和 CSS 的过渡一样：走了几成，就用几成的时间退回去 */
function useTween(apply: (h: number, p: number) => void, done: () => void) {
  /* first：还没走头一帧。back：再往哪走算点回去。part：这一段用了几成的时间 */
  const init = { raf: 0, from: 0, to: 0, h: 0, start: 0, ms: 0, first: false, back: 0, part: 1 };
  const s = useRef(init);
  const fns = useRef({ apply, done });
  fns.current = { apply, done };
  const api = useRef<{
    running(): boolean;
    at(): number;
    run(from: number, to: number, ms: number): void;
    stop(): void;
  } | null>(null);
  if (!api.current) {
    const timeOf = () => Math.min(1, (performance.now() - s.current.start) / s.current.ms);
    const tick = () => {
      const t = s.current;
      if (t.first) t.start = Math.max(t.start, performance.now() - FIRST_MS);
      t.first = false;
      const p = timeOf();
      t.h = t.from + (t.to - t.from) * softAt(p);
      t.raf = p < 1 ? requestAnimationFrame(tick) : 0;
      fns.current.apply(t.h, p);
      if (p >= 1) fns.current.done();
    };
    api.current = {
      running: () => !!s.current.raf,
      at: () => s.current.h,
      run(from, to, ms) {
        const t = s.current;
        const undo = !!t.raf && Math.abs(to - t.back) < 0.5;
        const part = undo ? softAt(timeOf()) * t.part + 1 - t.part : 1;
        Object.assign(t, { from, to, h: from, part, back: undo ? t.to : from });
        t.ms = Math.max(1, ms * part);
        t.start = performance.now();
        t.first = !t.raf;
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

/** open 为假时收到 0，收完才把内容拿掉。挂上时就有的内容（enter 除外）、宽度变了（折行变化）、关了动画：直接到位 */
export function Grow({
  open = true,
  enter = false,
  onStep,
  children,
}: {
  open?: boolean;
  /** 挂上时就带着的内容也从 0 展开 */
  enter?: boolean;
  onStep: OnStep;
  children: ReactNode;
}) {
  const [keep, setKeep] = useState(open);
  if (open && !keep) setKeep(true);
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const last = useRef<{ to: number; width: number } | null>(null);
  const entering = useRef(enter);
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
  const parent = useRemeasure();
  /* 挂上时就带着内容：头两帧里「显示全部」一类才量出来，这时的变高也直接到位 */
  const fresh = useRef(false);
  const measure = () => {
    const o = outer.current;
    const i = inner.current;
    if (!o || !i) return;
    const width = o.clientWidth; /* 藏着的时候是 0 */
    const to = openRef.current ? heightOf(i) : 0;
    const prev = last.current ?? (entering.current ? { to: 0, width } : null);
    if (prev && Math.abs(to - prev.to) < 0.5 && width === prev.width) return;
    last.current = { to, width };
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
    tween.run(from, to, GROW_MS);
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
      <div
        ref={outer}
        className={entering.current ? 'now-grow now-new' : 'now-grow'}
        data-shut={open && children ? undefined : ''}
      >
        <div ref={inner}>{keep ? children : null}</div>
      </div>
    </Remeasure.Provider>
  );
}

/** 限高的一块，底凹下去。anchor：end 留最后几行（上边淡出），start 留开头几行（下边淡出） */
export function Clip({
  lines,
  anchor,
  all,
  kind,
  onClipped,
  onStep,
  children,
}: {
  lines: number;
  anchor: 'start' | 'end';
  all: boolean;
  /** think 是想的内容（界面字），data 是参数、结果（等宽），bad 是出错的说明 */
  kind: 'think' | 'data' | 'bad';
  onClipped: (clipped: boolean) => void;
  onStep: OnStep;
  children: ReactNode;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const [cut, setCut] = useState(false);
  /* 上一次因为来新行往上走是什么时候 */
  const moved = useRef(0);
  /* 上一次量到的：框高、滚掉了多高、是不是不限高、多宽 */
  const last = useRef<{ box: number; over: number; all: boolean; width: number } | null>(null);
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
    const width = box.clientWidth;
    last.current = { box: height, over, all, width };
    if (!prev || !motionOn() || prev.width !== width) return;
    const from = tween.running() ? tween.at() : prev.box;
    /* 还没到限高时来了新行：也是框自己长高，不让外面那层（Grow）来裁，底下的边才一直看得见 */
    if ((prev.all !== all || height > prev.box + 0.5) && Math.abs(from - height) >= 0.5) {
      box.dataset.tweening = prev.all === all ? 'line' : 'all';
      box.style.maxHeight = 'none';
      box.style.height = from + 'px';
      tween.run(from, height, CLIP_MS);
    }
    if (!all && !prev.all && over > prev.over + 0.5) {
      /* 排版上字已经一下子上去了这么多：从下面走回来。叠加的动画，一行没走完又来一行从当前位置接着走 */
      const up = over - prev.over + height - from;
      /* 来得快时一行行匀速往上：时长取两行之间隔了多久，线性，前后接得上；慢时和上推同一条曲线 */
      const now = performance.now();
      const gap = now - moved.current;
      moved.current = now;
      const busy = gap < GROW_MS;
      /* 一格是一个设备像素，字才不糊 */
      const px = Math.max(1, Math.round(up * (window.devicePixelRatio || 1)));
      inner.animate([{ transform: `translateY(${up}px)` }, { transform: 'translateY(0px)' }], {
        duration: busy ? Math.max(80, gap) : GROW_MS,
        easing: busy ? `steps(${px})` : softSteps(up),
        composite: 'add',
      });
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
      <div className="now-io" data-kind={kind}>
        <div
          ref={boxRef}
          className="now-clip"
          data-anchor={anchor}
          data-cut={cut && !all ? '' : undefined}
          data-all={all ? '' : undefined}
          style={{ '--now-lines': lines } as CSSProperties}
        >
          <div ref={innerRef}>{children}</div>
        </div>
      </div>
    </Remeasure.Provider>
  );
}
