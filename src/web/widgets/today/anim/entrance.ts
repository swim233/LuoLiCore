import { useEffect, useRef, useState } from 'react';
import { motionOn } from '@luoli/ui/motion';
import type { WidgetHandle } from '../../types';
import { Clock } from './engine';

/* 什么时候开始入场。一个窗口（卡片、全屏）一份钟，数据到了（ready）才开始：
   - 卡片：挂上 80 毫秒以后（页面刚起来时让别的东西先画）；
   - 全屏：挂上 80 毫秒以后，没有形变就马上开始；有形变就等形变走完（handle.afterMorph），落地以后开始。
     形变期间窗口里是留空的：数不写（占的地方不变）、图里不画线、面、竖条、点和右上角的小标签，标题、刻度、横线照常。
   - 动画关着：数据到了就直接到位（Clock.begin 里 instant）。
   数据没了（ready 变 false）回到入场之前（留空），数据又来了重新开始。
   卡片一直挂在桌面上：全屏打开又还原不重播；页面刚起来、从来没连上过之后连上时播。 */
export function useEntrance(handle: WidgetHandle, surface: 'card' | 'full', ready: boolean): Clock {
  const [clock] = useState(() => new Clock(surface));
  useEffect(() => () => clock.dispose(), [clock]);
  const first = useRef(true);
  useEffect(() => {
    if (!ready) {
      clock.reset();
      return;
    }
    if (!motionOn()) {
      clock.begin(true);
      return;
    }
    let off: (() => void) | undefined;
    const timer = setTimeout(
      () => {
        if (surface === 'card') clock.begin(false);
        else off = handle.afterMorph(() => clock.begin(false));
      },
      first.current ? 80 : 0,
    );
    first.current = false;
    return () => {
      clearTimeout(timer);
      off?.();
    };
  }, [clock, handle, surface, ready]);
  return clock;
}
