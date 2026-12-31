import { useEffect, useLayoutEffect } from 'react';
import type { RefObject } from 'react';

/** 横着滚的一排：两头还有没有被滚走的（data-start、data-end，滚走了的那一头淡出，到了头的不淡）；竖着的滚轮在它上面变成横着滚 */
export function useSideScroll(ref: RefObject<HTMLElement | null>, items: number) {
  useLayoutEffect(() => {
    const el = ref.current!;
    const mark = () => {
      const { scrollLeft: x, clientWidth, scrollWidth } = el;
      el.toggleAttribute('data-start', x > 1);
      el.toggleAttribute('data-end', x + clientWidth < scrollWidth - 1);
    };
    mark();
    el.addEventListener('scroll', mark, { passive: true });
    const ro = new ResizeObserver(mark);
    ro.observe(el);
    return () => {
      el.removeEventListener('scroll', mark);
      ro.disconnect();
    };
  }, [items]);
  useEffect(() => {
    const el = ref.current!;
    const wheel = (e: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return;
      e.preventDefault();
      e.stopPropagation();
      el.scrollLeft += e.deltaY;
    };
    el.addEventListener('wheel', wheel, { passive: false }); // React 挂的滚轮监听挡不住默认的滚动
    return () => el.removeEventListener('wheel', wheel);
  }, []);
}
