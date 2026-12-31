import { useLayoutEffect, useRef } from 'react';
import { zoomOf } from '../zoom';

/* 选中项的底：一排、一列互斥的项里只有一块，选中的换了就滑过去（样式 controls/mark.css）。
   放在容器里当第一个子元素，容器要 position: relative、isolation: isolate；每一项自己不画选中的底。
   选中的那一项认 sel（默认 aria-pressed、aria-selected、aria-current 为 true 的），由这里盯着属性、子节点和大小的变化，用的地方什么都不用报。
   第一次出现、从没有选中变成有、大小变了（不是换了一项）时直接到位，不滑。它不是文字的祖先，停着时留着 transform 不影响字。 */
const SEL = ':is([aria-pressed="true"], [aria-selected="true"], [aria-current="true"])';

export function SlideMark({ sel = SEL, className }: { sel?: string; className?: string }) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const mark = ref.current;
    const box = mark?.parentElement;
    if (!mark || !box) return;
    let last: HTMLElement | null = null;
    const place = () => {
      const el = box.querySelector<HTMLElement>(sel);
      if (el !== last) {
        if (last) ro.unobserve(last);
        if (el) ro.observe(el);
      }
      if (!el) {
        mark.setAttribute('data-none', '');
        last = null;
        return;
      }
      const jump = !last || last === el || !last.isConnected;
      last = el;
      /* 用 rect 量：选中的项不一定是容器的直接子元素；除掉 CSS zoom 和祖先的缩放 */
      const b = box.getBoundingClientRect(),
        r = el.getBoundingClientRect();
      const k = box.offsetWidth ? b.width / box.offsetWidth : zoomOf(box);
      if (jump) mark.setAttribute('data-still', '');
      mark.removeAttribute('data-none');
      mark.style.transform = `translate(${(r.left - b.left) / k - box.clientLeft + box.scrollLeft}px, ${(r.top - b.top) / k - box.clientTop + box.scrollTop}px)`;
      mark.style.width = `${el.offsetWidth}px`;
      mark.style.height = `${el.offsetHeight}px`;
      if (jump) {
        void mark.offsetWidth;
        mark.removeAttribute('data-still');
      }
    };
    const ro = new ResizeObserver(place);
    const mo = new MutationObserver(place);
    place();
    ro.observe(box);
    mo.observe(box, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['aria-pressed', 'aria-selected', 'aria-current'],
    });
    return () => {
      ro.disconnect();
      mo.disconnect();
    };
  }, [sel]);
  return (
    <i
      ref={ref}
      className={'ll-slide-mark' + (className ? ' ' + className : '')}
      aria-hidden="true"
    />
  );
}
