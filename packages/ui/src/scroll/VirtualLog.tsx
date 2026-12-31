import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { motionOn } from '../motion';
import {
  isSliding,
  maxScrollTop,
  SLIDE_DONE_EVENT,
  SLIDE_PUSH_TAU,
  slideSendMs,
  sliderOf,
} from '../slide';
import { decayPush, leadOf } from './bottom-align';
import { createPark, foldTap, PARK_SETTLE_MS } from './park';
import { isWheeling, WHEEL_EVENT, wheelDir } from '../wheel';
import { toLocalPx, zoomOf } from '../zoom';

/* 虚拟滚动的长列表（时间线）：@tanstack/react-virtual，动态高度，贴底。
   它自己就是窗格（Pane.tsx）的滚动区（.ll-pane-sc）：上下的内边距里有浮在上面的标题、输入框，位置都要算上它们：
   - 切换会话（resetKey 变）：给了 anchorKey 就停在那一条（离浮着的标题下沿留一点空）并且不贴底，否则直接到底（瞬间，不滑）；
   - 新条目进来时如果本来就在底部附近（距底 < 80px）就滑过去：贴底、内容往上推，约 0.18 秒（动画开着时；../slide.ts）；
     内容变高（逐字、气泡外框的补间、折叠展开）时，原本贴底的在同一帧里继续贴底（见下面「同一帧」）；
   - 顶上多了条目（往上翻取回了更早的消息）：画面停在原来看的那一条（跳过标了 loose 的），不跳（瞬间）；
   - 贴着底时用户点开了条目里的折叠（<details> 的头、带 aria-expanded 的钮，鼠标、手指、键盘都算）：点的那一行停在原处，多出来的往下长，
     从这时起不再贴底，onScrollState 报 parked（用的地方据此出「到底部」的钮），滚回最底下才接着跟。自己变高的照旧贴底。用的地方什么都不用接；规矩在 park.ts；
   - unstickKey 加一（和这一次的条目增减一起给）：不再贴底，画面停在原处（在原地展开几条时用，不然贴着底的会把点的那一行推上去）。
     内容不满一屏（贴底排）时内容上面的空也留着，多出来的往下长、可以滚到；滚回底部或内容缩回去时照常；
   - jumpKey 加一（对话里发出了消息）：不管现在滚到哪里，回到最底下，之后新来的内容照常贴底。离得远时滑过去
     （ease-out，最长 0.45 秒），滑的途中新内容长出来、目标跟着往下走；用户自己滚动、点按就放手；
   - onScrollState：滚动、内容变了之后报告「在不在最底下」「是不是快到顶了」（时间线据此标已读、取更早的消息）。
     「在最底下」是最后一条完整露在输入框（没有输入框时是窗口底边）上面；
   - 输入框变高（多行、加图片）、窗格变高变矮：原本贴底的继续贴底，最后一条不被盖住；
   - bottomAlign：内容不满一屏时贴着底排，空在上面（见下面「贴底排」）；不给时从顶上排。
   定位用 DOM 的真实位置逐帧校正：条目高度是估的，量到真实高度以前，只靠估算位置会偏。

   同一帧：条目是绝对定位的，容器高度和各条的位置原本要等虚拟器的 ResizeObserver、再等 React 重渲染才更新，贴底的 scrollTop 在 useEffect 里改，
   气泡每多一行都有一帧最后一条的下沿伸到输入框下面、下一帧才被拉回来。现在自己也观察每一条的高度（watchRow）：
   量到变了就在同一个 ResizeObserver 回调里（布局之后、绘制之前）把新高度交给虚拟器、直接写容器的高度和各条的 top、
   贴底时把 scrollTop 滚到底，这一帧画出来的就是对好的。React 之后渲染出的是同样的值。
   滑动（上推、发出后回到底部）正在进行时 scrollTop 由滑动写，这里只更新位置与高度，滑动的目标（每帧重取「最底下」）自己会跟上。

   贴底排（bottomAlign）：内容框（滚动区的高度减去上下的内边距）比内容高时，空出来的那一段（lead）放在内容上面，内容和最后一条一起贴着下面的浮层（输入框）。
   lead 作为内容外面那层的上外边距，在每次渲染提交后、各条高度变了、滚动区大小变了、窗格的浮层变高变矮时重算，当场写进去（不经 React，和各条的高度同一帧）；向下取整，加起来不会比滚动区多出 1px 而冒出滚动范围。
   浮层变了要自己盯着浮层（窗格的 ResizeObserver 先把留白变量改好，同一轮回调里再重算）：只盯滚动区的话，它的大小变化比留白晚一帧才送到，贴着输入框的最后一条会错开一帧。
   内容排满以后 lead 是 0，和不给 bottomAlign 完全一样。新条目进来（贴着底）的两帧里 lead 的变化（内容变高、输入框同时变矮）内容都不跳：
   和排满时的上推一样按指数（SLIDE_PUSH_TAU），但这时没有可滚的范围，布局上直接放在终点，再用一个从原位置（差 res px）逐帧缩到 0 的位移画回去；
   往上推（res 为正）时外面那层裁切（overflow: clip，留滚动区的下内边距那么多，裁切线就是滚动区自己的下沿，新来的一条从那里冒出来），
   免得位移出去的部分撑出滚动范围；输入框变矮得比新条目长出的还多时 res 为负，内容往下沉一小段，不裁。条目长高（逐字、折叠展开）、窗口大小变了、
   输入框单独变高变矮（不在那两帧里）引起的 lead 变化不做动画，当场到位。
   排满时（lead 是 0）新条目来的那两帧里滚动区可见的高度变大（输入框跟着变矮）：正在滑的上推（上推、发出后回到底部）把这一段从目标的变化里扣掉（absorbView、Slider.skipTarget），
   已有的内容留在原处、和新条目的上推一起滑到位，不往下跳；这两帧以外的变化当场到位。
   新条目贴着底挂上时当场量高度（虚拟器在滚动中挂上时不量，要等下一帧的 ResizeObserver），这一次提交里位置和 lead 用的就是真实高度，不会有一帧按估的摆。
   切换（resetKey 变）时：用的地方给了 keepPush（还是同一条时间线，占位换成真的、重新取了一遍）位移接着放完，不给就当场清掉。
   bottomAlign 从关变开（只有分隔线的会话来了第一条消息）当场换到位，不做位移。
   从短到排满的那一次：lead 变成 0，位移从原来的 lead 缩到 0，同时照常滑动 scrollTop。children 的高度不算在内容里。算式（lead、推多少、位移逐帧缩小）在 bottom-align.ts。

   对外：VirtualLog 的 props（items、resetKey、label、live、children、anchorKey、anchorTop、topNotice、onScrollState、jumpKey、unstickKey、className、underHead、gap、gapInItems、bottomAlign、keepPush，
   和两个回调 onRowsMoved、onPositioned）、类型 LogItem、ScrollState。DOM：滚动区带 class ll-pane-sc、ll-vlog，加 className；
   里面是 div.ll-vlog-top（topNotice，样式在 vlog.css）、一层包着内容的 div（贴底排的上外边距、位移时的裁切在它上）和绝对定位的各条（data-index、data-key，高度变了会被逐条观察）。
   滚动区的 display 在行内样式里写成 block（盖过用的地方给 className 带来的 flex 之类）。
   用的地方的约定：滚动区要放在 Pane 里（浮层的高度、留白变量都从 .ll-pane 来）；气泡等条目里的东西高度变了，不用通知，行高会被观察到。
   - onScrollState：滚动时、每次渲染之后都会调（没有滚动事件时，内容变了、取回了更早的条目也要报位置）：在里面设 React 状态时，值没变就别设，不然会循环渲染；
   回调：
   - onRowsMoved：某几条的高度变了，已经同步到虚拟器、容器高度和各条的位置、滚动位置也写完了（ResizeObserver 回调里，布局之后绘制之前）；
   - onPositioned：每次渲染提交后的定位（layout effect）做完时调，条目有增减、重新排了也包括在内。 */
export interface LogItem {
  key: string;
  node: React.ReactNode;
  est?: number;
  /** 顶上取回更早的内容时高度会跟着变的条目：不拿它当停住的那一条（看得见的全是这种时才用它） */
  loose?: boolean;
}
export interface ScrollState {
  /** 最后一条消息完整露在下面的浮层（输入框）上面 */
  atBottom: boolean;
  /** 离顶部不到 160px */
  nearTop: boolean;
  /** 离最底下还差多少 px（滚动区的内容到底、再算上下面浮层的那一段），和滚动区可见的高度（px）：用的地方据此决定「到底部」的钮出不出现 */
  fromBottom: number;
  viewH: number;
  /** 用户点开了东西、停在原处，不再跟着新内容走（滚回最底下为止）：「到底部」的钮这时不管离底多远都该出来，新来的一条也不会自己露出来 */
  parked?: boolean;
  /** 现在看着的第一条（顶边在滚动区顶边下面的第一条，不在最底下时才有）和它的顶边离滚动区顶边多少 px：
      用的地方记下来，下次打开时当 anchorKey、anchorTop 给回来，就停在原来看的地方 */
  view?: { key: string; top: number };
}
/** 发出消息后滑回底部：最多从离底部这么多屏的地方开始滑 */
const SEND_SLIDE_VIEWPORTS = 2;
/** 停在 anchorKey 那一条时，它的顶边离浮着的标题下沿多少 px */
const ANCHOR_OFFSET = 40;
/* 窗格量出来的浮层高度（--ll-pane-ht、--ll-pane-hb），滚动区从 .ll-pane 继承 */
const cssPx = (c: HTMLElement, name: string) =>
  parseFloat(getComputedStyle(c).getPropertyValue(name)) || 0;
/** 上下的内边距：浮层的高度加滚动区自己的留白。虚拟列表的起点离滚动内容顶部 top 这么多 */
function pads(c: HTMLElement) {
  const cs = getComputedStyle(c);
  const top = parseFloat(cs.paddingTop) || 0,
    bottom = parseFloat(cs.paddingBottom) || 0;
  return { top, bottom, ht: cssPx(c, '--ll-pane-ht'), hb: cssPx(c, '--ll-pane-hb') };
}
/** 停在某一条时它的顶边离滚动区顶边多少：浮着的标题下沿再往下 ANCHOR_OFFSET */
const anchorAt = (c: HTMLElement) => () => pads(c).ht + ANCHOR_OFFSET;

/* 逐帧把 find() 说的偏差滚掉（瞬间的定位：停在某一条、取回更早的消息后保持位置，不滑），最多 40 帧；连着 4 帧偏差小于 0.5px 就算稳了；
   用户自己滚动、点按时立刻放手。结束时（不管怎么结束）调 onDone */
function settle(c: HTMLElement, find: () => number | null, onDone?: () => void) {
  let frames = 0;
  let stable = 0;
  let dead = false;
  const events = ['wheel', 'pointerdown', 'touchstart', 'keydown'] as const;
  const stop = () => {
    if (dead) return;
    dead = true;
    for (const e of events) c.removeEventListener(e, stop);
    onDone?.();
  };
  for (const e of events) c.addEventListener(e, stop, { passive: true });
  const step = () => {
    if (dead) return;
    // 用户的鼠标滚轮缓动在走：位置是用户在挪，不再往回校正（滚轮的事件本身在上面已经让它停过一次，这里是事件之后还没走完的那段）
    if (isWheeling(c)) return stop();
    const d = find();
    if (d !== null && Math.abs(d) > 0.5) {
      c.scrollTop += d;
      stable = 0;
    } else stable++;
    if (++frames >= 40 || stable >= 4) return stop();
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
  return stop;
}
/** 一条的高度：ResizeObserver 报的 border-box（元素自己的 css 像素，带小数）；还没有报告时取 offsetHeight。
    虚拟器默认把它四舍五入成整数，而 syncRows 把带小数的高度直接交给虚拟器：两边都在写同一份高度，谁后写谁的，
    一条 61.5 高的消息一会儿是 61.5、一会儿是 62，各条的位置每条差 0.5，累积下来往上翻取回更早的消息时盯着的那条会挪几像素；
    两边用同一个量法，高度就只有一个 */
const rowSize = (el: Element, entry?: ResizeObserverEntry) =>
  entry?.borderBoxSize?.[0]?.blockSize ?? (el as HTMLElement).offsetHeight;
/** 离最底下还差多少 px */
const belowOf = (c: HTMLElement) => c.scrollHeight - c.scrollTop - c.clientHeight;
const elOf = (c: HTMLElement, key: string | number) =>
  c.querySelector<HTMLElement>(`[data-key="${CSS.escape(String(key))}"]`);
/** 条目的顶边比「想要的位置」低多少（正数：要往下滚）。想要的位置每帧重读（浮层的高度可能刚量好）；
    全屏打开的形变期间窗口带着缩放，量到的距离按缩放换回排版的像素 */
const offBy = (c: HTMLElement, key: string | number, want: () => number) => () => {
  const el = elOf(c, key);
  if (!el) return null;
  const r = c.getBoundingClientRect();
  const k = c.offsetHeight ? r.height / c.offsetHeight : 1;
  return (el.getBoundingClientRect().top - r.top) / (k || 1) - want();
};

/** 滚动区此刻的缩放（量到的视口像素除以它是排版的像素）：平时是 CSS zoom；全屏打开、还原的形变期间窗口带着 transform 缩放，
    量到的和 zoom 差 1% 以上时按量到的算（offBy 也是这样量）。形变期间报出去的位置不换回来的话，用的地方记下的就是缩放后的值，
    窗口停稳以后没有新的滚动或渲染来更正它，下次按它摆位置会差几像素 */
const scaleOf = (c: HTMLElement) => {
  const z = zoomOf(c);
  const h = c.offsetHeight;
  if (!h) return z;
  const k = c.getBoundingClientRect().height / h;
  return Math.abs(k / z - 1) < 0.01 ? z : k;
};

/* 新条目来的那两帧里滚动区可见的高度变大（发出多行草稿，输入框跟着变矮）：「最底下」往上走了，正在滑的上推不能把这一段当成内容变短、
   原样扣在 scrollTop 上（内容会往下跳一截），位置留在原处，差距按新的最底下接着滑。last 记着上一次看到的可见高度（滚动区的高度减下内边距：
   输入框是浮层时变的是下内边距，在滚动区外面时变的是滚动区自己的高度）。变化什么时候被看到不定（提交后、浮层的观察、行的观察、滑动的下一帧），
   所以滑动的目标函数、fit 里都先过这里，谁先看到谁扣 */
function absorbView(c: HTMLElement, last: { current: number }, arm: boolean) {
  const v = c.clientHeight - pads(c).bottom;
  const grew = v - last.current;
  last.current = v;
  if (arm && grew > 0.5) sliderOf(c).skipTarget(-grew);
}

export function VirtualLog({
  items,
  resetKey,
  label,
  live,
  children,
  anchorKey,
  anchorTop,
  topNotice,
  onScrollState,
  jumpKey,
  unstickKey,
  className,
  underHead,
  gap = 10,
  gapInItems = false,
  bottomAlign = false,
  keepPush = false,
  onRowsMoved,
  onPositioned,
}: {
  items: LogItem[];
  resetKey: string | null;
  label: string;
  live?: boolean;
  children?: React.ReactNode;
  /** 切换到这个会话时停在这一条（如「以下是新消息」的分隔线）；不给就到底 */
  anchorKey?: string | null;
  /** 停在 anchorKey 那一条时，它的顶边离滚动区顶边多少 px；不给是栏头（浮层）下沿再往下 40（ScrollState 的 view 报的就是这样的值） */
  anchorTop?: number;
  /** 贴在顶上的小提示（「加载中」） */
  topNotice?: React.ReactNode;
  onScrollState?: (s: ScrollState) => void;
  /** 每加一次，时间线滚到最底下并重新贴底（对话里发出消息、重试） */
  jumpKey?: number;
  /** 每加一次，这一次提交起不再贴底（用户在原地展开、收起了什么），自己滚回底部后恢复 */
  unstickKey?: number;
  /** 加在滚动区上的类名（用的地方自己的版面：内边距变量、左右留白……） */
  className?: string;
  /** 放在栏里（layout 的 Col、ColScroll）而不在窗格（Pane）里：滚动区自己就是栏的滚动区（带 ll-col-scroll、data-under-head，栏头盖在上面，内容从它下面滚过去），
      不带 ll-pane-sc；上内边距里是栏头的高度加留白，位置的算法不变 */
  underHead?: boolean;
  /** 条目之间的空，px；不写是 10 */
  gap?: number;
  /** 行距已经算在条目里：每个条目自己在下面留出 gap 那么多（要收起一条时行距能跟着收掉，不留的条目等于和下一条
      贴在一起）。各条的位置、内容总高、估高都和不开时一样 */
  gapInItems?: boolean;
  /** 内容不满一屏时贴着底排（空在上面），新条目来了往上推；不写从顶上排。排满以后没有区别 */
  bottomAlign?: boolean;
  /** resetKey 变了、但还是同一条时间线（占位换成真的、重新取了一遍）：推到一半的位移接着放完；不给是当场清掉（换了会话） */
  keepPush?: boolean;
  /** 逐条行高同步完以后调（见上面「对外」） */
  onRowsMoved?: () => void;
  /** 每次定位的 layout effect 末尾调 */
  onPositioned?: () => void;
}) {
  const scRef = useRef<HTMLDivElement>(null);
  /* 上内边距（浮着的标题加留白）：虚拟列表从这里开始，告诉虚拟器（scrollMargin），它算可视范围、滚到某一条才是对的 */
  const [padTop, setPadTop] = useState(0);
  /** 条目量出来的高度里带着的行距：交给虚拟器以前减掉，它看到的高度、用的 gap 和不带的时候一样 */
  const inner = gapInItems ? gap : 0;
  const sizeOf = (el: Element, entry?: ResizeObserverEntry) => rowSize(el, entry) - inner;
  const virt = useVirtualizer({
    count: items.length,
    getScrollElement: () => scRef.current,
    estimateSize: (i) => items[i]?.est ?? 70,
    gap,
    overscan: 6,
    getItemKey: (i) => items[i]?.key ?? i,
    measureElement: sizeOf,
    initialRect: { width: 600, height: 500 },
    scrollMargin: padTop,
  });
  const nearBottom = () => {
    const c = scRef.current;
    return !c || belowOf(c) < 80;
  };
  /* 把虚拟器的位置对到滚动区此刻真实的 scrollTop，并马上重画。
     虚拟器的位置只靠滚动事件更新，事件要到下一帧才来：挂上这一刻（打开全屏时形变用的冻结副本就是这一刻的 DOM），
     它画的还是 scrollTop 为 0 的那一屏，滚动区却已经在底部或分隔线那里，副本里正文是空白的，要等到副本换成真窗口才出现。
     layout effect 里定好位置以后调它，重画在同一次提交里同步完成，副本拿到的就是最终要停的那一屏。
     不用派发滚动事件：虚拟器对滚动事件的通知会 flushSync，在提交阶段调用会报警告 */
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  /* 定位之后再校正几次：重画出来的那些条目挂上时量到了真实高度（之前只是估的），位置比估的差几 px。
     校正在随后的几次提交里做（skip：定位的那次提交自己不做；left：还要做几次，每次按虚拟器此刻的测量重算，几次就收敛），
     副本才和随后真正停下的位置一致，换成真窗口时不会挪。key 为 null：贴底；否则对齐到那一条 */
  const fixup = useRef<{ key: string | null; skip: boolean; left: number; top?: number } | null>(
    null,
  );
  /* 取回更早的消息以后，盯着的那一条要停在原处：定好以后的几帧里，条目量到真实高度（顶上多出来的、之前没挂过的）都会让它挪位，
     高度同步（syncRows，布局之后、绘制之前）里当场把它滚回去，这一帧画出来的就是对好的；settle 结束（稳了、用户动手、被别的定位顶掉）时放手 */
  const hold = useRef<{ key: string; top: number } | null>(null);
  const syncOffset = () => {
    const c = scRef.current;
    if (!c) return;
    virt.scrollOffset = c.scrollTop;
    redraw();
  };
  /* 停在 anchorKey 时它的顶边离滚动区顶边多少：给了 anchorTop 用它，没给是浮层下沿再往下一点；定位、校正每次现读 */
  const anchorTopRef = useRef(anchorTop);
  anchorTopRef.current = anchorTop;
  const wantOf = (c: HTMLElement) => () => anchorTopRef.current ?? anchorAt(c)();
  const stick = useRef(true);
  const [park] = useState(createPark);
  /* 停着的又回到了最底下（用户滚回来、收起来了）：接着贴底。点的那一条还在变矮时等它停稳 */
  const parkTimer = useRef(0);
  const placePark = (c: HTMLElement) => {
    const r = park.place(belowOf(c), performance.now());
    if (r === 'follow') stick.current = true;
    if (r !== 'later') return;
    clearTimeout(parkTimer.current);
    parkTimer.current = window.setTimeout(() => {
      // 等的时候用户往上滚了：还停着
      if (wheelDir(c) < 0 || !park.settle()) return;
      stick.current = true;
      // 等的时候又来了新内容：跟上
      if (!isSliding(c) && belowOf(c) > 2) c.scrollTop = c.scrollHeight;
      reportRef.current();
    }, PARK_SETTLE_MS);
  };
  useEffect(() => () => clearTimeout(parkTimer.current), []);
  const sizer = useRef<HTMLDivElement>(null);
  /** 发出消息后的滑动正在进行（新条目进来时不换成上推的走法） */
  const sendSlide = useRef(false);
  const padTopRef = useRef(padTop);
  padTopRef.current = padTop;
  /* 贴底排（见开头）：lead 是内容上面空出的 px，total 是上一次算 lead 时内容的高度，res 是新条目进来后还没推完的位移（px，往下偏，逐帧缩到 0），arm 是「刚来了新条目」的窗口（两帧，
     期间量到真实高度引起的 lead 变化也算进推里），raf、t 是缩位移的逐帧循环 */
  const wrap = useRef<HTMLDivElement>(null);
  const align = useRef({ lead: 0, clip: 0, res: 0, arm: false, tok: 0, raf: 0, t: 0 });
  /** 上一次提交时有没有贴着底排 */
  const alignOn = useRef(false);
  /** 上一次看到的可见高度（见 absorbView） */
  const viewH = useRef(0);
  /** unstickKey、点开折叠之后：此刻不让 lead 变小 */
  const holdLead = useRef(false);
  const paintRes = () => {
    const a = align.current;
    const w = wrap.current;
    const box = sizer.current;
    if (!w || !box) return;
    box.style.transform = a.res ? `translateY(${a.res}px)` : '';
    // 往上推（位移为正，内容比终点低）时裁切，裁切的线就是滚动区自己的下沿（留出下内边距那么多）；往下沉（负）时内容在终点上面，不用裁
    w.style.overflow = a.res > 0 ? 'clip' : '';
    w.style.overflowClipMargin = a.res > 0 ? `${a.clip}px` : '';
  };
  const tickRes = () => {
    const a = align.current;
    a.raf = 0;
    const now = performance.now();
    const dt = now - a.t;
    a.t = now;
    a.res = decayPush(a.res, dt);
    paintRes();
    if (a.res) a.raf = requestAnimationFrame(tickRes);
  };
  const stopRes = () => {
    const a = align.current;
    if (a.raf) cancelAnimationFrame(a.raf);
    a.raf = 0;
    a.res = 0;
    paintRes();
  };
  const pushRes = (d: number) => {
    const a = align.current;
    a.res += d;
    if (a.res && !a.raf) {
      a.t = performance.now();
      a.raf = requestAnimationFrame(tickRes);
    }
    paintRes();
  };
  /* 重算 lead 并写进去。push（新条目来了的那两帧）：lead 的变化记成位移，画面不跳：新条目把内容往上顶（lead 变小），
     输入框同一时刻变矮变高（那一帧里输入框的高度比窗格量到的晚一帧，所以也算在这两帧里）。不在这两帧里的变化当场到位 */
  const applyLead = (push: boolean) => {
    const c = scRef.current;
    const w = wrap.current;
    if (!c || !w) return;
    const a = align.current;
    let next = 0;
    if (bottomAlign) {
      const p = pads(c);
      next = leadOf(c.clientHeight - p.top - p.bottom, virt.getTotalSize());
      a.clip = p.bottom;
    }
    if (stick.current || next > a.lead) holdLead.current = false;
    if (next === a.lead || holdLead.current) return;
    if (push && motionOn()) pushRes(a.lead - next);
    a.lead = next;
    w.style.marginTop = `${next}px`;
  };
  /* 条目量到新高度时虚拟器默认会补偿 scrollTop（让看着的那一屏不动）：第一次量到、顶边在可视范围上面的，补偿估算和真实的差；
     之后再量到的，只补偿整条都在上面的。这里原样保留，只加一条：贴着底部时不补偿。贴底的由 syncRows 在同一帧里滚到底；
     补偿的写入会被浏览器夹住（容器的高度还没跟上），虚拟器把它记下来，之后每次内容变高都重发一遍旧的目标位置，和贴底、滑动拉扯 */
  virt.shouldAdjustScrollPositionOnItemSizeChange = (item, _delta, inst) => {
    if (stick.current) return false;
    const off = inst.scrollOffset ?? 0;
    return inst.itemSizeCache.has(item.key)
      ? item.start + item.size <= off && inst.scrollDirection !== 'backward'
      : item.start < off;
  };
  /* 同一帧：某几条的高度变了（回调在布局之后、绘制之前）——交给虚拟器，容器的高度、各条的位置、贴底都当场对上 */
  const syncRows = (entries: ResizeObserverEntry[]) => {
    const c = scRef.current,
      box = sizer.current;
    if (!c || !box) return;
    /* 用户刚点开的那一条变高了：这一帧起不贴底，内容上面空着的也不让掉，点的那一行就不动 */
    if (
      park.change(
        entries.map((e) => e.target),
        performance.now(),
      )
    ) {
      stick.current = false;
      holdLead.current = true;
      sliderOf(c).cancel();
    }
    for (const e of entries) {
      const el = e.target as HTMLElement;
      const i = Number(el.dataset.index);
      if (!el.isConnected || !Number.isInteger(i)) continue;
      virt.resizeItem(i, sizeOf(el, e));
    }
    box.style.height = `${virt.getTotalSize()}px`;
    applyLead(align.current.arm);
    const pt = padTopRef.current;
    for (const el of box.children as HTMLCollectionOf<HTMLElement>) {
      const m = virt.measurementsCache[Number(el.dataset.index)];
      if (m) el.style.top = `${m.start - pt}px`;
    }
    const h = hold.current;
    if (h && !isWheeling(c)) {
      const d = offBy(c, h.key, () => h.top)();
      if (d !== null && Math.abs(d) > 0.5) c.scrollTop += d;
    }
    if (stick.current) {
      /* 滑动的目标（最底下）这一帧又往下走了：当场按新目标算位置写进去（slide.sync），否则最后一条的下沿要晚一帧才跟上 */
      const sl = sliderOf(c);
      if (sl.active) sl.sync();
      else c.scrollTop = c.scrollHeight;
    }
    placePark(c);
    // 各条的位置挪了、滚动位置也写完了（这里在布局之后、绘制之前）：交给用的地方（面板让气泡里垫的星空当场重新对齐，接下来几帧也每帧对一次）
    onRowsMoved?.();
  };
  const syncRef = useRef(syncRows);
  syncRef.current = syncRows;
  const applyLeadRef = useRef(applyLead);
  applyLeadRef.current = applyLead;
  const rowRo = useRef<ResizeObserver | null>(null);
  const watchRow = useCallback(
    (el: HTMLDivElement) => {
      virt.measureElement(el);
      rowRo.current ??= new ResizeObserver((es) => syncRef.current(es));
      rowRo.current.observe(el);
      return () => {
        rowRo.current?.unobserve(el);
        virt.measureElement(null);
      };
    },
    [virt],
  );
  useEffect(
    () => () => {
      rowRo.current?.disconnect();
      rowRo.current = null;
    },
    [],
  );
  /* 滚轮缓动开始往上滚（install-wheel.ts 同步发的事件，比第一帧的滚动事件早）：马上不再贴底，
     第一帧之前来的新内容不会把人拉回底部 */
  useEffect(() => {
    const c = scRef.current;
    if (!c) return;
    const on = (e: Event) => {
      if ((e as CustomEvent<{ dy: number }>).detail.dy < 0) stick.current = false;
    };
    c.addEventListener(WHEEL_EVENT, on);
    return () => c.removeEventListener(WHEEL_EVENT, on);
  }, []);
  /* 程序的滑动滑到位（点「到底部」、发出消息后回到底部）：滑动中滚动事件不改「贴底」，末尾几帧写进去的 scrollTop 不变时也不会再有滚动事件，
     「贴底」要在这里按真实位置定下来：滑到了底部就恢复贴底，之后新来的内容照常跟到底 */
  useEffect(() => {
    const c = scRef.current;
    if (!c) return;
    const on = () => {
      stick.current = nearBottom();
      if (stick.current) park.clear();
    };
    c.addEventListener(SLIDE_DONE_EVENT, on);
    return () => c.removeEventListener(SLIDE_DONE_EVENT, on);
  }, [park]);
  /* 要赶在下面两个按「贴底」定位的 layout effect 之前 */
  const unstickSeen = useRef(unstickKey);
  useLayoutEffect(() => {
    if (unstickKey === unstickSeen.current) return;
    unstickSeen.current = unstickKey;
    stick.current = false;
    holdLead.current = true;
    park.spread(performance.now());
    if (scRef.current) sliderOf(scRef.current).cancel();
  }, [unstickKey, park]);
  const lastKey = useRef<string | null | undefined>(undefined);
  const prevCount = useRef(0);
  /** 上一次渲染时最后一条的 key：条数没变、最后一条换了（「正在回复」换成回复的气泡）也算新来了一条 */
  const prevLastKey = useRef<string | undefined>(undefined);
  const prevFirst = useRef<string | undefined>(undefined);
  const stopSettle = useRef<(() => void) | null>(null);
  /* 顶上的内容变了：趁 DOM 还是旧的，记下现在看着的第一条和它的位置 */
  const topSnap = useRef<{ key: string; top: number } | null>(null);
  const firstKey = items[0]?.key;
  if (
    lastKey.current === resetKey &&
    prevFirst.current !== undefined &&
    firstKey !== prevFirst.current &&
    !topSnap.current &&
    scRef.current
  ) {
    const c = scRef.current;
    const ct = c.getBoundingClientRect().top;
    const rows = [...c.querySelectorAll<HTMLElement>('[data-key]')];
    for (const el of [
      ...rows.filter((e) => e.dataset.loose === undefined),
      ...rows.filter((e) => e.dataset.loose !== undefined),
    ]) {
      const r = el.getBoundingClientRect();
      /* 高 0 的条目看不见，不能当盯着的那一条：用的地方可能在最前面放一条键跟着「取到哪」换的占位项，盯上它，
         取回更早的以后键找不到、位置不恢复，仍停在顶上，接着又取下一批 */
      if (r.height > 0 && r.bottom - inner * scaleOf(c) > ct + 1) {
        /* 离滚动区顶边的距离，换成滚动区自己的 css 像素（后面和 scrollTop、虚拟器的位置一起算）：滚动区在 CSS zoom 里时量出来的是视口像素，除以缩放；没有 zoom 时是 1 */
        topSnap.current = { key: el.dataset.key!, top: toLocalPx(r.top - ct, scaleOf(c)) };
        break;
      }
    }
  }
  /* 在最底下：离滚到底还差的距离不超过滚动区自己的底部留白（再多一点，最后一条的下沿就到输入框下面去了） */
  const report = () => {
    const c = scRef.current;
    if (!c) return;
    // 收起是把几条拿掉时，没有哪一条变高变矮，也不一定有滚动事件：每次报位置都看一眼是不是回到了最底下
    if (park.on) placePark(c);
    if (!onScrollState) return;
    const p = pads(c);
    const atBottom =
      c.scrollHeight - c.scrollTop - c.clientHeight <= Math.max(0, p.bottom - p.hb) + 1;
    let view: ScrollState['view'];
    if (!atBottom) {
      const ct = c.getBoundingClientRect().top;
      for (const el of c.querySelectorAll<HTMLElement>('[data-key]')) {
        const r = el.getBoundingClientRect();
        // 同上：高 0 的不算看着的那一条；条目里带着的行距露在外面的也不算
        if (r.height > 0 && r.bottom - inner * scaleOf(c) > ct + 1) {
          view = { key: el.dataset.key!, top: toLocalPx(r.top - ct, scaleOf(c)) };
          break;
        }
      }
    }
    onScrollState({
      atBottom,
      nearTop: c.scrollTop < 160,
      fromBottom: Math.max(0, belowOf(c)),
      parked: park.on,
      viewH: c.clientHeight,
      view,
    });
  };
  const reportRef = useRef(report);
  reportRef.current = report;
  /* 量上内边距；之后滚动区的内容框变了（浮层变高变矮、窗格大小变了）：重量，原本贴底的继续贴底。
     第一次只量：第一次定位（停在分隔线还是到底）由下面的 layout effect 做，这里先滚到底、报「在最底下」会误标已读 */
  useLayoutEffect(() => {
    const c = scRef.current;
    if (!c) return;
    const fit = (first: boolean) => {
      const t = pads(c).top;
      setPadTop((v) => (Math.abs(v - t) < 0.5 ? v : t));
      absorbView(c, viewH, !first && align.current.arm);
      applyLeadRef.current(!first && align.current.arm);
      if (first) return;
      if (stick.current && !isSliding(c)) c.scrollTop = c.scrollHeight;
      reportRef.current();
    };
    fit(true);
    const ro = new ResizeObserver(() => fit(false));
    ro.observe(c);
    /* 窗格里的浮层（标题、输入框）变高变矮：窗格的 ResizeObserver 在同一轮回调里先把留白变量改好（它比这个先建），滚动区自己的大小变化
       要晚一轮（同一深度的，下一帧才送到），所以也直接盯着浮层，当场按新的留白重算：贴着输入框的最后一条这一帧就对，不晚一帧 */
    for (const ov of c.parentElement?.querySelectorAll(
      ':scope > .ll-pane-top, :scope > .ll-pane-bot',
    ) ?? [])
      ro.observe(ov);
    return () => ro.disconnect();
  }, []);
  /* 每次提交后先定 lead（下面的定位、滚动都要在它写好的版面上算）：换了会话不动画；贴着底、末尾来了新条目、顶上没有补回更早的消息时，
     开两帧的窗口（arm），窗口里 lead 因内容变高变小算推（量到真实高度以前先按估的，也在这两帧里改回来） */
  useLayoutEffect(() => {
    const a = align.current;
    /* 贴着底时新挂上的条目当场量：虚拟器在滚动中（滑动、定位期间）挂上时不量，要等下一帧的 ResizeObserver，
       这一次提交里内容的高度、位置、lead 用的还是估的，估的和真实的差几 px 的那一帧能被读到。这里先量好、摆好 */
    const box = sizer.current;
    const sc = scRef.current;
    if (bottomAlign && stick.current && box && sc) {
      let fresh = false;
      for (const el of box.children as HTMLCollectionOf<HTMLElement>) {
        const i = Number(el.dataset.index);
        const key = items[i]?.key;
        if (key === undefined || virt.itemSizeCache.has(key)) continue;
        const h = rowSize(el);
        // 高度是 0 的（容器还没显示出来）不量，等 ResizeObserver 报真的
        if (!h) continue;
        virt.resizeItem(i, h - inner);
        fresh = true;
      }
      if (fresh) {
        box.style.height = `${virt.getTotalSize()}px`;
        const pt = padTopRef.current;
        for (const el of box.children as HTMLCollectionOf<HTMLElement>) {
          const m = virt.measurementsCache[Number(el.dataset.index)];
          if (m) el.style.top = `${m.start - pt}px`;
        }
      }
    }
    const turnedOn = bottomAlign && !alignOn.current;
    alignOn.current = bottomAlign;
    if (!bottomAlign) {
      // 没开（或刚关掉）：lead 是 0，位移清掉
      if (a.lead || a.res) {
        stopRes();
        applyLead(false);
      }
      return;
    }
    const lastNow = items[items.length - 1]?.key;
    if (turnedOn) {
      // 刚从不贴底变成贴底（只有分隔线的会话来了第一条消息）：内容从顶上直接换到底部的位置，不做位移
      stopRes();
      a.arm = false;
    } else if (lastKey.current !== resetKey) {
      // 同一条时间线换了内容（占位换成真的、重新取了一遍）：推到一半的位移接着放完，不跳；换了会话就清掉
      if (!keepPush) stopRes();
      a.arm = false;
    } else if (
      stick.current &&
      !topSnap.current &&
      items.length &&
      (items.length !== prevCount.current || lastNow !== prevLastKey.current)
    ) {
      a.arm = true;
      const tok = ++a.tok;
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          if (a.tok === tok) a.arm = false;
        }),
      );
    }
    applyLead(a.arm);
  });
  useEffect(
    () => () => {
      const a = align.current;
      if (a.raf) cancelAnimationFrame(a.raf);
      a.raf = 0;
    },
    [],
  );
  useLayoutEffect(() => {
    const c = scRef.current;
    if (!c) return;
    const switched = lastKey.current !== resetKey;
    lastKey.current = resetKey;
    const snap = topSnap.current;
    topSnap.current = null;
    const anchorIdx = anchorKey ? items.findIndex((it) => it.key === anchorKey) : -1;
    /* 虚拟器算的位置用的是上一次渲染的上内边距；刚量出新的、还没重新渲染时按差补上 */
    const dm = pads(c).top - virt.options.scrollMargin;
    if (switched) {
      holdLead.current = false;
      park.clear();
      stopSettle.current?.();
      stopSettle.current = null;
      sliderOf(c).cancel();
      if (anchorIdx >= 0) {
        stick.current = false;
        const m = virt.measurementsCache[anchorIdx];
        const want = wantOf(c);
        if (m) c.scrollTop = Math.max(0, m.start + dm - want());
        syncOffset();
        fixup.current = { key: items[anchorIdx].key, skip: true, left: 3 };
        // 定位期间不贴底（免得和校正打架）；定好以后按真实位置定：内容不满一屏时本来就在底部，
        // 没有滚动事件，不在这里设的话新消息永远不跟到底
        stopSettle.current = settle(c, offBy(c, items[anchorIdx].key, want), () => {
          stick.current = nearBottom();
        });
      } else {
        stick.current = true;
        /* 这一帧就滚到底，并让虚拟器画这一屏。不用虚拟器自己的 scrollToIndex：它留下的「滚到某一条」的命令会在随后的每一帧里
           接着往它算出的位置写 scrollTop（不含底部浮层那一段内边距，永远到不了），和这里的贴底、上面的滑动互相拉扯 */
        c.scrollTop = c.scrollHeight;
        syncOffset();
        fixup.current = { key: null, skip: true, left: 3 };
        requestAnimationFrame(() => {
          c.scrollTop = c.scrollHeight;
        });
      }
    } else {
      let restored = false;
      if (snap) {
        const idx = items.findIndex((it) => String(it.key) === snap.key);
        if (idx >= 0) {
          restored = true;
          stopSettle.current?.();
          const m = virt.measurementsCache[idx];
          if (m) c.scrollTop = Math.max(0, m.start + dm - snap.top);
          /* 虚拟器的位置要对到刚写的 scrollTop 并同步重画：不然这一次提交画的还是旧位置那一屏（顶上新插进来的、还没量过的条目），
             滚动事件要到下一帧才来；这一帧里新挂上的条目量到真实高度时，虚拟器按陈旧的位置补偿 scrollTop，整条时间线就错开一帧 */
          syncOffset();
          fixup.current = { key: snap.key, skip: true, left: 3, top: snap.top };
          hold.current = { key: snap.key, top: snap.top };
          stopSettle.current = settle(
            c,
            offBy(c, snap.key, () => snap.top),
            () => {
              /* 稳了或用户动手了：随后那几次提交的校正也一起放手。条目高度都和估的一样时没有那几次提交，留着的话
                 用户下一次滚动引起的提交会把画面拽回原处 */
              hold.current = null;
              fixup.current = null;
            },
          );
        }
      }
      const lastKeyNow = items[items.length - 1]?.key;
      if (
        !restored &&
        (items.length !== prevCount.current || lastKeyNow !== prevLastKey.current) &&
        stick.current &&
        items.length
      ) {
        /* 新条目：贴着底部就往上推。滑的目标每帧重取（最底下会随内容变高往下走）；已经在滑（发出消息后的滑动）就让它继续，不换走法 */
        if (!motionOn()) c.scrollTop = c.scrollHeight;
        else if (!sendSlide.current)
          sliderOf(c).to(
            () => {
              absorbView(c, viewH, align.current.arm);
              return maxScrollTop(c);
            },
            { kind: 'exp', tau: SLIDE_PUSH_TAU, passthrough: true },
          );
      }
    }
    prevCount.current = items.length;
    prevFirst.current = items[0]?.key;
    prevLastKey.current = items[items.length - 1]?.key;
    // 条目有增减、重新排了：交给用的地方（面板让气泡里垫的星空重新对齐）
    onPositioned?.();
  });
  useLayoutEffect(() => {
    const f = fixup.current;
    const c = scRef.current;
    if (!f || !c) return;
    if (f.skip) {
      f.skip = false;
      return;
    }
    if (--f.left <= 0) fixup.current = null;
    if (f.key === null) {
      if (stick.current) c.scrollTop = c.scrollHeight;
    } else {
      /* 用虚拟器此刻的测量算（不量 DOM 的位置：形变时挂上的窗口还带着缩放，量出来的距离不准） */
      const idx = items.findIndex((it) => it.key === f.key);
      const m = idx >= 0 ? virt.measurementsCache[idx] : undefined;
      if (m)
        c.scrollTop = Math.max(
          0,
          m.start + pads(c).top - virt.options.scrollMargin - (f.top ?? wantOf(c)()),
        );
    }
  });
  useEffect(() => () => stopSettle.current?.(), []);
  /* 发出消息：设成贴底，回到最底下。离得远（动画开着时）滑过去，不是跳：ease-out，时长随距离，最长 0.45 秒；
     本来就在底部（或关了动画）直接到。之后新消息、回复进来时高度是慢慢长出来的：滑动的目标每帧重取「最底下」，
     滑完以后靠同一帧贴底（syncRows）。滑的途中不用 settle 那样的逐帧校正，滚动事件也不会把「贴底」清掉（isSliding）；
     用户自己滚动、点按（../slide.ts 里的监听）就放手 */
  const jumpSeen = useRef(jumpKey);
  useLayoutEffect(() => {
    if (jumpKey === jumpSeen.current) return;
    jumpSeen.current = jumpKey;
    const c = scRef.current;
    if (!c) return;
    stopSettle.current?.();
    stopSettle.current = null;
    stick.current = true;
    park.clear();
    const sl = sliderOf(c);
    let dist = maxScrollTop(c) - c.scrollTop;
    if (!motionOn() || dist < 2) {
      sl.cancel();
      sendSlide.current = false;
      c.scrollTop = c.scrollHeight;
      return;
    }
    /* 离得更远的（几千像素）先直接到离底部两屏的地方再滑：滑过的每一屏都要挂上、画出来，一路滑过去只是白费力气，帧也会卡 */
    if (dist > c.clientHeight * SEND_SLIDE_VIEWPORTS) {
      c.scrollTop = maxScrollTop(c) - c.clientHeight * SEND_SLIDE_VIEWPORTS;
      dist = maxScrollTop(c) - c.scrollTop;
    }
    sendSlide.current = true;
    sl.to(
      () => {
        absorbView(c, viewH, align.current.arm);
        return maxScrollTop(c);
      },
      { kind: 'ease', ms: slideSendMs(dist) },
      (r) => {
        if (r !== 'replace') sendSlide.current = false;
        if (r === 'done') stick.current = true;
      },
    );
  }, [jumpKey]);
  const total = virt.getTotalSize();
  useEffect(() => {
    const c = scRef.current;
    if (c && stick.current && !isSliding(c)) c.scrollTop = c.scrollHeight;
  }, [total]);
  /* 内容变了之后也报一次：没有滚动事件时（新消息把内容撑高、取回了更早的消息）时间线也要知道现在的位置 */
  useEffect(() => {
    report();
  });
  return (
    <div
      className={
        (underHead ? 'll-col-scroll ll-vlog' : 'll-pane-sc ll-vlog') +
        (className ? ' ' + className : '')
      }
      data-under-head={underHead ? '' : undefined}
      ref={scRef}
      role="log"
      aria-label={label}
      aria-live={live ? 'polite' : undefined}
      onScroll={() => {
        const c = scRef.current!;
        // 程序自己在滑的时候离底部还远，不算用户往上翻了；用户的滚轮正往上滚时，哪怕离底部还不到 80px 也已经不贴底了
        if (!isSliding(c) && !park.on) stick.current = wheelDir(c) < 0 ? false : nearBottom();
        report();
      }}
      onClickCapture={(e) => {
        const at = e.target as Element;
        // 弹层挂在别处，React 仍把里面的点击送到这里：不在这个列表里的不算
        const row = e.currentTarget.contains(at) && at.closest('[data-key]');
        const tap = row ? foldTap(at) : null;
        // 本来就往上翻着的，点开了什么都不改
        if (tap === 'open' ? stick.current : tap && park.on)
          park.tap(row, tap === 'open', performance.now());
      }}
      style={{ display: 'block' }}
    >
      {topNotice && <div className="ll-vlog-top">{topNotice}</div>}
      <div ref={wrap} className="ll-vlog-wrap">
        <div ref={sizer} style={{ position: 'relative', height: total, width: '100%' }}>
          {virt.getVirtualItems().map((v) => {
            const it = items[v.index];
            if (!it) return null;
            return (
              <div
                key={v.key}
                data-index={v.index}
                data-key={String(v.key)}
                data-loose={it.loose ? '' : undefined}
                ref={watchRow}
                style={{
                  position: 'absolute',
                  /* 用 top 不用 transform：滚动停着时文字的上级不留 transform，才是清晰的 */
                  top: v.start - padTop,
                  left: 0,
                  right: 0,
                  display: 'flex',
                  flexDirection: 'column',
                }}
              >
                {it.node}
              </div>
            );
          })}
        </div>
      </div>
      {children}
    </div>
  );
}
