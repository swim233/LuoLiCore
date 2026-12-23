import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ReactNode, RefObject } from 'react';
import { Chevron } from '../controls/Chevron';
import { toLocalPx, zoomOf } from '../zoom';
import { offsetCss, wideStart } from './grow-math';

/* 「长开」的内部零件（菜单和弹出框共用；不对外导出）。样子和原理见 grow.css，这里是要 JS 做的几件事：
   1. 下拉钮把自己的内容登记给同一个根（GrowFace），浮层里的头由库画，用的地方不用传两遍；
   2. 根（Menu、Popover）自己管着 open（受控、不受控都认），因为头要能点（点头相当于点钮：开着时关、关到一半时再开）；
   3. 浮层挂上之后：量一下钮和头的差（小数像素），量好、位置也到了的那一个 requestAnimationFrame 里，同时写 data-ready（浮层亮、开始长）和钮的 data-away（钮藏起来）——
      同一次提交，所以交接的那一帧不会钮和头都没有、或都在；关到最后浮层卸载时，在同一次提交里撤掉钮的 data-away；
   4. 鼠标此刻在不在钮上（data-hot）：面在 s=0 时要和钮此刻的样子（悬停的、平常的）一样；
   5. 浮层用 container 放在别的元素里时：祖先上有 CSS zoom，量出来的视口像素要除以浮层此刻的缩放才是浮层里的 css 像素（measure）；
      第一次算位置就按那个元素算，不按页面起点算（positionerInContainer，Menu、Popover、Select 的内容用）。
   长开只支持「一个根里一个下拉钮」：头里画的、藏起来的都是那一个钮。一个根里登记了不止一个下拉钮（Base UI 的 Menu、Popover 允许多个触发按钮）时，这个根不长开，
   退回淡入加缩放（钮不藏、没有头），每个钮打开的浮层都在自己的位置上。登记的钮是几个随时在变：卸到只剩一个就恢复长开（triggerRef 跟着指到剩下的那个，开着时也一样），
   从一个变成两个就当场退回不长开（开着的浮层也是：钮的 data-away 当场撤掉）。 */
export type DropdownKind = 'pill' | 'slot';
/** 尺寸，和库的按钮 Button 的四档一样 */
export type DropdownSize = 'xs' | 'sm' | 'md' | 'lg';

/** 长开：弹出框的上边和钮的上边对齐（往上翻时下边对下边）：沿着主轴退一个钮高（给 Positioner 的 sideOffset） */
export const overlapAnchor = ({ anchor }: { anchor: { height: number } }) => -anchor.height;

/** 下拉钮登记给根的内容：样子、是不是只有图标、钮里的东西（头里再画一份） */
export interface GrowFace {
  kind: DropdownKind;
  size: DropdownSize;
  icon: boolean;
  node: ReactNode;
}
/** 登记在根里的一项：钮的内容加钮自己的元素（元素跟着内容一起登记、一起撤，根里只剩一个钮时 triggerRef 就指到它） */
interface GrowEntry extends GrowFace {
  el: RefObject<HTMLElement | null>;
}

interface GrowApi {
  /** 钮的元素（量位置、藏起来都用它）。只读，由根算出来：根里登记的下拉钮正好一个时是那个钮的元素，别的时候（没有、多于一个）是 null；
      因为长开只在「正好一个钮」时开，用它的地方（useGrowPopup）本来也只在那时起作用。不是各个钮抢着写的一个 ref：
      那样卸掉一个钮时它会把别的钮的位置写成 null（剩下的钮点开就是看不见的浮层）。不要往 current 里写 */
  triggerRef: RefObject<HTMLElement | null>;
  /** 一个下拉钮登记（key 是这个钮自己的，f 为 null 是撤掉）。根里登记了不止一个钮时不长开，见 useGrowRoot */
  setFace: (key: object, f: GrowEntry | null) => void;
  /** 点头：开着就关，关到一半就再开 */
  toggle: (e: Event) => void;
}
interface GrowLive {
  /** 能长开吗（根没有 handle、没有悬停打开等） */
  enabled: boolean;
  face: GrowFace | null;
  open: boolean;
}
const NO_API: GrowApi | null = null;
export const GrowApiCtx = createContext<GrowApi | null>(NO_API);
export const GrowLiveCtx = createContext<GrowLive>({
  enabled: false,
  face: null,
  open: false,
});

interface RootArgs<D> {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean, details: D) => void;
  onOpenChangeComplete?: (open: boolean) => void;
  /** 能长开吗：不能时什么都不接管，原样给 Base UI */
  enabled: boolean;
  /** 开关变化先过一遍：返回 false 就拦下（这时守卫自己已经 details.cancel() 了），状态不动、也不通知 onOpenChange */
  guard?: (open: boolean, details: D) => boolean;
}

/** 根上的 open 状态（受控、不受控都认）。返回要给 Base UI 的 open、onOpenChange、onOpenChangeComplete，和要包在外面的 Provider 的值 */
export function useGrowRoot<D>({
  open: openProp,
  defaultOpen,
  onOpenChange,
  onOpenChangeComplete,
  enabled,
  guard,
}: RootArgs<D>) {
  const [inner, setInner] = useState(!!defaultOpen);
  const open = openProp ?? inner;
  /* 登记着的下拉钮：一个根里只有一个时才长开（头和藏起来的钮都只认一个）；多于一个时 face 是 null，浮层退回淡入加缩放，钮不藏、没有头 */
  const facesRef = useRef<ReadonlyMap<object, GrowEntry>>(new Map());
  const [faces, setFaces] = useState(facesRef.current);
  const face = faces.size === 1 ? (faces.values().next().value ?? null) : null;
  /* triggerRef 读的是 facesRef（登记、撤掉的当下就变），不是上面的 state（要等下一次渲染）：
     卸掉一个钮的那次提交里，各处的清理函数、下一个 effect 马上就能读到剩下的那个钮 */
  const triggerRef = useMemo<RefObject<HTMLElement | null>>(
    () => ({
      get current() {
        const m = facesRef.current;
        return m.size === 1 ? (m.values().next().value?.el.current ?? null) : null;
      },
    }),
    [],
  );
  const latest = useRef({ open, openProp, onOpenChange, guard });
  latest.current = { open, openProp, onOpenChange, guard };

  const change = useCallback((next: boolean, details: D) => {
    const { openProp: controlled, onOpenChange: cb, guard: block } = latest.current;
    if (block && block(next, details) === false) return;
    if (controlled === undefined) setInner(next);
    cb?.(next, details);
  }, []);
  const setFace = useCallback((key: object, f: GrowEntry | null) => {
    const prev = facesRef.current;
    const cur = prev.get(key) ?? null;
    if (
      cur === f ||
      (cur &&
        f &&
        cur.kind === f.kind &&
        cur.size === f.size &&
        cur.icon === f.icon &&
        cur.node === f.node &&
        cur.el === f.el)
    )
      return;
    const next = new Map(prev);
    if (f) next.set(key, f);
    else next.delete(key);
    facesRef.current = next;
    setFaces(next);
  }, []);
  const toggle = useCallback(
    (e: Event) => {
      /* 头不是 Base UI 的触发按钮，没有现成的变化详情：给一个最小的（原因当作按了触发按钮） */
      change(!latest.current.open, { reason: 'trigger-press', event: e } as D);
    },
    [change],
  );
  const api = useMemo<GrowApi>(() => ({ triggerRef, setFace, toggle }), [setFace, toggle]);
  const live = useMemo<GrowLive>(() => ({ enabled, face, open }), [enabled, face, open]);
  const passThrough = useCallback((next: boolean, details: D) => {
    const { onOpenChange: cb, guard: block } = latest.current;
    if (block && block(next, details) === false) return;
    cb?.(next, details);
  }, []);
  const rootProps = enabled
    ? { open, onOpenChange: change, onOpenChangeComplete }
    : { open: openProp, defaultOpen, onOpenChange: passThrough, onOpenChangeComplete };
  return { rootProps, api, live };
}

export function GrowProviders({
  root,
  children,
}: {
  root: { api: GrowApi; live: GrowLive };
  children: ReactNode;
}) {
  return (
    <GrowApiCtx.Provider value={root.api}>
      <GrowLiveCtx.Provider value={root.live}>{children}</GrowLiveCtx.Provider>
    </GrowApiCtx.Provider>
  );
}

/** 下拉钮挂上、内容变了就登记给根；卸载时撤掉。返回一个 ref 函数，钮要把它接到自己的元素上（元素和内容一起登记，根里只剩这一个钮时 triggerRef 指到它） */
export function useRegisterFace(face: GrowFace | null): (el: HTMLElement | null) => void {
  const api = useContext(GrowApiCtx);
  const [key] = useState(() => ({}));
  const elRef = useRef<HTMLElement | null>(null);
  const setEl = useCallback((el: HTMLElement | null) => {
    elRef.current = el;
  }, []);
  const kind = face?.kind;
  const size = face?.size;
  const icon = face?.icon;
  const node = face?.node;
  useLayoutEffect(() => {
    if (!api) return;
    api.setFace(
      key,
      kind === undefined || size === undefined
        ? null
        : { kind, size, icon: !!icon, node, el: elRef },
    );
  }, [api, key, kind, size, icon, node]);
  useLayoutEffect(() => {
    if (!api) return;
    return () => api.setFace(key, null);
  }, [api, key]);
  return setEl;
}

/** 钮里的东西：内容加小箭头。钮和浮层里的头都画这个（同一份节点的两个实例，所以钮的内容应当是不带自己状态的东西：字、图标） */
export function DropdownFace({ children }: { children?: ReactNode }) {
  return (
    <>
      <span className="ll-dd-main">{children}</span>
      <Chevron dir="down" className="ll-dd-chev" />
    </>
  );
}

/** 浮层里的头：钮那一行。head 给了就整个换成它（箭头也要自己画）。
    wide：头占浮层的整宽和自己最终的高，里面套一层「轨」，轨从钮的大小长到头的大小（grow.css），head 画在轨里；
    这样的头里能放钮和能选的字：不对读屏隐藏，点它不收起（只有正在收起时点它是再打开） */
export function GrowHead({
  face,
  head,
  wide,
}: {
  face: GrowFace;
  head?: ReactNode;
  wide?: boolean;
}) {
  const api = useContext(GrowApiCtx);
  const { open } = useContext(GrowLiveCtx);
  if (wide)
    return (
      <div className="ll-dd-head ll-dd-wide" data-kind={face.kind} data-size={face.size}>
        <div
          className="ll-dd-track"
          onClick={(e) => {
            if (!open) api?.toggle(e.nativeEvent);
          }}
        >
          {head ?? (
            <div className="ll-dd-face" aria-hidden="true">
              <DropdownFace>{face.node}</DropdownFace>
            </div>
          )}
        </div>
      </div>
    );
  return (
    <div
      className="ll-dd-head"
      data-kind={face.kind}
      data-size={face.size}
      data-icon={face.icon ? '' : undefined}
      aria-hidden="true"
      onClick={(e) => api?.toggle(e.nativeEvent)}
    >
      {head ?? <DropdownFace>{face.node}</DropdownFace>}
    </div>
  );
}

/** 算出来的 box-shadow 的第一个颜色（钮的细线画在 inset 阴影里）；没有阴影就是透明 */
function shadowColor(v: string): string {
  const m =
    /^(rgba?\([^)]*\)|color\([^)]*\)|hsla?\([^)]*\)|oklab\([^)]*\)|oklch\([^)]*\)|lab\([^)]*\)|lch\([^)]*\)|#[0-9a-fA-F]+)/.exec(
      v.trim(),
    );
  return m ? m[1] : 'transparent';
}

/* 卸载以后钮上的 data-hot 什么时候撤：浏览器补上了真的 :hover、鼠标动了一下、或者过了一秒（兜底）。重新长开时先取消 */
const releasing = new WeakMap<HTMLElement, () => void>();
function cancelRelease(trig: HTMLElement) {
  releasing.get(trig)?.();
}
function releaseHotLater(trig: HTMLElement) {
  cancelRelease(trig);
  let raf = 0;
  const timer = window.setTimeout(done, 1000);
  const onMove = () => {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(done);
  };
  const poll = () => {
    if (trig.matches(':hover')) done();
    else raf = requestAnimationFrame(poll);
  };
  function cancel() {
    window.removeEventListener('pointermove', onMove, true);
    window.clearTimeout(timer);
    cancelAnimationFrame(raf);
    releasing.delete(trig);
  }
  function done() {
    cancel();
    trig.removeAttribute('data-hot');
  }
  window.addEventListener('pointermove', onMove, { capture: true, passive: true });
  releasing.set(trig, cancel);
  raf = requestAnimationFrame(poll);
}

/** 弹出框（Popup）里要做的事：量位置和大小、亮起来的同一帧藏钮、记着鼠标在不在钮上。返回 data-hot 要不要写 */
export function useGrowPopup(
  popRef: RefObject<HTMLElement | null>,
  triggerRef: RefObject<HTMLElement | null>,
  faceNode: unknown,
  enabled: boolean,
): boolean {
  const [hot, setHot] = useState(() => (enabled && triggerRef.current?.matches(':hover')) || false);
  const hotRef = useRef(hot);
  hotRef.current = hot;
  /* 钮也跟着「鼠标在不在钮上」亮（data-hot，样子同悬停）：弹出框开着时钮被头盖住，浏览器认为鼠标不在钮上；
     关到最后钮回来的那一帧，鼠标还停在原地时浏览器要过一阵才会补上 :hover，这一段钮会先暗一下再亮回去。所以开着时就让藏着的钮保持和头一样的亮，
     关完卸载时鼠标还在钮上的就留着 data-hot，等浏览器补上真的 :hover、或鼠标一动，再撤 */
  useLayoutEffect(() => {
    const trig = triggerRef.current;
    if (!enabled || !trig) return;
    cancelRelease(trig);
    if (hot) trig.setAttribute('data-hot', '');
    else trig.removeAttribute('data-hot');
  }, [enabled, hot, triggerRef]);
  useLayoutEffect(() => {
    const trig = triggerRef.current;
    if (!enabled || !trig) return;
    return () => {
      if (hotRef.current) releaseHotLater(trig);
      else trig.removeAttribute('data-hot');
    };
  }, [enabled, triggerRef]);
  useEffect(() => {
    if (!enabled) return;
    const onMove = (e: PointerEvent) => {
      const r = triggerRef.current?.getBoundingClientRect();
      if (!r) return;
      setHot(
        e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom,
      );
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => window.removeEventListener('pointermove', onMove);
  }, [enabled, triggerRef]);

  /* 量：钮实际的宽高（Base UI 的 --anchor-width 取了整），再量头和钮的位置差。先写宽高再清零位移再读位置，次序不能乱：
     靠右对齐时头的位置和它的宽有关。
     getBoundingClientRect 量出来的是视口里的像素；写进浮层的四个变量是浮层里的 css 像素。浮层的祖先上有 CSS zoom 时（浮层用 container 放在被缩放的元素里面）
     两种像素差出缩放的倍数，所以量出来的都要除以浮层此刻实际的缩放（currentCSSZoom：浮层自己和所有祖先的 zoom 连乘，不含浏览器的缩放；没有 zoom 时是 1，
     除以 1 不改任何一个数）。浮层画在 <body> 下、钮在被缩放的元素里时，浮层的 zoom 是 1：量出来的视口像素就是浮层里的像素，照旧。
     位置差取整用的「1/64 个设备像素」是版面的单位，不随 CSS zoom 变（版面把 zoom 乘进去了：写 n/z 的长度，到版面里还是 n），所以取整照旧，只在最后除以 z */
  const measure = useCallback(() => {
    const pop = popRef.current;
    const trig = triggerRef.current;
    if (!pop || !trig) return;
    const z = zoomOf(pop);
    const r = trig.getBoundingClientRect();
    pop.style.setProperty('--ll-grow-w', `${toLocalPx(r.width, z)}px`);
    pop.style.setProperty('--ll-grow-h', `${toLocalPx(r.height, z)}px`);
    const head = pop.querySelector<HTMLElement>('.ll-dd-head');
    if (!head) return;
    const dpr = window.devicePixelRatio || 1;
    if (head.classList.contains('ll-dd-wide')) {
      /* 整宽的头在版面里不动，钮该对着它的哪一块照对齐方式和朝向算（不看里面的字：里面在长到哪一步量出来都不一样） */
      const h = head.getBoundingClientRect();
      const t = trig.getBoundingClientRect();
      const { align, side } = pop.dataset;
      const { left, top } = wideStart(h, t, align, side);
      const dx = toLocalPx(offsetCss(t.left, left, dpr), z);
      const dy = toLocalPx(offsetCss(t.top, top, dpr), z);
      /* 亮了以后再量，只为收零点几像素的差。一下差出很多，是往上开的浮层内容刚变高、Base UI 还没把它挪上去，这一次的不要 */
      const was = pop.style;
      const jumped =
        pop.hasAttribute('data-ready') &&
        (Math.abs(dx - parseFloat(was.getPropertyValue('--ll-grow-dx'))) > 2 ||
          Math.abs(dy - parseFloat(was.getPropertyValue('--ll-grow-dy'))) > 2);
      if (jumped) return;
      pop.style.setProperty('--ll-grow-dx', `${dx}px`);
      pop.style.setProperty('--ll-grow-dy', `${dy}px`);
      return;
    }
    pop.style.setProperty('--ll-grow-dx', '0px');
    pop.style.setProperty('--ll-grow-dy', '0px');
    const headText = (head.querySelector('.ll-dd-main') ?? head).getBoundingClientRect();
    const trigText = (trig.querySelector('.ll-dd-main') ?? trig).getBoundingClientRect();
    pop.style.setProperty(
      '--ll-grow-dx',
      `${toLocalPx(offsetCss(trigText.left, headText.left, dpr), z)}px`,
    );
    pop.style.setProperty(
      '--ll-grow-dy',
      `${toLocalPx(offsetCss(trigText.top, headText.top, dpr), z)}px`,
    );
  }, [popRef, triggerRef]);

  /* 挂上：位置是 Base UI 在提交之后的微任务里定的（floating-ui 算完同步刷新），绘制之前的下一个 requestAnimationFrame 里已经到位——在那里量、
     同时写 data-ready（浮层亮、开始长）和钮的 data-away。再连量几帧（字体、滚动条出现等可能让位置再挪一点）。
     亮起来之前先看一眼位置到没到：弹出框盖在钮上长开，往下开时上边、往上开时下边对着钮的那条边，左边（靠右对齐时右边、居中时中线）也对着钮，差不到 1.5 像素就是到了，
     马上亮（平常的情形第一个 requestAnimationFrame 就到位，不多等）；没对上（被碰撞挪过位置、给了 alignOffset……）就看位置在不在动，连着两个 requestAnimationFrame 一样才亮；
     最多等三个，免得永远不亮。放在别的元素里（container）时第一次算出来的位置也是对的（见 positionerInContainer：不那样写的话第一帧按页面起点算、差几百像素，
     亮起来的那一帧头就错位、被那个元素裁掉，钮藏了、头却看不见，一帧的空洞），所以这一步只防别的挪位。卸载时在同一次提交里撤掉 data-away（钮回来的那一帧，浮层正好没了）。 */
  useLayoutEffect(() => {
    const pop = popRef.current;
    const trig = triggerRef.current;
    if (!enabled || !pop || !trig) return;
    let id = 0;
    let n = 0;
    let waits = 0;
    let lastPos = '';
    /* 浮层盖在钮上：对着钮的那几条边对上了没有 */
    const covers = () => {
      const t = trig.getBoundingClientRect();
      const p = pop.getBoundingClientRect();
      const v = pop.dataset.side === 'top' ? p.bottom - t.bottom : p.top - t.top;
      const h =
        pop.dataset.align === 'end'
          ? p.right - t.right
          : pop.dataset.align === 'center'
            ? (p.left + p.right - t.left - t.right) / 2
            : p.left - t.left;
      return Math.abs(v) < 1.5 && Math.abs(h) < 1.5;
    };
    const tick = () => {
      measure();
      if (!pop.hasAttribute('data-ready')) {
        const p = pop.getBoundingClientRect();
        const here = `${p.left},${p.top}`;
        const still = here === lastPos;
        lastPos = here;
        if (!covers() && !still && waits < 3) {
          waits++;
          id = requestAnimationFrame(tick);
          return;
        }
        /* 面的起点（底色、细线、字色）取钮此刻真实的样子：鼠标刚移上钮就点（悬停的 0.12 秒过渡才走到一半）时，起点不能直接是悬停的样子，
           不然头出现的那一帧字、底会比钮亮一截。写成行内变量；data-seed 期间起点的颜色过渡先关掉（不然从 class 里的值慢慢过渡到这个值），
           下一帧撤掉，起点再按 0.3 秒的过渡走向悬停（或平常）的样子 */
        const cs = getComputedStyle(trig);
        pop.setAttribute('data-seed', '');
        pop.style.setProperty('--ll-grow-bg0', cs.backgroundColor);
        pop.style.setProperty('--ll-grow-fg0', cs.color);
        pop.style.setProperty('--ll-grow-edge0', shadowColor(cs.boxShadow));
        /* 先让浏览器按 s=0 算一次样式（过渡要有「变之前」的样式才会开始），再写 data-ready */
        void getComputedStyle(pop).getPropertyValue('--ll-grow-s');
        pop.setAttribute('data-ready', '');
        trig.setAttribute('data-away', '');
      } else if (pop.hasAttribute('data-seed')) {
        pop.removeAttribute('data-seed');
        pop.style.removeProperty('--ll-grow-bg0');
        pop.style.removeProperty('--ll-grow-fg0');
        pop.style.removeProperty('--ll-grow-edge0');
      }
      if (++n < 4) id = requestAnimationFrame(tick);
    };
    id = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(id);
      trig.removeAttribute('data-away');
    };
  }, [enabled, popRef, triggerRef, measure]);

  /* 钮里的内容变了（选了一项，钮上的字跟着变）：钮和头同时变，重新量，头缩回的终点是新的钮 */
  const first = useRef(true);
  useLayoutEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (enabled) measure();
  }, [enabled, faceNode, measure]);
  return hot;
}
