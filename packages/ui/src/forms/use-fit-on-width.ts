import { useLayoutEffect } from 'react';
import type { RefObject } from 'react';

/* 多行框的宽度变了，折行跟着变，高度要重新量：元素的宽度真的变了才调 fit（fit 自己改高度不会触发，免得循环）。
   Textarea、Composer 共用；调用的地方放在「内容变了就量」的那个 useLayoutEffect 后面 */
export function useFitOnWidth(el: RefObject<HTMLElement | null>, fit: () => void) {
  useLayoutEffect(() => {
    const t = el.current;
    if (!t || typeof ResizeObserver === 'undefined') return;
    let w = t.clientWidth;
    const ro = new ResizeObserver(() => {
      if (t.clientWidth !== w) {
        w = t.clientWidth;
        fit();
      }
    });
    ro.observe(t);
    return () => ro.disconnect();
  }, [el, fit]);
}
