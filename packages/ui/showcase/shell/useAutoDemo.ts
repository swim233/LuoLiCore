import { useEffect, useState } from 'react';
import type { RefObject } from 'react';
import { hasPointer, localPoint, runStep } from '../lib/demo';
import type { PageDef, Values } from '../pages/types';

/* 自动演示：照页面定义里的脚本循环播放。一个假的指针挪到舞台里的组件上（组件强制显示悬停的样子，类 sc-hover 见 lib/force-states.ts），
   「按一下」是指针上一圈扩开的光，改值时舞台、调节的格子、用法代码一起变（经 apply 改外面的值）。每一轮开头各项回到初始值。
   active 为 false（用户动过、动画关着、没有脚本）时什么都不放；变回 true、或 restartKey 变了（重播、缩放变了），从头播。
   停下时（active 变了、换标签页、换页面）：清掉定时器、去掉强制悬停、指针消失；各项的值留在当时的样子。
   只用定时器和样式类，不碰焦点，不会抢键盘。 */
export interface Pointer {
  x: number;
  y: number;
  show: boolean;
  /** 按了几次；变一次，指针上的光圈重放一次 */
  press: number;
}
const IDLE: Pointer = { x: 0, y: 0, show: false, press: 0 };

/** 光标指的位置：组件框里偏右偏下一点，像是点在按钮上 */
const AT = { x: 0.66, y: 0.62 } as const;
/** 悬停的样子比指针晚到一点（指针挪过去要时间） */
const HOVER_DELAY = 520;

export function useAutoDemo(
  page: PageDef,
  init: Values,
  apply: (v: Values) => void,
  box: RefObject<HTMLDivElement | null>,
  active: boolean,
  restartKey: string,
): Pointer {
  const [pointer, setPointer] = useState<Pointer>(IDLE);
  useEffect(() => {
    const script = page.script;
    const host = box.current;
    if (!active || !script || script.length === 0 || !host) return;
    let i = 0;
    let values = init;
    let timer: ReturnType<typeof setTimeout>;
    let hover: ReturnType<typeof setTimeout>;
    /** 舞台里被放大的那个组件（.sp-zoom 的第一个子元素） */
    const target = () => host.querySelector<HTMLElement>('.sp-zoom > *');
    const place = (to: 'target' | 'away') => {
      clearTimeout(hover);
      if (to === 'away') {
        target()?.classList.remove('sc-hover');
        setPointer((p) => ({
          ...p,
          show: true,
          x: host.offsetWidth - 170,
          y: host.offsetHeight - 110,
        }));
        return;
      }
      const t = target();
      if (!t) return;
      const at = localPoint(
        t.getBoundingClientRect(),
        host.getBoundingClientRect(),
        host.offsetWidth,
        AT.x,
        AT.y,
      );
      setPointer((p) => ({ ...p, show: true, ...at }));
      hover = setTimeout(() => target()?.classList.add('sc-hover'), HOVER_DELAY);
    };
    const tick = () => {
      const index = i;
      const step = script[index % script.length]!;
      timer = setTimeout(() => {
        const next = runStep(step, index, script.length, init, values);
        /* 每一轮的第一步一定交一次（外面的值可能是上一次演示、用户调过留下的），别的步值没变就不交 */
        if (next !== values || index % script.length === 0) {
          values = next;
          apply(next);
        }
        if (step.to) place(step.to);
        if (step.press) setPointer((p) => ({ ...p, press: p.press + 1 }));
        i += 1;
        tick();
      }, step.wait);
    };
    /* 从头播：先回到初始值（切回标签页、动画重新打开、缩放变了时，外面还是上一次演示留下的值） */
    apply(init);
    /* 脚本里没有指针的步（只改值）时，指针从头到尾不出现 */
    if (hasPointer(script)) place('away');
    tick();
    return () => {
      clearTimeout(timer);
      clearTimeout(hover);
      target()?.classList.remove('sc-hover');
      setPointer((p) => ({ ...p, show: false }));
    };
  }, [active, restartKey, page, init, apply, box]);
  return pointer;
}
