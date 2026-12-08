import { useEffect } from 'react';
import type { RefObject } from 'react';

/* 待发的图片是横着的一行：鼠标滚轮竖着滚时也横着走（能滚的时候才接管，滚到头了让页面接着滚）。
   这一行带 data-native-wheel：全局的滚轮缓动（@luoli/ui/scroll 的 installWheel）不处理它里面的滚轮，留给这里。on 为真（这一行在页面上）时挂上 */
export function useAttsWheel(ref: RefObject<HTMLElement | null>, on: boolean) {
  useEffect(() => {
    const el = ref.current;
    if (!el || !on) return;
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      const max = el.scrollWidth - el.clientWidth;
      if (
        max <= 0 ||
        (e.deltaY < 0 && el.scrollLeft <= 0) ||
        (e.deltaY > 0 && el.scrollLeft >= max)
      )
        return;
      e.preventDefault();
      el.scrollLeft += e.deltaY;
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [ref, on]);
}
