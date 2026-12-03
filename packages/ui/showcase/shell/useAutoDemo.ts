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
   用户的焦点正在舞台外面的输入框里或者开着的浮层里、舞台里的钮不在视口里、标签页在后台时这一步不做（点一下发 toast 的步也是：不做就不点）；
   做了的，浮层收起以后（step.restore）把焦点还给打开之前的地方。
   靠悬停打开的（提示气泡、悬停打开的弹出框）：指针到那里时派发鼠标移动和鼠标进入（Aim 的 hover），挪开时派发鼠标离开；不聚焦，不用 popup；
   标签页在后台、舞台里的元素不在视口里时同样不派发（用户在输入框里打字时照常派发：悬停不动焦点）。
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
/** 库的浮层（菜单、下拉选择、弹出框、对话框）按角色认：焦点在这些元素里面，说明用户开着一个浮层 */
const OVERLAY =
  '[role="menu"], [role="listbox"], [role="dialog"], [role="alertdialog"], .ll-menu, .ll-dialog';
/** 舞台里的浮层（焦点在它们里面就说明还没回到钮上） */
const STAGE_OVERLAY = `${OVERLAY}, .ll-popover, .ll-grow`;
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
    /** 现在对其派发了鼠标进入（Aim 的 hover）、还没派发离开的元素 */
    let entered: HTMLElement | null = null;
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
    /** 给「鼠标进入」的那个元素派发鼠标离开（坐标在视口外，免得悬停弹出框的安全三角形认为鼠标还在朝浮层走）。
        defer：在 effect 的清理函数里调用时要丢到下一个宏任务里派发：Base UI 在 mouseleave 的处理里调 flushSync，
        清理函数这时还在 React 的提交阶段里，同步派发会在控制台报 flushSync was called from inside a lifecycle method；
        用的是清理之前取下来的元素（entered 已经置空），元素已经卸载时派发也没有影响。
        延后派发的那一下先看真的鼠标是不是正停在这个元素上：用户一步落到演示正悬停着的同一个钮上时，
        再派发就会把用户自己悬停出来的浮层关掉 */
    const leave = (defer = false) => {
      const el = entered;
      entered = null;
      if (!el) return;
      const fire = () =>
        el.dispatchEvent(new MouseEvent('mouseleave', { clientX: -1, clientY: -1 }));
      if (defer)
        setTimeout(() => {
          if (!el.matches(':hover')) fire();
        }, 0);
      else fire();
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
    /** 打开浮层的那一步现在做不做得：钮不在视口里（页面滚到别处了，或者上沿被顶栏压着）、或者标签页在后台时整步不做，
        免得浮层在用户看不见的地方开、聚焦的东西跟着出现在别处。浮层开的位置、聚焦时页面滚不滚，是库自己管的，这里不估。
        量的是指针指着的那个元素（anchor：这一步要去的地方，没有就是指针现在指着的地方）；指着的是 away 或组件本身时，
        取舞台里带 aria-haspopup 的元素，再没有就取放大的那一块 */
    const popupBlocked = (anchorEl?: HTMLElement | null) => {
      if (document.hidden) return true;
      const anchor =
        anchorEl ?? host.querySelector<HTMLElement>('.sp-zoom [aria-haspopup]') ?? target();
      if (!anchor) return false;
      const r = anchor.getBoundingClientRect();
      return r.top < TOP_SAFE || r.bottom > window.innerHeight;
    };
    const place = (to: Aim) => {
      clearTimeout(hover);
      aim = to;
      if (to === 'away') {
        unhover();
        leave();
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
      /* 指针换了一处：上一处的悬停先去掉；挪去的地方不要鼠标进入（Aim 的 hover）时，上一处的鼠标进入也撤掉 */
      if (hovered !== el) unhover();
      const enter = typeof to === 'object' && to.hover === true;
      if (!enter) leave();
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
        const x = rect.left + rect.width * fx;
        const y = rect.top + rect.height * fy;
        /* 靠鼠标移动才动的悬停高亮（列表悬停高亮、浮层里的项）：派发一次鼠标移动，带着位移（浮层据此从「键盘」换成「鼠标」的样子）；
           靠悬停打开的先要这一下（弹出框的悬停打开只认带位移的移动） */
        /* 靠悬停打开的也一样：标签页在后台、舞台不在视口里时不派发（气泡、弹出框不在看不见的地方冒出来）；悬停不动焦点，所以用户在打字时照常 */
        const show = enter && !popupBlocked(el);
        if (typeof to === 'object' && (to.move || show))
          el.dispatchEvent(
            new PointerEvent('pointermove', {
              bubbles: true,
              pointerType: 'mouse',
              clientX: x,
              clientY: y,
              movementX: 4,
              movementY: 2,
            }),
          );
        /* 鼠标进入：上一个的离开和这一个的进入同一刻派发（提示气泡连着扫过去时要「立即出现」） */
        if (show && entered !== el) {
          leave();
          entered = el;
          el.dispatchEvent(new MouseEvent('mouseenter', { clientX: x, clientY: y }));
          /* 提示气泡认的是「鼠标在按钮上停了一会儿」：进入以后再来一次带位移的移动，之后不动，延迟到了就出 */
          el.dispatchEvent(
            new MouseEvent('mousemove', {
              bubbles: true,
              clientX: x,
              clientY: y,
              movementX: 4,
              movementY: 2,
            }),
          );
        }
      }, HOVER_DELAY);
    };
    /** 对指针指着的那一处派发一次点击：click() 不移键盘焦点，也不发 pointerdown。指针指着的那一处现在没有元素（比如前一步打开浮层的步没做，浮层不在）时不点，返回 false */
    const click = (): boolean => {
      const el = resolve(aim === 'away' ? 'target' : aim);
      if (!el) return false;
      clicking.current = true;
      try {
        el.click();
      } finally {
        clicking.current = false;
      }
      return true;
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
        /* 「焦点回到钮上了」：在舞台里、不在舞台里任何一个开着的浮层（菜单、弹出框、对话框）里面；
           只排除菜单的话，弹出框收起的动画期间焦点还在弹出框里就被当成回来了，库随后又把焦点放到钮上，钮上多停一阵 */
        const back =
          a instanceof HTMLElement &&
          a !== document.body &&
          host.contains(a) &&
          !a.closest(STAGE_OVERLAY);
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
        const probe = step.to !== undefined && step.to !== 'away' ? step.to : aim;
        const skip = step.popup === true && (userBusyElsewhere() || popupBlocked(resolve(probe)));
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
        const clicked = step.click === true && !skip && click();
        if (clicked) {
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
        /* 按下的那一圈光：这一步没做（跳过了、指着的地方没有元素没点成）时不放 */
        if ((step.press === true && !skip) || clicked)
          setPointer((p) => ({ ...p, press: p.press + 1 }));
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
      leave(true);
      focusSel = null;
      focused?.classList.remove('sc-focus');
      focused = null;
      target()?.classList.remove('sc-hover');
      setPointer((p) => ({ ...p, show: false }));
    };
  }, [id, active, restartKey, page, init, apply, read, clicking, box]);
  return pointer;
}
