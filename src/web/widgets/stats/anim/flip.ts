import { useEffect, useLayoutEffect, useRef } from 'react';
import type { RefObject } from 'react';
import { EASE_OUT_CSS } from '@luoli/ui/easing';
import { motionOn } from '@luoli/ui/motion';

/* 位置换了就从旧位置滑过去（FLIP），排行换次序、卡片顶上一排读数换宽度都用它。
   量 ref 里每个带 data-flip（标 id）的元素相对定点的位置，每次渲染以后记一次。定点是外面最近的带 data-flip-base 的元素，位置和大小都不随数据变
   （卡片的内容区、全屏右栏的滚动区）：相对父元素量不行，卡片里的排行贴着下边，行数一变父元素自己就挪了。量的是 offsetLeft / offsetTop，不受位移动画、滚动、形变缩放影响。
   key 变了（新数据）的那次渲染里位置也变了的，用 transform 从旧位置滑到新位置，不影响版面。上一次还没滑完时从眼下看到的位置接着走。
   定点的宽或高变了（改窗口大小）直接到位，只记下新位置。只有动画开着、入场开始以后（on）才滑 */

/** 元素在页面版面上的位置：沿 offsetParent 一层层加 */
function pagePos(el: HTMLElement) {
  let x = 0,
    y = 0;
  for (let e: Element | null = el; e instanceof HTMLElement; e = e.offsetParent) {
    x += e.offsetLeft;
    y += e.offsetTop;
  }
  return { x, y };
}

export function useFlip(ref: RefObject<HTMLElement | null>, key: string, on: boolean) {
  const prev = useRef(new Map<string, { x: number; y: number }>());
  const running = useRef(new Map<HTMLElement, Animation>());
  const lastKey = useRef(key);
  const watch = useRef<{ base: HTMLElement; ro: ResizeObserver } | null>(null);

  const measure = (slide: boolean) => {
    const next = new Map<string, { x: number; y: number }>();
    const base = ref.current?.closest<HTMLElement>('[data-flip-base]');
    if (!base) return;
    const origin = pagePos(base);
    /* 已经不在页面上的行 */
    running.current.forEach((_, el) => el.isConnected || running.current.delete(el));
    for (const el of ref.current!.querySelectorAll<HTMLElement>('[data-flip]')) {
      if (el.offsetParent === null) continue;
      const p = pagePos(el);
      const at = { x: p.x - origin.x, y: p.y - origin.y };
      const id = el.dataset.flip!;
      next.set(id, at);
      const was = prev.current.get(id);
      if (!slide || !was) continue;
      if (Math.abs(was.x - at.x) <= 0.5 && Math.abs(was.y - at.y) <= 0.5) continue;
      /* 上一段还没走完：眼下离旧位置还差多少，一起算进起点 */
      const old = running.current.get(el);
      let dx = was.x - at.x,
        dy = was.y - at.y;
      if (old?.playState === 'running') {
        const now = new DOMMatrix(getComputedStyle(el).transform);
        dx += now.m41;
        dy += now.m42;
      }
      old?.cancel();
      running.current.delete(el);
      if (!on || !motionOn()) continue;
      const anim = el.animate(
        [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }],
        { duration: 380, easing: EASE_OUT_CSS },
      );
      running.current.set(el, anim);
      anim.onfinish = () => running.current.delete(el);
    }
    prev.current = next;
  };

  useLayoutEffect(() => {
    const changed = lastKey.current !== key;
    lastKey.current = key;
    /* 等这一次提交的 layout effect 都跑完再量（画面还没画）：卡片排行哪些行藏掉是外层的 effect 定的（card-parts.tsx 的 fitHide），比这里晚 */
    queueMicrotask(() => measure(changed));
    /* 盯着定点的大小 */
    const base = ref.current?.closest<HTMLElement>('[data-flip-base]');
    if (!base || watch.current?.base === base) return;
    watch.current?.ro.disconnect();
    let width = base.offsetWidth,
      height = base.offsetHeight;
    const ro = new ResizeObserver(() => {
      if (base.offsetWidth === width && base.offsetHeight === height) return;
      width = base.offsetWidth;
      height = base.offsetHeight;
      running.current.forEach((a) => a.cancel());
      running.current.clear();
      /* 排行哪些行藏掉由另一个 ResizeObserver 定（fitHide），下一帧再量 */
      requestAnimationFrame(() => measure(false));
    });
    ro.observe(base);
    watch.current = { base, ro };
  });
  useEffect(
    () => () => {
      watch.current?.ro.disconnect();
      watch.current = null;
    },
    [],
  );
}
