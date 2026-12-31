import { useLayoutEffect, useRef } from 'react';
import { Count, Tab } from '@luoli/ui/controls';
import { SOFT, softSteps } from '@luoli/ui/easing';
import { motionOn } from '@luoli/ui/motion';
import type { RelatedTab } from './related-state';

const widthOf = (el: HTMLElement) => parseFloat(getComputedStyle(el).width);

/** 后面带数的页签。数的位数变了，它的宽度滑过去，后面的页签跟着挪。
    选中的底每一帧照页签此刻的位置摆（库的 SlideMark），这里不用管 */
export function CountTab({
  value,
  label,
  count,
}: {
  value: RelatedTab;
  label: string;
  count: number;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const width = useRef(0);
  const run = useRef<Animation | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    /* 还在滑时又变了：从眼下的宽接着走 */
    const from = run.current?.playState === 'running' ? widthOf(el) : width.current;
    run.current?.cancel();
    const to = (width.current = widthOf(el));
    if (!from || Math.abs(to - from) < 0.5 || !motionOn()) return;
    run.current = el.animate([{ width: `${from}px` }, { width: `${to}px` }], {
      duration: SOFT.ms,
      easing: softSteps(to - from),
    });
  }, [count]);
  return (
    <Tab value={value} ref={ref}>
      {label}
      <Count>{count}</Count>
    </Tab>
  );
}
