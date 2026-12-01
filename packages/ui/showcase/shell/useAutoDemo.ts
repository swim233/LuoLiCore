import { useEffect, useState } from 'react';
import type { RefObject } from 'react';
import { hasPointer, localPoint, resultMismatch, runStep } from '../lib/demo';
import type { Aim, PageDef, Values } from '../pages/types';

/* 自动演示：照页面定义里的脚本循环播放。一个假的指针挪到舞台里的组件（或定义里指定的一处）上，那里强制显示悬停的样子（类 sc-hover 见 lib/force-states.ts），
   「按一下」是指针上一圈扩开的光；「点一下」（step.click）还会对指针指着的那一处派发一次真的点击：组件自己的状态会变（两步确认变成待确认），
   组件写回的值经外面的 applyPatch 进来，不算用户动了。改值时舞台、调节的格子、用法代码一起变（经 apply 改外面的值）。每一轮开头各项回到初始值。
   active 为 false（用户动过、动画关着、没有脚本）时什么都不放；变回 true、或 restartKey 变了（重播、缩放变了），从头播。
   停下时（active 变了、换标签页、换页面）：清掉定时器、去掉强制悬停、指针消失；各项的值留在当时的样子。
   「显示成有焦点」（step.focus）也只是加样式类 sc-focus，不真的聚焦。
   只用定时器、样式类和 click()，不碰焦点（click() 不移焦点），不会抢键盘。
   例外是会打开浮层的步（step.popup）：浮层一开，库的下拉选择会把焦点放进去（浏览器还会把页面滚到那一项）。
   用户的焦点正在舞台外面的输入框里或者开着的浮层里、舞台里的钮不在视口里、标签页在后台时这一步不做；
   做了的，浮层收起以后（step.restore）把焦点还给打开之前的地方。
   开发时（import.meta.env.DEV）每次点完核对一次：真的值必须是点之前的值加上这一步写的 result，对不上在控制台警告，写明条目、第几步、哪一项。 */
export interface Pointer {
  x: number;
  y: number;
  show: boolean;
  /** 按了几次；变一次，指针上的光圈重放一次 */
  press: number;
  /** 这一下挪得快（Aim 的 fast） */
  fast: boolean;
}
const IDLE: Pointer = { x: 0, y: 0, show: false, press: 0, fast: false };

/** 光标指的位置：组件框里偏右偏下一点，像是点在按钮上 */
const AT = { x: 0.66, y: 0.62 } as const;
/** 定义里用选择器指定的一处，没写 at 时在框里的位置：中间偏下一点 */
const AT_SEL: readonly [number, number] = [0.5, 0.6];
/** 打开浮层那一步要钮在视口里：钮的上沿要在顶栏下面（顶栏约 56 像素） */
const TOP_SAFE = 64;
/** 库打开浮层时第一帧把它放在「钮在视口里的上沿 + 钮在页面里的上沿」（浮层所在的容器在页面里不在原点，库按页面坐标算位置，
    所以页面往下滚了 s，第一帧的位置反而往下偏 s：量过，100% 和 125% 下滚 0、80、100、160、200 都对得上），
    聚焦的那一项在这个位置往下约 54 到 76 像素（展示页缩放 100%，视口高 520 到 660 各一档），125% 下约 104 到 108，随展示页的缩放变大；
    浏览器为了让那一项看得见把页面滚过去。这个位置加上这个数（取 110 乘上展示页的缩放，留余量）要在视口里才打开 */
const POPUP_REACH = 110;
/** 库的浮层（菜单、下拉选择、弹出框、对话框）按角色认：焦点在这些元素里面，说明用户开着一个浮层 */
const OVERLAY =
  '[role="menu"], [role="listbox"], [role="dialog"], [role="alertdialog"], .ll-menu, .ll-dialog';
/** 同一步里既换值又挪指针：等值换完、舞台重画（约一帧）以后再量目标的位置 */
const DEFER = 16;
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
    /** 稍后做的小事（指针等值换完再挪、焦点样式再找一遍、还焦点），停下时一起取消 */
    const later = new Set<ReturnType<typeof setTimeout>>();
    const after = (fn: () => void, ms: number) => {
      const t = setTimeout(() => {
        later.delete(t);
        fn();
      }, ms);
      later.add(t);
    };
    /** 指针现在指着哪里 */
    let aim: Aim = 'target';
    /** 现在显示着强制悬停的元素 */
    let hovered: HTMLElement | null = null;
    /** 现在要显示成有焦点的元素的选择器，和找到的那个元素 */
    let focusSel: string | null = null;
    let focused: HTMLElement | null = null;
    /** 这一轮打开浮层之前键盘焦点在哪（没有焦点就是 body 或 null） */
    let before: Element | null = null;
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
    /** 把 sc-focus 加到选择器现在指着的元素上（元素被重新挂上了就换到新的那个） */
    const showFocus = () => {
      const el = focusSel ? host.querySelector<HTMLElement>(`.sp-zoom ${focusSel}`) : null;
      if (el === focused) return;
      focused?.classList.remove('sc-focus');
      focused = el;
      focused?.classList.add('sc-focus');
    };
    /** 用户正在舞台外面忙着别的：键盘焦点在舞台外面的可输入元素里（筛选框、调节格子里的输入框、多行框），
        或者在舞台外面任何一个开着的浮层里（调节格子里的下拉选择、菜单、弹出框、对话框，浮层画在 <body> 下，焦点在浮层里面）。
        前一种打开浮层会抢走他正在打的字，后一种库会把焦点从他开着的浮层里拿走、多半把它关掉；
        左边列表的链接、页面上普通的按钮有焦点时不算，照旧打开，收起以后还回去 */
    const userBusyElsewhere = () => {
      const a = document.activeElement;
      if (!(a instanceof HTMLElement) || host.contains(a)) return false;
      return (
        a.isContentEditable ||
        a.matches('input, textarea, select, [role="textbox"]') ||
        a.closest(OVERLAY) !== null
      );
    };
    /** 打开浮层的那一步现在做不做得：库一打开浮层就把焦点放进去，浏览器会把页面滚到那一项。
        舞台里的钮不在视口里（页面滚到别处了）、浮层第一帧的位置加上一项够不着视口底（窗口矮）、或者标签页在后台时整步不做，
        免得把用户从别处拽回来、或者带着页面滚 */
    const popupBlocked = () => {
      if (document.hidden) return true;
      const anchor = host.querySelector<HTMLElement>('.sp-zoom [aria-haspopup]') ?? target();
      if (!anchor) return false;
      const r = anchor.getBoundingClientRect();
      const box = anchor.offsetParent?.getBoundingClientRect();
      const zoom = Number.parseFloat(getComputedStyle(host).getPropertyValue('--sc-zoom')) || 1;
      /* 第一帧的上沿：钮的视口位置 + 容器的视口位置 + 页面已经滚过的距离（滚的是 window） */
      const first = r.top + (box?.top ?? 0) + window.scrollY;
      return r.top < TOP_SAFE || first + POPUP_REACH * zoom > window.innerHeight;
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
      setPointer((p) => ({
        ...p,
        show: true,
        ...at,
        fast: typeof to === 'object' && to.fast === true,
      }));
      const rect = el.getBoundingClientRect();
      hover = setTimeout(() => {
        el.classList.add('sc-hover');
        hovered = el;
        /* 靠鼠标移动才动的悬停高亮（列表悬停高亮、浮层里的项）：派发一次鼠标移动，带着位移（浮层据此从「键盘」换成「鼠标」的样子） */
        if (typeof to === 'object' && to.move)
          el.dispatchEvent(
            new PointerEvent('pointermove', {
              bubbles: true,
              pointerType: 'mouse',
              clientX: rect.left + rect.width * fx,
              clientY: rect.top + rect.height * fy,
              movementX: 4,
              movementY: 2,
            }),
          );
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
    /** 浮层收起以后把键盘焦点还给打开之前的元素（之前没有焦点就让钮失焦）。
       库的下拉选择在收起的动画走完以后才把焦点放回钮上，所以每 100 毫秒看一次、等焦点回到钮上再还，最多等 2 秒 */
    const restoreFocus = () => {
      const want = before;
      before = null;
      let tries = 0;
      const poll = () => {
        tries += 1;
        const a = document.activeElement;
        const back =
          a instanceof HTMLElement &&
          a !== document.body &&
          host.contains(a) &&
          !a.closest('.ll-menu');
        if (back) {
          if (want && want !== document.body && want.isConnected) (want as HTMLElement).focus();
          else a.blur();
        } else if (tries < 20) after(poll, 100);
      };
      after(poll, 100);
    };
    const tick = () => {
      const index = i;
      const step = script[index % script.length]!;
      timer = setTimeout(() => {
        /* 演示点组件时组件可能写回了值，所以每一步都从最新渲染出来的值接着往下走 */
        const current = read();
        /* 会打开浮层的一步：用户在别处打字时整个不做（值也不换），不打断他 */
        const skip = step.popup === true && (userBusyElsewhere() || popupBlocked());
        const next = skip ? current : runStep(step, index, script.length, init, current);
        /* 每一轮的第一步一定交一次（外面的值可能是上一次演示、用户调过留下的），别的步值没变就不交 */
        if (next !== current || index % script.length === 0) apply(next);
        if (step.popup && !skip) before = document.activeElement;
        /* 同一步里既换值又挪指针（滑块跟着把手走）：要等值换完、舞台重画以后再量目标的位置 */
        if (step.to && step.set) {
          const to = step.to;
          after(() => place(to), DEFER);
        } else if (step.to) place(step.to);
        if (step.focus !== undefined) {
          focusSel = step.focus === false ? null : step.focus;
          showFocus();
        }
        if (step.restore) restoreFocus();
        if (focusSel) after(showFocus, 60);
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
      later.forEach(clearTimeout);
      unhover();
      focusSel = null;
      focused?.classList.remove('sc-focus');
      focused = null;
      target()?.classList.remove('sc-hover');
      setPointer((p) => ({ ...p, show: false }));
    };
  }, [id, active, restartKey, page, init, apply, read, clicking, box]);
  return pointer;
}
