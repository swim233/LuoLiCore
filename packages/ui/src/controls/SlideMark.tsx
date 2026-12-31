import { useLayoutEffect, useRef } from 'react';

/* 选中项的底：一排、一列互斥的项里只有一块，选中的换了就滑过去（样式 controls/mark.css）。
   放在容器里当第一个子元素，容器要 position: relative、isolation: isolate；每一项自己不画选中的底。
   选中的那一项认 sel（默认 aria-pressed、aria-selected、aria-current 为 true 的），由这里盯着属性、子节点和各项大小的变化，用的地方什么都不用报。
   第一次出现、从没有选中变成有、别的项变宽把它挤开了（不是换了一项）时直接到位，不滑。它不是文字的祖先，停着时留着 transform 不影响字。 */
const SEL = ':is([aria-pressed="true"], [aria-selected="true"], [aria-current="true"])';

const round = (v: number) => Math.round(v * 1000) / 1000;

export function SlideMark({ sel = SEL, className }: { sel?: string; className?: string }) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const mark = ref.current;
    const box = mark?.parentElement;
    if (!mark || !box) return;
    let last: HTMLElement | null = null;
    let was = '';
    /* 容器自己有多宽。offsetWidth 取整，拿它算缩放差千分之几，离容器的边越远底偏得越多：ResizeObserver 报来带小数的就换上 */
    let wide = box.offsetWidth;
    const watched = new Set<Element>([box]);
    /* 前面随便哪一项变宽、没了，选中的都会挪：从它往外到容器，每一层的兄弟都盯着大小 */
    const watch = (el: HTMLElement | null) => {
      const now = new Set<Element>([box]);
      for (let n: Element | null = el; n && n !== box; n = n.parentElement)
        for (const e of n.parentElement!.children) if (e !== mark) now.add(e);
      for (const e of watched) if (!now.has(e)) ro.unobserve(e);
      for (const e of now) if (!watched.has(e)) ro.observe(e);
      watched.clear();
      for (const e of now) watched.add(e);
    };
    const place = () => {
      const el = box.querySelector<HTMLElement>(sel);
      if (!el) {
        mark.setAttribute('data-none', '');
        last = null;
        return;
      }
      /* 换了一项才滑；正滑着时别的项变了，接着滑到新的地方 */
      const jump = !last?.isConnected || (last === el && !mark.getAnimations().length);
      /* 用 rect 量：选中的项不一定是容器的直接子元素；除掉 CSS zoom 和祖先的缩放 */
      const b = box.getBoundingClientRect(),
        r = el.getBoundingClientRect();
      const k = b.width / wide || 1;
      const x = round((r.left - b.left) / k - box.clientLeft + box.scrollLeft);
      const y = round((r.top - b.top) / k - box.clientTop + box.scrollTop);
      const w = round(r.width / k);
      const h = round(r.height / k);
      const to = [x, y, w, h].join();
      /* 刚盯上一项时浏览器会报一次大小：位置没变就不碰，不然正滑着的会被掐掉 */
      if (last && to === was) {
        last = el;
        return;
      }
      last = el;
      was = to;
      if (jump) mark.setAttribute('data-still', '');
      mark.removeAttribute('data-none');
      mark.style.transform = `translate(${x}px, ${y}px)`;
      mark.style.width = `${w}px`;
      mark.style.height = `${h}px`;
      if (jump) {
        void mark.offsetWidth;
        mark.removeAttribute('data-still');
      }
    };
    const ro = new ResizeObserver((entries) => {
      const own = entries.findLast((e) => e.target === box);
      if (own) wide = own.borderBoxSize[0].inlineSize;
      place();
    });
    const mo = new MutationObserver(() => {
      place();
      watch(last);
    });
    place();
    ro.observe(box);
    watch(last);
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
