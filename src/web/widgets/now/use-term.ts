import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { FocusEvent } from 'react';
import { flushSync } from 'react-dom';
import { useVirtualizer } from '@tanstack/react-virtual';
import { SOFT, softAt, softSteps } from '@luoli/ui/easing';
import { motionOn } from '@luoli/ui/motion';
import { isSliding } from '@luoli/ui/slide';
import { jumpToBottom } from '../../components/JumpDown';
import { nowModel } from '../../model/nowModel';
import type { Line, Session } from '../../model/nowModel';
import { morphStore } from '../../shell/morph';
import { desk } from '../../state/desk';
import { pushAmount } from './push';
import type { OnRowStep, OnView } from './Step';
import { noteToggle } from './step-view';
import { comesBack, stayOf } from './term-follow';
import { roundTail } from './term-items';
import type { TermItem } from './term-items';
import { keepPlace, placeOf } from './term-memory';
import type { Anchor, Host } from './term-memory';
import { useUserScroll } from './user-scroll';

/* 「此刻」终端的滚动（画法在 Terminal.tsx）。行用 @tanstack/react-virtual 排（动态高度）。
   - 挂上时从底部开始；停在底部时（离底小于 STICK_PX）新内容贴底、照常上推；往上翻着时新内容不把人拉回底部、也不上推，视野里的行不跳；
   - 不管怎么停下来的：在最底就跟着新内容走，不跟的又不在最底就出「回到最新」（term-follow.ts）；
   - 卡片停在上面时，她开始下一次回复就自己回到最底，点开的步骤还开着。鼠标在卡片上、键盘焦点在终端里的，等离开了再回，那时她说完了也回。整页不这样；
   - 往上翻着的位置边翻边记（term-memory.ts）：换个会话、换个整页再回来，停在原来看的那一行；
   - 用户点开合时行头留在原处：收起后下面的内容不够滚，行区域先垫着高度（hold），往上翻时放掉。点开以后离开了底部的算停着（parked）：
     不再跟着新内容走；滚回最底下、点「回到最新」、又收回到正好在底，才接着跟；
   - 卡片里说完了、不再有新内容时，从一轮的开头露起（round 是那条分隔线占的高，见 roundTail）；
   - Tab 走到露不全的东西上，把它滚进来。只是路过的（peek），焦点离开终端以后回到原来的位置，该跟着的接着跟；
     中间滚了、点了、按了别的键，就留在那里；
   - 换日的分隔也是虚拟列表里的一项，但不是消息：上推时跟着它那一天的第一行。 */

/* 窗口宽度变了：折行变了，行高跟着变，之后这么久内的变高不上推 */
const RESIZE_QUIET_MS = 400;
/* 离底小于这么多像素算停在底部。比会话时间线的 80px 小：这里一行才二三十，往上翻一两行就该算离开了 */
const STICK_PX = 40;
/* 卡片上面淡掉的一段有多高（now-term.css） */
const CARD_FADE = 24;
/* Tab 走到的东西离滚动区上下边至少多远：上面要让出淡掉的一段 */
const FOCUS_EDGE = { top: 28, bottom: 4 };
/* 新来的一行淡入多久（now-term.css 的 now-in），过了就摘掉类名 */
const NEW_MS = 400;

export interface TermOptions {
  session: Session;
  host: Host;
  /** 一开始停在哪边记着的位置 */
  from: Host;
  items: TermItem[];
  /** 没量过的一项先按多高排 */
  estimate: (item: TermItem) => number;
  /** 视野上下多画几行。画得越多打开时越慢 */
  overscan: number;
  /** 卡片：一轮开头的分隔线占多高；整页不写 */
  round?: number;
}

export function useTerm({ session, host, from, items, estimate, overscan, round }: TermOptions) {
  const clipRef = useRef<HTMLDivElement>(null);
  const rowsRef = useRef<HTMLDivElement>(null);
  const [, bump] = useState(0);
  /** 行对象是就地改的：每一行改了几次 */
  const vers = useRef(new Map<string, number>()).current;
  const mounted = useRef(false);
  /* 挂上以后才来的行（add 事件）和它来的时刻。挂上时就有的行、开头补进来的行（seed）不算 */
  const live = useRef(new Map<string, number>()).current;
  /* 提交的序号，和每一行第一次画出来是第几次提交（见下面的上推） */
  const commitNo = useRef(0);
  const bornAt = useRef(new Map<string, number>()).current;
  const [saved] = useState(() => placeOf(from, session.convId, items, session.lines));
  const stick = useRef(!saved);
  const anchor = useRef<Anchor | null>(saved);
  const parked = useRef(false);
  /* 离开最底时是哪一次回复。用触发的时间认：回复的 id 要等合并完才有 */
  const leftIn = useRef(saved?.reply);
  const lastTop = useRef(0);
  const peek = useRef<{ stick: boolean; parked: boolean; anchor: Anchor | null } | null>(null);
  const user = useUserScroll(clipRef, () => {
    if (!peek.current) return;
    peek.current = null;
    remember();
  });
  const [far, setFar] = useState(false);
  const [over, setOver] = useState(false);
  /* 可以放行的高度（去掉上下的内边距）和内边距（上面的是虚拟器的 scrollMargin：行区域从这里开始） */
  const [view, setView] = useState({ h: 300, top: 0, bottom: 0 });
  const geom = useRef(view);
  geom.current = view;
  /* 行区域至少这么高 */
  const [hold, setHold] = useState(0);
  /* 点开合以后离底很近、但没有正好在底：等下一次新内容来了再回到贴底（当场贴过去行头就动了） */
  const rejoin = useRef(false);
  const quietUntil = useRef(0);
  /* 高度正在过渡、刚走了一帧的行：这一帧的变高不算进上推 */
  const gliding = useRef(new Set<string>()).current;
  /* 用户点的开合正在过渡：点的时候的滚动位置，收起时行头已经滚出视野的话要带回到哪 */
  const toggling = useRef<{ id: string; top: number; headTop?: number; show?: boolean } | null>(
    null,
  );
  const push = useRef<Animation | null>(null);

  const virt = useVirtualizer({
    count: items.length,
    getScrollElement: () => clipRef.current,
    estimateSize: (i) => (items[i] ? estimate(items[i]) : 0),
    /* 行高取量到的带小数的值：虚拟器默认取整，行越多后面的行越往下掉 */
    measureElement: (el, entry) =>
      entry?.borderBoxSize?.[0]?.blockSize ?? el.getBoundingClientRect().height,
    overscan,
    /* 虚拟器的位置只靠滚动事件更新，事件要到下一帧才来：第一次就把位置定在底部（给一个超过总高的数，它会画最后的那些行），
       形变开头量的那一刻最后几行才在页面上 */
    initialOffset: () => 1e9,
    getItemKey: (i) => items[i]?.id ?? i,
    initialRect: { width: 400, height: 300 },
    scrollMargin: view.top,
  });
  const total = virt.getTotalSize();
  const startOf = (i: number) => virt.measurementsCache[i];

  /* 停着的卡片：从一轮的开头露起，底下垫多少 */
  const cuts = items.flatMap((x, i) => ('line' in x && x.cut ? [startOf(i).start - view.top] : []));
  const tail = round && !session.active ? roundTail(cuts, total - view.h, round) : 0;
  const height = Math.max(total + tail, view.h, hold);

  useEffect(() => {
    const take = (type: string, line?: Line) => {
      if (type === 'add' && line) {
        live.set(line.id, performance.now());
        settle();
      }
      if (rejoin.current && (type === 'add' || type === 'think' || type === 'delta')) {
        rejoin.current = false;
        stick.current = true;
      }
      if ((type === 'update' || type === 'view') && line) {
        /* 开合是用户点的，不上推 */
        if (type === 'view') quietUntil.current = performance.now() + RESIZE_QUIET_MS;
        vers.set(line.id, (vers.get(line.id) || 0) + 1);
      } else if (type !== 'add' && type !== 'seed' && type !== 'reset') return;
      bump((n) => n + 1);
    };
    /* 整页长开、收起的途中来的行、行的变化先攒着，停稳了再画（原因见 hooks.ts 的 useHeld） */
    const waiting: [string, Line | undefined][] = [];
    const offs = [
      nowModel.sub((type, convId, line) => {
        if (convId !== session.convId) return;
        if (morphStore.get().busy && (type === 'add' || type === 'update'))
          waiting.push([type, line]);
        else take(type, line);
      }),
      morphStore.subscribe(() => {
        if (morphStore.get().busy) return;
        for (const x of waiting.splice(0)) take(...x);
        if (host === 'card') bump((n) => n + 1); /* 途中没往上走的（moving），现在补上 */
        updateEdges();
        comeBack();
      }),
    ];
    return () => offs.forEach((off) => off());
  }, [session.convId]);
  useLayoutEffect(() => {
    const clip = clipRef.current!;
    const measure = () => {
      const cs = getComputedStyle(clip);
      const top = parseFloat(cs.paddingTop) || 0;
      const bottom = parseFloat(cs.paddingBottom) || 0;
      const h = Math.max(0, clip.clientHeight - top - bottom);
      setView((v) => (v.h === h && v.top === top && v.bottom === bottom ? v : { h, top, bottom }));
    };
    const ro = new ResizeObserver(measure);
    ro.observe(clip);
    measure();
    /* 内容放得下时挂上以后不会有滚动事件，虚拟器还停在 initialOffset 那个数上，只画最后几行。下一帧补发一次 */
    const sync = requestAnimationFrame(() => {
      mounted.current = true;
      clip.dispatchEvent(new Event('scroll'));
    });
    return () => {
      ro.disconnect();
      cancelAnimationFrame(sync);
    };
  }, []);

  /* 卡片在整页长开、收起的途中不往上走：点下去以前到的字还没放完，最后一行还会折出新的一行。多出来的先留在下边外面，停稳了一起推。
     途中走的话，飞着的字跟着走，淡出、淡进的那份卡片停在原处，两边错开一行 */
  const moving = () => host === 'card' && mounted.current && morphStore.get().busy;

  /* 能滚到的最底下：用行区域自己的高度算。上推动画正在进行时行区域带着 translateY，scrollHeight 把这段平移也算进去 */
  const bottomTop = () => {
    const clip = clipRef.current;
    const rows = rowsRef.current;
    if (!clip || !rows) return 0;
    const { height } = rows.getBoundingClientRect();
    return Math.max(0, height + geom.current.top + geom.current.bottom - clip.clientHeight);
  };
  /* 每次滚动、每次提交、窗口大小变了都要重算：「回到最新」出不出，上面淡不淡（正好从一轮的开头露起的不淡） */
  const tailRef = useRef(tail);
  tailRef.current = tail;
  const updateEdges = () => {
    const clip = clipRef.current;
    if (!clip) return;
    settle();
    const below = bottomTop() - clip.scrollTop;
    setFar(stayOf(stick.current, below) === 'away');
    setOver(clip.scrollTop > 2 && !(tailRef.current > 0 && Math.abs(below) < 1.5));
  };
  /* 没有在跟、其实已经停在最底的（从卡片带着位置打开、整页放得下全部内容）：接着跟。
     行高还没量完、用户正滚着、开合还在走、整页还在动、Tab 只是路过的先不认 */
  const settle = () => {
    const clip = clipRef.current;
    if (!clip || stick.current || !mounted.current || morphStore.get().busy) return;
    if (peek.current || toggling.current || user.scrolling()) return;
    if (stayOf(false, bottomTop() - clip.scrollTop) === 'away') return;
    stick.current = true;
    parked.current = rejoin.current = false;
    remember();
  };
  /* 往上翻着：记下视野里第一行的位置，之后保持它不动。每次滚动、每次提交都要重记 */
  const captureAnchor = () => {
    const clip = clipRef.current;
    anchor.current = null;
    if (!clip || stick.current) return;
    const edge = clip.scrollTop + geom.current.top;
    const i = items.findIndex((_, k) => (startOf(k)?.end ?? 0) > edge);
    if (i >= 0) anchor.current = { id: items[i].id, off: startOf(i).start - clip.scrollTop };
  };
  /* 整页挂好了还没打开的、正在收的不记 */
  const remember = () => {
    if (peek.current || (host === 'full' && desk.get().full?.id !== 'now')) return;
    const at = stick.current ? null : anchor.current;
    keepPlace(host, session.convId, at && { ...at, reply: leftIn.current });
  };

  /* 停在底部还是往上翻着，只由用户的操作改（滚轮、触摸、按键、拖滚动条）：往上滚（哪怕离底还没到 STICK_PX）就是离开，
     向下滚到离底小于 STICK_PX 就是回到底部。程序自己滚的（贴底、保持视野里的行不动、内容变矮浏览器夹住）不改它 */
  const onScroll = () => {
    const clip = clipRef.current!;
    const top = clip.scrollTop;
    if (Math.abs(top - lastTop.current) < 0.5) return updateEdges();
    const up = top < lastTop.current;
    lastTop.current = top;
    if (isSliding(clip)) return updateEdges();
    if (user.scrolling()) {
      rejoin.current = false;
      /* 垫着的高度滚出视野多少放掉多少 */
      if (hold) setHold((h) => Math.min(h, top + geom.current.h));
      const near = bottomTop() - top < STICK_PX;
      const next = up ? false : near ? true : stick.current;
      if (next !== stick.current) {
        stick.current = next;
        if (next) parked.current = false;
        else push.current?.cancel(); /* 还没推完的上推停下，行区域回到原位 */
      }
      leftIn.current = session.replyAt;
    }
    captureAnchor();
    remember();
    updateEdges();
  };
  /* 卡片：该不该自己回到最底（comesBack）。换了一次回复、鼠标离开卡片、焦点离开终端、整页停稳时各看一次 */
  const comeBack = () => {
    const clip = clipRef.current;
    if (host !== 'card' || !clip || stick.current || morphStore.get().busy) return;
    const covered = !!desk.get().full;
    const at = document.activeElement;
    /* 鼠标点过的钮也占着焦点，触屏点过的地方一直算 hover：都不算还在用。收起整页后焦点回到卡片的标题，也不算 */
    const inUse =
      !covered &&
      ((matchMedia('(hover: hover)').matches && !!clip.closest('[data-card]')?.matches(':hover')) ||
        (!!at?.matches(':focus-visible') && !!clip.parentElement?.contains(at)));
    if (!comesBack({ leftIn: leftIn.current, latest: session.replyAt, inUse })) return;
    peek.current = null;
    setHold(0);
    stick.current = true;
    parked.current = rejoin.current = false;
    /* 刚挂上、被整页盖着：没有人看着它滑 */
    if (mounted.current && !covered) jumpToBottom(clip, { bottom: bottomTop });
    else clip.scrollTop = bottomTop();
    lastTop.current = clip.scrollTop;
    updateEdges();
  };
  const toLatest = () => {
    const clip = clipRef.current!;
    peek.current = null;
    flushSync(() => setHold(0));
    stick.current = true;
    parked.current = false;
    /* 到底以后钮就没了：焦点给终端自己。平时不能带 tabindex，卡片里点它要算点在空处 */
    clip.tabIndex = -1;
    clip.focus({ preventScroll: true });
    clip.addEventListener('blur', () => clip.removeAttribute('tabindex'), { once: true });
    jumpToBottom(clip, { bottom: bottomTop });
  };

  /* 键盘把焦点移到了露不全的东西上。鼠标点的、程序给的（关掉大图回到图上）也走这里，露着就什么都不做 */
  const onFocus = (e: FocusEvent<HTMLElement>) => {
    const clip = clipRef.current!;
    const el = e.target;
    if (el === clip || !clip.contains(el) || !el.matches(':focus-visible')) return;
    const box = clip.getBoundingClientRect();
    const { top, bottom } = el.getBoundingClientRect();
    /* 浏览器这时已经先把它滚到中间了：照滚以前的位置算，只滚到刚好露全 */
    const was = lastTop.current;
    const off = clip.scrollTop - was;
    const above = top + off - box.top - FOCUS_EDGE.top;
    const below = bottom + off - box.bottom + FOCUS_EDGE.bottom;
    const to = was + (above < 0 ? above : Math.max(0, below));
    const at = Math.min(Math.max(0, to), bottomTop());
    if (Math.abs(at - was) < 1 && Math.abs(off) < 1) return;
    peek.current ??= { stick: stick.current, parked: parked.current, anchor: anchor.current };
    stick.current = rejoin.current = false;
    parked.current = true;
    push.current?.cancel();
    clip.scrollTop = at;
    lastTop.current = clip.scrollTop;
    captureAnchor();
    updateEdges();
  };
  const onBlur = (e: FocusEvent<HTMLElement>) => {
    const was = peek.current;
    /* 换到别的窗口时焦点还在原处 */
    if (!was || e.currentTarget.contains(e.relatedTarget) || document.activeElement === e.target)
      return;
    const clip = clipRef.current!;
    const i = items.findIndex((x) => x.id === was.anchor?.id);
    peek.current = null;
    stick.current = was.stick;
    parked.current = was.parked;
    if (was.stick) clip.scrollTop = bottomTop();
    else if (was.anchor && i >= 0) clip.scrollTop = startOf(i).start - was.anchor.off;
    lastTop.current = clip.scrollTop;
    captureAnchor();
    remember();
    updateEdges();
  };

  /* 用户点开、收起、显示全部：被点的那一行的行头留在原处（贴底时也是）。
     例外：行头已经滚到上面看不见了（点的是长内容末尾的「收起」），变矮时把行头带回顶上，不然点完落在很后面的行上；
     卡片矮，点最下面的一步时内容全长在看不见的地方：露不全就跟着往上带，行头最多带到上面淡掉的那一段下面；
     收起时也不垫高度，原路退回去 */
  const toggleView = (line: Line, next: Pick<Line, 'open' | 'all'>) => {
    const clip = clipRef.current!;
    const before = startOf(items.findIndex((x) => x.id === line.id));
    if (!before) return;
    peek.current = null;
    noteToggle(line, host, next);
    const top = clip.scrollTop;
    const headHidden = before.start - top < geom.current.top - 0.5;
    const closing = next.open === false || (next.open === undefined && next.all === false);
    if (stick.current) parked.current = !closing;
    stick.current = false;
    rejoin.current = false;
    leftIn.current = session.replyAt;
    quietUntil.current = performance.now() + RESIZE_QUIET_MS;
    toggling.current = {
      id: line.id,
      top,
      headTop:
        headHidden && closing
          ? before.start - (host === 'card' ? CARD_FADE : geom.current.top)
          : undefined,
      show: host === 'card' && next.open === true,
    };
    flushSync(() => {
      setHold(host === 'card' && closing ? 0 : top + geom.current.h);
      nowModel.setView(session.convId, line, next);
    });
    /* 关了动画：当场到位 */
    if (!motionOn()) rowStep(line, 1);
  };
  /* 展开内容的高度走了一帧（grow.tsx）：不等 ResizeObserver，当场把新行高交给虚拟器，同一帧里下面的行、滚动位置跟上 */
  const rowStep = (line: Line, p: number) => {
    const clip = clipRef.current;
    const i = items.findIndex((x) => x.id === line.id);
    const row = rowsRef.current?.querySelector<HTMLElement>(`:scope > [data-index="${i}"]`);
    if (!clip || !row) return;
    const t = toggling.current?.id === line.id ? toggling.current : null;
    gliding.add(line.id);
    flushSync(() => {
      virt.resizeItem(i, parseFloat(getComputedStyle(row).height));
      bump((n) => n + 1);
    });
    if (!t) return;
    /* 虚拟器对起点在视野上面的行会自己改滚动位置，按点的时候的改回来 */
    const { start, end } = startOf(i);
    clip.scrollTop = t.show
      ? Math.max(t.top, Math.min(end - clip.clientHeight, start - CARD_FADE))
      : t.headTop === undefined
        ? t.top
        : t.top + (t.headTop - t.top) * softAt(p);
    lastTop.current = clip.scrollTop;
    if (p >= 1) {
      toggling.current = null;
      const below = bottomTop() - clip.scrollTop;
      if (stayOf(false, below) === 'follow') stick.current = true;
      else if (!parked.current && below < STICK_PX) rejoin.current = true;
      remember();
    }
    captureAnchor();
    updateEdges();
  };
  const latest = useRef({ toggleView, rowStep, comeBack });
  latest.current = { toggleView, rowStep, comeBack };
  const onView = useCallback<OnView>((line, next) => latest.current.toggleView(line, next), []);
  const onRowStep = useCallback<OnRowStep>((line, p) => latest.current.rowStep(line, p), []);

  useEffect(() => latest.current.comeBack(), [session.replyAt]);
  useEffect(() => {
    const card = clipRef.current!.closest('[data-card]');
    if (host !== 'card' || !card) return;
    /* 下一帧再看：这时鼠标、焦点已经在新的地方了 */
    const left = () => requestAnimationFrame(() => latest.current.comeBack());
    card.addEventListener('pointerleave', left);
    card.addEventListener('focusout', left);
    return () => {
      card.removeEventListener('pointerleave', left);
      card.removeEventListener('focusout', left);
    };
  }, [host]);

  /* 行高是分几次量出来的，关了动画时最后一次量完不再重画：行区域的高度变了就重新贴底 */
  useEffect(() => {
    const clip = clipRef.current!;
    const ro = new ResizeObserver(() => {
      if (!stick.current || isSliding(clip) || moving()) return;
      const to = bottomTop();
      if (Math.abs(clip.scrollTop - to) < 0.5) return;
      clip.scrollTop = to;
      lastTop.current = clip.scrollTop;
    });
    ro.observe(rowsRef.current!);
    return () => ro.disconnect();
  }, []);

  /* 末尾来了新行、末尾的行变长时，先把整体往下挪回去，再推到原位（平滑上推）。
     总高变了不一定是它（第一次量出真实行高、开头补进较早的行、折行变化），推多少按行算，规则和原因见 push.ts */
  const prevSizes = useRef(new Map<string, number>());
  const prevTotal = useRef(0);
  const prevTail = useRef(tail);
  const prevWidth = useRef(-1);
  useLayoutEffect(() => {
    if (moving()) return;
    const clip = clipRef.current!;
    const rows = rowsRef.current!;
    const stuck = stick.current;
    const before = clip.scrollTop;
    /* 这一次提交里把视野里的行补回了原位：它就是要保持不动的那一行，不重记（行高还在陆续量出来，重记会换成露出一小条的上一行，之后多挪一截） */
    let corrected = false;
    /* 挂上的第一次提交里上留白还没量（view.top 是初值 0），这时记下、补回的位置都是错的，等量出来的下一次提交再做 */
    const geomOk = Math.abs(view.top - (parseFloat(getComputedStyle(clip).paddingTop) || 0)) < 0.5;
    if (stuck) {
      if (!isSliding(clip)) clip.scrollTop = bottomTop();
    } else if (anchor.current && geomOk) {
      const i = items.findIndex((x) => x.id === anchor.current!.id);
      const m = i >= 0 ? startOf(i) : undefined;
      const d = m ? m.start - clip.scrollTop - anchor.current.off : 0;
      if (Math.abs(d) > 0.5) {
        clip.scrollTop += d;
        corrected = true;
      }
    }
    /* 程序自己改了滚动位置：记下，onScroll 里才不会当成用户往上滚（用户滚了还没来得及处理的，不能记） */
    if (clip.scrollTop !== before) lastTop.current = clip.scrollTop;
    const no = commitNo.current++;
    const now = performance.now();
    const width = clip.clientWidth;
    if (prevWidth.current >= 0 && Math.abs(width - prevWidth.current) > 0.5) {
      quietUntil.current = now + RESIZE_QUIET_MS;
      if (hold) setHold(0);
    }
    prevWidth.current = width;
    const sizes = new Map(items.map((x, i) => [x.id, startOf(i)?.size ?? 0]));
    /* 换日的分隔和它后面那一行一起算 */
    const pushLive = new Set(live.keys());
    items.forEach((x, i) => {
      const next = items[i + 1];
      if ('day' in x && next && live.has(next.id)) pushLive.add(x.id);
    });
    /* 高度在过渡的行自己一帧帧地长，不再上推 */
    for (const id of gliding)
      if (prevSizes.current.has(id)) prevSizes.current.set(id, sizes.get(id) ?? 0);
    gliding.clear();
    const grown = pushAmount({
      ids: items.map((x) => x.id),
      sizes,
      prev: prevSizes.current,
      live: pushLive,
      born: bornAt,
      no,
      gap: 0,
    });
    const dy = grown + (no > 1 ? Math.max(0, tail - prevTail.current) : 0);
    prevSizes.current = sizes;
    prevTail.current = tail;
    /* 行不满一屏时从顶上排，不用滚，也不上推；这一次刚好排满时，只推超出的那一截。垫着高度时（hold）同理 */
    const floor = Math.max(geom.current.h, hold);
    const wasFull = prevTotal.current >= floor;
    prevTotal.current = total + tail;
    const pushDy = wasFull ? dy : Math.min(dy, Math.max(0, total + tail - floor));
    for (const k of bornAt.keys()) if (!sizes.has(k)) bornAt.delete(k);
    for (const k of live.keys()) if (!sizes.has(k)) live.delete(k);
    /* 刚挂上时行高还在陆续量出来；整页长开、收起的途中飞着的字按行停稳的位置量：都不推。
       卡片被整页盖着时也不推：没人看得见，而收起的那一刻还没推到位的行，外壳会当成露在外面、不让它飞 */
    const covered = host === 'card' && !!desk.get().full;
    const still = !mounted.current || covered || morphStore.get().busy || now < quietUntil.current;
    if (stuck && pushDy > 0.5 && !still && motionOn()) {
      /* 从「此刻还没推完的偏移」再加上这次变高的量出发：新行先按估计的高度挂上、量出真高度后又变一次，后一次的动画会顶掉前一次。
         起点不能超过已经滚过的量，不然一次长高很多的行会把整屏先往下甩一截 */
      const cur = new DOMMatrixReadOnly(getComputedStyle(rows).transform).m42 || 0;
      const dpr = window.devicePixelRatio || 1;
      const from = Math.round(Math.min(cur + pushDy, clip.scrollTop) * dpr) / dpr;
      push.current?.cancel();
      push.current = rows.animate(
        [{ transform: `translateY(${from}px)` }, { transform: 'translateY(0px)' }],
        { duration: SOFT.ms, easing: softSteps(from) },
      );
    }
    if (geomOk) {
      if (!corrected) captureAnchor();
      remember();
    }
    updateEdges();
  });

  return {
    clipRef,
    rowsRef,
    rows: virt
      .getVirtualItems()
      .map((v) => ({ key: v.key, index: v.index, top: v.start - view.top })),
    measure: virt.measureElement,
    height,
    far,
    over,
    vers,
    /** 每画一行叫一次：是不是刚来的 */
    isNew(id: string) {
      if (!bornAt.has(id)) bornAt.set(id, commitNo.current);
      return performance.now() - (live.get(id) ?? -Infinity) < NEW_MS;
    },
    onView,
    onRowStep,
    toLatest,
    handlers: { onScroll, ...user.handlers },
    /** 写在终端最外面：「回到最新」也算在里面 */
    focusHandlers: { onFocus, onBlur },
  };
}
