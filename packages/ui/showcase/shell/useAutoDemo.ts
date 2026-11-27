import { useEffect, useState } from 'react';
import type { RefObject } from 'react';
import { hasPointer, localPoint, resultMismatch, runStep } from '../lib/demo';
import type { Aim, PageDef, Values } from '../pages/types';

/* 自动演示：照页面定义里的脚本循环播放。一个假的指针挪到舞台里的组件（或定义里指定的一处）上，那里强制显示悬停的样子（类 sc-hover 见 lib/force-states.ts），
   「按一下」是指针上一圈扩开的光；「点一下」（step.click）还会对指针指着的那一处派发一次真的点击：组件自己的状态会变（两步确认变成待确认），
   组件写回的值经外面的 applyPatch 进来，不算用户动了。改值时舞台、调节的格子、用法代码一起变（经 apply 改外面的值）。每一轮开头各项回到初始值。
   active 为 false（用户动过、动画关着、没有脚本）时什么都不放；变回 true、或 restartKey 变了（重播、缩放变了），从头播。
   停下时（active 变了、换标签页、换页面）：清掉定时器、去掉强制悬停、指针消失；各项的值留在当时的样子。
   只用定时器、样式类和 click()，不碰焦点（click() 不移焦点），不会抢键盘。
   开发时（import.meta.env.DEV）每次点完核对一次：真的值必须是点之前的值加上这一步写的 result，对不上在控制台警告，写明条目、第几步、哪一项。 */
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
/** 定义里用选择器指定的一处，没写 at 时在框里的位置：中间偏下一点 */
const AT_SEL: readonly [number, number] = [0.5, 0.6];
/** 悬停的样子比指针晚到一点（指针挪过去要时间） */
const HOVER_DELAY = 520;

export interface AutoDemo {
  /** 条目的 id（开发时检查结果对不上，警告里写它） */
  id: string;
  page: PageDef;
  init: Values;
  /** 演示改值 */
  apply: (v: Values) => void;
  /** 读最新一次渲染出来的值 */
  read: () => Values;
  /** 演示正在点组件时为 true：组件写回值的那一刻外面据此知道不是用户操作 */
  clicking: { current: boolean };
  box: RefObject<HTMLDivElement | null>;
  active: boolean;
  restartKey: string;
}

export function useAutoDemo({
  id,
  page,
  init,
  apply,
  read,
  clicking,
  box,
  active,
  restartKey,
}: AutoDemo): Pointer {
  const [pointer, setPointer] = useState<Pointer>(IDLE);
  useEffect(() => {
    const script = page.script;
    const host = box.current;
    if (!active || !script || script.length === 0 || !host) return;
    let i = 0;
    let timer: ReturnType<typeof setTimeout>;
    let hover: ReturnType<typeof setTimeout>;
    let verify: ReturnType<typeof setTimeout>;
    /** 指针现在指着哪里 */
    let aim: Aim = 'target';
    /** 现在显示着强制悬停的元素 */
    let hovered: HTMLElement | null = null;
    /** 舞台里被放大的那个组件（.sp-zoom 的第一个子元素） */
    const target = () => host.querySelector<HTMLElement>('.sp-zoom > *');
    const resolve = (a: Aim): HTMLElement | null =>
      a === 'target' || (typeof a === 'object' && !a.sel)
        ? target()
        : a === 'away'
          ? null
          : host.querySelector<HTMLElement>(`.sp-zoom ${a.sel}`);
    const unhover = () => {
      hovered?.classList.remove('sc-hover');
      hovered = null;
    };
    const place = (to: Aim) => {
      clearTimeout(hover);
      aim = to;
      if (to === 'away') {
        unhover();
        setPointer((p) => ({
          ...p,
          show: true,
          x: host.offsetWidth - 170,
          y: host.offsetHeight - 110,
        }));
        return;
      }
      const el = resolve(to);
      if (!el) return;
      /* 指针换了一处：上一处的悬停先去掉 */
      if (hovered !== el) unhover();
      const [fx, fy] = to === 'target' ? ([AT.x, AT.y] as const) : (to.at ?? AT_SEL);
      const at = localPoint(
        el.getBoundingClientRect(),
        host.getBoundingClientRect(),
        host.offsetWidth,
        fx,
        fy,
      );
      setPointer((p) => ({ ...p, show: true, ...at }));
      hover = setTimeout(() => {
        el.classList.add('sc-hover');
        hovered = el;
      }, HOVER_DELAY);
    };
    /** 对指针指着的那一处派发一次点击：click() 不移键盘焦点，也不发 pointerdown */
    const click = () => {
      const el = resolve(aim === 'away' ? 'target' : aim) ?? target();
      if (!el) return;
      clicking.current = true;
      try {
        el.click();
      } finally {
        clicking.current = false;
      }
    };
    const tick = () => {
      const index = i;
      const step = script[index % script.length]!;
      timer = setTimeout(() => {
        /* 演示点组件时组件可能写回了值，所以每一步都从最新渲染出来的值接着往下走 */
        const current = read();
        const next = runStep(step, index, script.length, init, current);
        /* 每一轮的第一步一定交一次（外面的值可能是上一次演示、用户调过留下的），别的步值没变就不交 */
        if (next !== current || index % script.length === 0) apply(next);
        if (step.to) place(step.to);
        if (step.click) {
          click();
          if (import.meta.env.DEV) {
            /* 开发时核对：点下去以后各项的值，必须是点之前的值加上这一步的 result（组件写回的值在一次渲染以后才读得到） */
            clearTimeout(verify);
            verify = setTimeout(() => {
              const bad = resultMismatch(next, read(), step.result);
              if (bad)
                console.warn(
                  `[展示页] ${id} 第 ${(index % script.length) + 1} 步点击以后「${bad.key}」是 ${String(bad.actual)}，脚本里写的是 ${String(bad.expected)}`,
                );
            }, 150);
          }
        }
        if (step.press || step.click) setPointer((p) => ({ ...p, press: p.press + 1 }));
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
      clearTimeout(verify);
      unhover();
      target()?.classList.remove('sc-hover');
      setPointer((p) => ({ ...p, show: false }));
    };
  }, [id, active, restartKey, page, init, apply, read, clicking, box]);
  return pointer;
}
