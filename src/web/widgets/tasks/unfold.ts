import { useLayoutEffect, useRef } from 'react';
import type { RefObject } from 'react';
import { clamp } from '@luoli/ui/util';
import { cancelWheel } from '@luoli/ui/wheel';

/* 点一行就地展开，露不全就往上滚到露全，露不下整段的从这一行的开头露起；滚了多少跟着展开了多少走，半路反过来点也接得上。
   收起、取消以后滚回展开以前的地方，途中自己滚过的就留在原处 */

const foldOf = (el: HTMLElement) => el.querySelector<HTMLElement>('.tk-fold')!;
/** 离开边上不到这么远的，干脆从开头露起，字不压在淡出的那一段里 */
const SLIT = 24;

function createUnfold(box: HTMLElement) {
  let raf = 0;
  /** 展开以前滚在哪，和我们自己滚到了哪 */
  let back: number | null = null;
  let put = 0;
  const stop = () => {
    cancelAnimationFrame(raf);
    raf = 0;
  };
  for (const type of ['wheel', 'pointerdown', 'keydown'] as const)
    box.addEventListener(type, stop, { passive: true, capture: true });

  /** el 的高从现在走到 end，同时滚到 to */
  const follow = (el: HTMLElement, end: number, to: number) => {
    cancelWheel(box);
    stop();
    put = to;
    const h0 = el.offsetHeight;
    const y0 = box.scrollTop;
    const step = () => {
      const k = Math.abs(end - h0) < 1 ? 1 : clamp((el.offsetHeight - h0) / (end - h0), 0, 1);
      if (to !== y0) box.scrollTop = y0 + (to - y0) * k;
      raf = k < 0.999 && el.isConnected ? requestAnimationFrame(step) : 0;
    };
    step();
  };

  return {
    stop,
    /** on 正要展开，off 正要收起（或整行正要没有）；高度的过渡刚开始，还在原来的高 */
    turn(on: HTMLElement | null, off: HTMLElement | null) {
      const y0 = box.scrollTop;
      const view = box.clientHeight;
      const moved = back !== null && Math.abs(y0 - put) > 2;
      const lose = off ? (off.hasAttribute('data-gone') ? off : foldOf(off)).offsetHeight : 0;
      if (!on) {
        if (!off) return;
        const rest = Math.max(0, box.scrollHeight - lose - view);
        follow(
          off.hasAttribute('data-gone') ? off : foldOf(off),
          0,
          Math.min(back === null || moved ? y0 : back, rest),
        );
        back = null;
        return;
      }
      if (back === null || moved) back = y0;
      /* 上面那一行收起来，这一行会跟着往上走 */
      const above =
        off?.parentElement === on.parentElement &&
        !!(off!.compareDocumentPosition(on) & Node.DOCUMENT_POSITION_FOLLOWING);
      const head = parseFloat(getComputedStyle(box).getPropertyValue('--ll-pane-ht')) || 0;
      const gap = head ? 12 : 0;
      const fold = foldOf(on);
      const full = (fold.firstElementChild as HTMLElement).offsetHeight;
      const rowTop = on.getBoundingClientRect().top - box.getBoundingClientRect().top + y0;
      const top = rowTop - head - gap - (above ? lose : 0);
      const end = top + head + 2 * gap + on.offsetHeight - fold.offsetHeight + full;
      const base = above ? Math.min(y0, top) : y0;
      let y = Math.min(top, Math.max(base, end - view));
      if (top - y < SLIT && y > base) y = top;
      const rest = box.scrollHeight - lose - fold.offsetHeight + full - view;
      follow(fold, full, clamp(y, 0, Math.max(0, rest)));
    },
  };
}

/** open 是展开着的任务（没有是 null），换了就滚。返回的 show 给别的能展开的一段用 */
export function useUnfold(box: RefObject<HTMLElement | null>, open: number | null) {
  const run = useRef<ReturnType<typeof createUnfold>>(null);
  const was = useRef(open);
  useLayoutEffect(() => {
    const on = (run.current = createUnfold(box.current!));
    return on.stop;
  }, []);
  useLayoutEffect(() => {
    const rowOf = (id: number | null) =>
      id === null ? null : box.current!.querySelector<HTMLElement>(`[data-task="${id}"]`);
    const old = was.current;
    was.current = open;
    if (old !== open) run.current!.turn(rowOf(open), rowOf(old));
  }, [open]);
  return (el: HTMLElement) => run.current!.turn(el, null);
}
