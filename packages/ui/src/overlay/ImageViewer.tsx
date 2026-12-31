import { Dialog as BaseDialog } from '@base-ui/react/dialog';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { IconButton } from '../controls/IconButton';
import { SOFT, SPRING_SOFT, settled, softSteps, springStep } from '../easing';
import type { Body } from '../easing';
import { IconChevronLeft, IconChevronRight } from '../icons';
import { motionOn } from '../motion';
import { zoomOf } from '../zoom';
import { Tooltip } from './Tooltip';
import { toast } from './toast';
import { canCopyImage, copyImage } from './viewer/copy-image';
import { useViewerLabels } from './viewer/labels';
import {
  morph,
  restFrame,
  seenOf,
  styleOf,
  thumbFrame,
  toLocalRect,
  usableThumb,
} from './viewer/morph-math';
import type { Rect } from './viewer/morph-math';
import type { ImageViewerProps, ViewerImage } from './viewer/types';
import { ViewerInfo } from './viewer/ViewerInfo';
import {
  canPan,
  clampView,
  fitView,
  limitsOf,
  panBy,
  stepZoom,
  toggleScale,
  wheelFactor,
} from './viewer/zoom-math';
import type { Limits, Pt, Size, View, ZoomGoal } from './viewer/zoom-math';

/* 看图层：整页的一层，压暗页面，图放到放得下的最大。Base UI 的 Dialog 打底（模态：焦点锁在里面、Esc 关、页面滚动锁住；
   不给 container 时画在 <body> 下面，盖住整个面板；给了 container（展示页的舞台）就铺满那个元素、非模态）。
   库不认识消息、文件、服务：一组图（items，每张写好发图的人、时间、文字、尺寸大小、描述、下载地址）和现在看哪张（index）都由用的地方给，类型见 viewer/types.ts。
   - 打开：图从小图（getThumb 给的元素）此刻的位置和大小连续地放大到中间，同一张图在变；暗层和信息淡入。
     关闭（open 变假，由 Esc、点图和信息以外的暗处、「关闭」钮发起，用 onOpenChange(false) 交给用的地方，用的地方再把 open 设成假）：缩回小图此刻的位置，暗层和信息淡出。
     途中列表滚了，每帧跟着小图走；小图被列表的边、浮着的标题挡住的那一段，图也裁掉，不浮到标题上面。
     小图已经不在页面上（滚走、被删、没有面积、一点也没露出来）、或者没有 getThumb 时，打开和关闭都改成淡入淡出。
     做法：一个进度 p（0 在小图、1 在静止），图盒的位置、大小、裁剪（小图是被裁的格子时按 cover 裁，图不变形）、圆角都在小图和静止的样子之间插值（viewer/morph-math.ts）；
     p 由弹簧推着走（和别的位移同一条），中途反向就从此刻的位置和快慢接着走，不跳；暗层、信息、没有小图时的图各淡各的（FADE）；关动画（motionOn() 为假）时直接到位。
     图是 transform 缩放的，所以放大时仍然清楚；量位置都除以 CSS zoom（zoomOf），放在缩放里也对得上；
   - 打开期间原来的小图藏起来（visibility: hidden，关闭动画走完、焦点还回去之前恢复）：图是从它那里「拿起来」的，不是复制一份；图还没加载好时先不藏，免得露出空洞；
   - 放大、拖动（viewer/zoom-math.ts）：滚轮以鼠标所在处为中心缩放（触控板捏合是带 Ctrl 的滚轮，同样处理），连续平滑地逼近目标；双击在适合窗口和原图大小之间切换；
     放大到超出舞台以后按住拖动（手形光标），图的边不能拖进舞台里面；最小是适合窗口，最大是原图的 4 倍，比舞台小的图按原图大小显示；换一张图、舞台大小变了回到适合窗口（舞台变了是平滑过去的）；
     打开的路上描述才取到时，信息那一块变高、舞台变矮：图从此刻画着的地方接着走，不跳（Engine 的 lag）；
   - 翻页：同一组里有几张时，舞台两边的箭头钮、左右方向键、舞台上方「2 / 5」；到头不绕回（那边的箭头变淡、点不动）；只有一张时都不出。旧图往翻过去的那边滑开淡掉，新图从另一边滑进来；
   - 信息：viewer/ViewerInfo.tsx；复制图片钮只在浏览器让写剪贴板图片时出（copyImage 不给时自己判断，给 false 一律不出）；
   - autoFocus 默认真：打开时焦点进看图层，关了回到小图（getThumb 给的元素里第一个能聚焦的，没有就是打开时有焦点的那个元素）；写 false 时焦点哪也不去（展示页的自动演示用）。
   - 关闭的动画是自己走的（不是 CSS 过渡），所以底下的 Dialog 是受控的、不用 Base UI 的 preventUnmountOnClose：open 变假时先走完缩回去的动画，
     走完才把 Dialog 关掉（焦点这时才回到小图），Base UI 没有 CSS 过渡，关了立刻卸载，onOpenChangeComplete 再通知外层卸掉整个看图层；
   - 窗体上写给样式和脚本看的：--ll-vp、--ll-vi（0 到 1，暗层、信息的透明度）、data-busy（形变在走时有）、data-drag（正在拖）。
   入口加载时不碰 DOM。样子见 viewer.css。 */

/** 各淡多久（毫秒）：打开、关闭 */
const FADE = { dim: [260, 240], info: [260, 120], pic: [260, 200] } as const;
type Fade = keyof typeof FADE;
const FADES = Object.keys(FADE) as Fade[];
/** 翻页：滑多远（像素），旧图走多久（毫秒） */
const TURN_PX = 60;
const TURN_MS = 160;
/** 滚轮缩放逼近目标的时间常数、双击的、舞台变了回适合窗口的（毫秒，越小越快） */
const TAU_WHEEL = 55;
const TAU_TOGGLE = 85;
const TAU_FIT = 90;
/** 图的大小不知道、等加载的最长时间（毫秒），超过就淡入 */
const STALL_MS = 400;

/** 此刻要显示的一张图的几何和状态，放在 ref 里：每帧改，不走 React 的渲染 */
interface Engine {
  body: Body;
  lit: Record<Fade, number>;
  target: 0 | 1;
  /** 刚翻过来的图从哪边进来，画出来的那一刻开始滑 */
  turn: -1 | 0 | 1;
  raf: number;
  last: number;
  started: boolean;
  nat: Size | null;
  view: View | null;
  goal: (ZoomGoal & { tau: number }) | null;
  limits: Limits | null;
  /** 图元素自己的大小（适合窗口时的大小），缩放是图盒宽除以它 */
  base: Size;
  stage: Size;
  stageRect: Rect;
  /** 舞台因为下面的信息变高、变矮而挪了：画图用的舞台和真的差多少，很快收成 0 */
  lag: Rect | null;
  rootSize: Size;
  origin: Pt;
  zoom: number;
  /** seen 是小图露得出来的范围：外面几层滚动区的交，去掉窗格上下浮着的 */
  thumb: { el: HTMLElement; rect: Rect; radius: number; seen: Rect } | null;
  /** 小图所在的列表滚了，下一帧重新量它在哪 */
  scrolled: boolean;
  hidden: { el: HTMLElement; was: string } | null;
  /** 当前这张图的 key，和已经加载好的那张的 key：相等才算加载好（换了图不用重置） */
  key: string | undefined;
  loadedKey: string | null;
  drag: { x: number; y: number } | null;
  down: EventTarget | null;
  /** 最近一次抬起落在哪个元素上（点暗处关闭要按下和抬起都在暗处） */
  up: EventTarget | null;
  done: (() => void) | null;
}

const FOCUSABLE = 'button, a[href], [tabindex]:not([tabindex="-1"])';
const focusOf = (el: HTMLElement | null): HTMLElement | null =>
  !el ? null : el.matches(FOCUSABLE) ? el : el.querySelector<HTMLElement>(FOCUSABLE);

const sizeOf = (it: ViewerImage | undefined): Size | null =>
  it?.width && it.height ? { w: it.width, h: it.height } : null;

function Viewer({
  open,
  onOpenChange,
  items,
  index,
  onIndexChange,
  getThumb,
  copyImage: copyProp,
  container,
  autoFocus = true,
  labels,
  onClosed,
}: ImageViewerProps & { onClosed: () => void }) {
  const L = useViewerLabels(labels);
  const item: ViewerImage | undefined = items[index];
  const [dlg, setDlg] = useState(true);
  const [popup, setPopup] = useState<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(
    typeof document === 'undefined' ? null : (document.activeElement as HTMLElement | null),
  );
  const [loadedNat, setLoadedNat] = useState<{ src: string; size: Size } | null>(null);
  const [lost, setLost] = useState<string | null>(null);
  const nat = (loadedNat && loadedNat.src === item?.src ? loadedNat.size : null) ?? sizeOf(item);
  const isLost = !!item && lost === item.src;
  const canCopy = copyProp === false ? false : copyProp === true || canCopyImage();

  const E = useRef<Engine>({
    body: { p: 0, v: 0 },
    lit: { dim: 0, info: 0, pic: 0 },
    target: 1,
    turn: 0,
    raf: 0,
    last: 0,
    started: false,
    nat: null,
    view: null,
    goal: null,
    limits: null,
    base: { w: 0, h: 0 },
    stage: { w: 0, h: 0 },
    stageRect: { x: 0, y: 0, w: 0, h: 0 },
    lag: null,
    rootSize: { w: 0, h: 0 },
    origin: { x: 0, y: 0 },
    zoom: 1,
    thumb: null,
    scrolled: false,
    hidden: null,
    key: undefined,
    loadedKey: null,
    drag: null,
    down: null,
    up: null,
    done: null,
  }).current;
  /* 回调里要读最新的 props：放在 ref 里，事件处理函数、定时的东西都不用重新挂 */
  const latest = useRef({ items, index, getThumb, onOpenChange, onIndexChange, open, autoFocus });
  latest.current = { items, index, getThumb, onOpenChange, onIndexChange, open, autoFocus };
  E.nat = isLost ? null : nat;
  E.key = item?.key;

  /* ---------- 量 ---------- */
  const measure = useCallback(() => {
    const root = popup;
    const stage = stageRef.current;
    if (!root || !stage) return false;
    const z = zoomOf(root);
    const rr = root.getBoundingClientRect();
    E.zoom = z;
    E.origin = { x: rr.left, y: rr.top };
    E.rootSize = { w: rr.width / z, h: rr.height / z };
    E.stageRect = toLocalRect(stage.getBoundingClientRect(), E.origin, z);
    E.stage = { w: E.stageRect.w, h: E.stageRect.h };
    return true;
  }, [popup, E]);

  /* ---------- 画一帧 ---------- */
  const render = useCallback(() => {
    const root = popup;
    const box = boxRef.current;
    if (!root || !box) return;
    const e = E.body.p;
    root.style.setProperty('--ll-vp', String(E.lit.dim));
    root.style.setProperty('--ll-vi', String(E.lit.info));
    const busy = e !== 1 || E.target < 1;
    if (busy) root.setAttribute('data-busy', '');
    else root.removeAttribute('data-busy');
    if (!E.nat || !E.view || !E.limits || E.loadedKey !== E.key) {
      box.style.opacity = '0';
      return;
    }
    const { view, stageRect: at, lag } = E;
    const rest = lag
      ? restFrame(
          E.nat,
          { ...view, cx: view.cx + lag.w / 2, cy: view.cy + lag.h / 2 },
          { x: at.x + lag.x, y: at.y + lag.y, w: at.w + lag.w, h: at.h + lag.h },
        )
      : restFrame(E.nat, view, at);
    const t = E.thumb;
    const f = t ? morph(thumbFrame(t.rect, t.radius, E.nat, t.seen), rest, e) : rest;
    const s = styleOf(f, E.base);
    box.style.transform = s.transform;
    box.style.clipPath = s.clipPath;
    box.style.opacity = E.thumb ? '1' : String(E.lit.pic);
    if (E.turn) {
      if (motionOn()) {
        const x = `${E.turn * TURN_PX}px`;
        box.animate([{ opacity: 0 }, {}], { duration: SOFT.ms, easing: SOFT.css });
        box.animate([{ translate: x }, {}], { duration: SOFT.ms, easing: softSteps(TURN_PX) });
      }
      E.turn = 0;
    }
    if (canPan(E.view, E.nat, E.stage)) box.setAttribute('data-pan', '');
    else box.removeAttribute('data-pan');
  }, [popup, E]);

  /* ---------- 小图：量位置、藏起来、还回来 ---------- */
  const restoreThumb = useCallback(() => {
    if (!E.hidden) return;
    E.hidden.el.style.visibility = E.hidden.was;
    E.hidden = null;
  }, [E]);
  const captureThumb = useCallback(() => {
    const { getThumb: get, index: i } = latest.current;
    const el = get?.(i) ?? null;
    E.thumb = null;
    if (!el || !el.isConnected || !E.nat) return;
    const rect = toLocalRect(el.getBoundingClientRect(), E.origin, E.zoom);
    let seen: Rect = { x: 0, y: 0, w: E.rootSize.w, h: E.rootSize.h };
    for (let q = el.parentElement; q; q = q.parentElement) {
      const cs = getComputedStyle(q);
      if (cs.overflowY === 'visible') continue;
      const r = toLocalRect(q.getBoundingClientRect(), E.origin, E.zoom);
      if (q.matches('.ll-pane-sc, [data-under-head]')) {
        const top = parseFloat(cs.getPropertyValue('--ll-pane-ht')) || 0;
        r.y += top;
        r.h -= top + (parseFloat(cs.getPropertyValue('--ll-pane-hb')) || 0);
      }
      seen = seenOf(r, seen);
    }
    if (!usableThumb(rect, seen)) return;
    const radius = (parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0) / E.zoom;
    E.thumb = { el, rect, radius, seen };
  }, [E]);
  /* 途中列表滚了（来了新消息也是滚）：小图此刻在哪。滚得太远被长列表拿掉了的，停在刚好看不见的地方 */
  const followThumb = useCallback(() => {
    const t = E.thumb;
    E.scrolled = false;
    if (!t) return;
    if (t.el.isConnected) {
      t.rect = toLocalRect(t.el.getBoundingClientRect(), E.origin, E.zoom);
      return;
    }
    const up = t.rect.y + t.rect.h / 2 < t.seen.y + t.seen.h / 2;
    t.rect = { ...t.rect, y: up ? t.seen.y - t.rect.h : t.seen.y + t.seen.h };
  }, [E]);
  /* 小图只在图加载好、画出来以后才藏（免得露出空洞）；换了一张图，前一张的小图还回来 */
  const syncHidden = useCallback(() => {
    const { getThumb: get, index: i } = latest.current;
    const el = E.loadedKey !== null && E.loadedKey === E.key ? (get?.(i) ?? null) : null;
    if (E.hidden && E.hidden.el !== el) restoreThumb();
    if (el && el.isConnected && !E.hidden) {
      E.hidden = { el, was: el.style.visibility };
      el.style.visibility = 'hidden';
    }
  }, [E, restoreThumb]);

  /* ---------- 动画循环 ---------- */
  const schedule = useCallback(() => {
    if (E.raf) return;
    const there = () => settled(E.body, E.target) && FADES.every((k) => E.lit[k] === E.target);
    E.last = performance.now();
    const tick = (now: number) => {
      E.raf = 0;
      const dt = Math.min(48, Math.max(0, now - E.last));
      E.last = now;
      let again = false;
      let arrived = false;
      if (!there()) {
        if (E.scrolled) followThumb();
        springStep(E.body, E.target, dt / 1000, SPRING_SOFT);
        for (const k of FADES) {
          const step = dt / FADE[k][E.target ? 0 : 1];
          E.lit[k] = Math.min(1, Math.max(0, E.lit[k] + (E.target ? step : -step)));
        }
        if (there()) arrived = true;
        else again = true;
      }
      if (E.lag) {
        const k = Math.exp(-dt / TAU_FIT);
        const { x, y, w, h } = E.lag;
        const off = { x: x * k, y: y * k, w: w * k, h: h * k };
        E.lag = Object.values(off).some((v) => Math.abs(v) > 0.2) ? off : null;
        again = true;
      }
      if (E.goal && E.view && E.limits && E.nat) {
        const r = stepZoom(E.view, E.goal, dt, E.goal.tau, E.limits, E.nat, E.stage);
        E.view = r.view;
        if (r.done) E.goal = null;
        else again = true;
      }
      render();
      if (again) E.raf = requestAnimationFrame(tick);
      if (arrived) {
        const d = E.done;
        E.done = null;
        d?.();
      }
    };
    E.raf = requestAnimationFrame(tick);
  }, [E, render, followThumb]);

  useEffect(() => {
    const mark = (e: Event) => {
      if (E.thumb && (e.target as Node).contains(E.thumb.el)) E.scrolled = true;
    };
    document.addEventListener('scroll', mark, { capture: true, passive: true });
    return () => document.removeEventListener('scroll', mark, { capture: true });
  }, [E]);

  /** 往 target（1 打开、0 关闭）走；关动画时直接到位 */
  const run = useCallback(
    (target: 0 | 1, done?: () => void) => {
      E.target = target;
      E.done = done ?? null;
      if (!motionOn()) {
        E.body = { p: target, v: 0 };
        for (const k of FADES) E.lit[k] = target;
        render();
        E.done = null;
        done?.();
        return;
      }
      schedule();
    },
    [E, render, schedule],
  );

  /* ---------- 排版：舞台大小变了、换了图 ---------- */
  const relayout = useCallback(
    (initial: boolean) => {
      const { stageRect: was, rootSize: root } = E;
      if (!measure()) return;
      const box = boxRef.current;
      if (!E.nat || !box) {
        E.limits = null;
        E.view = null;
        render();
        return;
      }
      const dpr = (typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1) * E.zoom;
      E.limits = limitsOf(E.nat, E.stage, dpr);
      E.base = { w: E.nat.w * E.limits.fit, h: E.nat.h * E.limits.fit };
      box.style.width = `${E.base.w}px`;
      box.style.height = `${E.base.h}px`;
      const fit = fitView(E.limits, E.stage);
      if (initial || !E.view || !motionOn()) {
        E.view = fit;
        E.goal = null;
        E.lag = null;
      } else {
        // 舞台变了：平滑地回到适合窗口（当前的位置先夹进新的范围，再逼近）
        const now = E.stageRect;
        if (root.w === E.rootSize.w && root.h === E.rootSize.h) {
          const old = E.lag ?? { x: 0, y: 0, w: 0, h: 0 };
          E.lag = {
            x: was.x + old.x - now.x,
            y: was.y + old.y - now.y,
            w: was.w + old.w - now.w,
            h: was.h + old.h - now.h,
          };
          E.view.cx += (now.w - was.w) / 2;
          E.view.cy += (now.h - was.h) / 2;
        }
        E.view = clampView(E.view, E.nat, E.stage);
        E.goal = { scale: fit.scale, cx: fit.cx, cy: fit.cy, tau: TAU_FIT };
        schedule();
      }
      render();
    },
    [E, measure, render, schedule],
  );

  /* 换了图、图的大小知道了、图加载好了、看图层刚挂上：排版（回到适合窗口），小图藏起来，画一帧。
     头一次还要摆好小图那一头的画面再开始走；图的大小还不知道（用的地方没给 width、height，图也没加载好）时先不走，
     等加载好；等了 STALL_MS 还没有就当没有小图，淡入。 */
  const key = item?.key;
  useLayoutEffect(() => {
    if (!popup) return;
    relayout(true);
    if (!E.started && (E.nat || isLost)) {
      E.started = true;
      captureThumb();
      run(latest.current.open ? 1 : 0);
    }
    syncHidden();
    render();
  }, [popup, key, nat?.w, nat?.h, isLost, loadedNat]);
  useEffect(() => {
    if (!popup || E.started) return;
    const t = setTimeout(() => {
      if (E.started) return;
      E.started = true;
      E.thumb = null;
      run(latest.current.open ? 1 : 0);
    }, STALL_MS);
    return () => clearTimeout(t);
  }, [popup]);

  /* 开、关：open 变了。关：重新量小图此刻的位置，缩回去，走完把小图还回来、关掉底下的 Dialog（焦点回到小图）、再卸掉整个看图层 */
  const prevOpen = useRef(open);
  useLayoutEffect(() => {
    if (prevOpen.current === open) return;
    prevOpen.current = open;
    if (!popup || !E.started) return;
    if (open) {
      setDlg(true);
      run(1);
      return;
    }
    measure();
    captureThumb();
    run(0, () => {
      restoreThumb();
      setDlg(false);
    });
  }, [open]);

  /* 舞台、整层大小变了：重新量、回到适合窗口（头一次回调是刚开始观察，不动） */
  useEffect(() => {
    const stage = stageRef.current;
    if (!popup || !stage) return;
    let first = true;
    const ro = new ResizeObserver(() => {
      if (first) {
        first = false;
        return;
      }
      relayout(false);
    });
    ro.observe(stage);
    ro.observe(popup);
    return () => ro.disconnect();
  }, [popup, relayout]);

  /* 卸掉：停动画、还回小图 */
  useEffect(
    () => () => {
      cancelAnimationFrame(E.raf);
      E.raf = 0;
      restoreThumb();
    },
    [E, restoreThumb],
  );

  /* 邻近的两张先加载好 */
  useEffect(() => {
    for (const d of [-1, 1]) {
      const it = items[index + d];
      if (it) {
        const im = new Image();
        im.src = it.src;
      }
    }
  }, [items, index]);

  /* ---------- 滚轮、拖动、双击 ---------- */
  const stagePoint = (clientX: number, clientY: number): Pt => {
    measure();
    return {
      x: (clientX - E.origin.x) / E.zoom - E.stageRect.x,
      y: (clientY - E.origin.y) / E.zoom - E.stageRect.y,
    };
  };
  const zoomTo = (scale: number, at: Pt, tau: number) => {
    if (!E.view || !E.limits || !E.nat || E.target !== 1) return;
    if (!motionOn()) {
      E.goal = null;
      E.view = { ...E.view };
      const z = stepZoom(E.view, { scale, anchor: at }, 1e6, 1, E.limits, E.nat, E.stage);
      E.view = z.view;
      render();
      return;
    }
    /* 还在走的同一个锚点（光标没动）的连续滚轮：出发的视图沿用最先那一下的，路上的位置才始终从同一处算起，光标下的点不会越滚越偏 */
    const prev = E.goal;
    const same =
      prev?.anchor !== undefined &&
      prev.from !== undefined &&
      Math.hypot(prev.anchor.x - at.x, prev.anchor.y - at.y) < 1.5;
    E.goal = { scale, anchor: at, from: same ? prev.from : { ...E.view }, tau };
    schedule();
  };
  /* 滚轮：非被动的原生监听（React 的 onWheel 是被动的，拦不住页面缩放和滚动）。信息那一块里的滚轮交给它自己滚 */
  useEffect(() => {
    if (!popup) return;
    const onWheel = (e: WheelEvent) => {
      if (e.target instanceof Element && e.target.closest('.ll-viewer-info')) return;
      e.preventDefault();
      if (!E.view || !E.limits) return;
      const base = E.goal?.scale ?? E.view.scale;
      zoomTo(
        base * wheelFactor(e.deltaY, e.deltaMode, e.ctrlKey),
        stagePoint(e.clientX, e.clientY),
        TAU_WHEEL,
      );
    };
    popup.addEventListener('wheel', onWheel, { passive: false });
    return () => popup.removeEventListener('wheel', onWheel);
  }, [popup]);

  const onBoxDoubleClick = (e: React.MouseEvent) => {
    if (!E.view || !E.limits) return;
    const cur = E.goal?.scale ?? E.view.scale;
    zoomTo(toggleScale(cur, E.limits), stagePoint(e.clientX, e.clientY), TAU_TOGGLE);
  };
  const onBoxPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !E.view || !E.nat || !canPan(E.view, E.nat, E.stage)) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    E.drag = { x: e.clientX, y: e.clientY };
    E.goal = null;
    popup?.setAttribute('data-drag', '');
  };
  const onBoxPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!E.drag || !E.view || !E.nat) return;
    const dx = (e.clientX - E.drag.x) / E.zoom;
    const dy = (e.clientY - E.drag.y) / E.zoom;
    E.drag = { x: e.clientX, y: e.clientY };
    E.view = panBy(E.view, dx, dy, E.nat, E.stage);
    render();
  };
  const endDrag = () => {
    E.drag = null;
    popup?.removeAttribute('data-drag');
  };

  /* ---------- 键盘、点暗处 ---------- */
  const go = (d: -1 | 1) => {
    if (!latest.current.open) return;
    const next = index + d;
    if (next < 0 || next >= items.length) return;
    /* 文字、描述那一块随图重建，里面的「展开」钮也可能在下一张上没有：焦点在那里时先挪回弹出层，不然丢到 body，方向键就没人接了 */
    if (document.activeElement?.closest('.ll-viewer-secs'))
      popupRef.current?.focus({ preventScroll: true });
    slideOut(d);
    E.turn = d;
    onIndexChange(next);
  };
  /* 旧图留一份，从此刻的样子滑开淡掉 */
  const slideOut = (d: -1 | 1) => {
    const box = boxRef.current;
    if (!box || !motionOn()) return;
    const { opacity, translate } = getComputedStyle(box);
    const old = box.cloneNode(true) as HTMLElement;
    old.querySelector('img')!.decoding = 'sync';
    box.after(old);
    old.animate(
      [
        { opacity, translate },
        { opacity: 0, translate: `${-d * TURN_PX}px` },
      ],
      { duration: TURN_MS, fill: 'forwards' },
    ).onfinish = () => old.remove();
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      go(-1);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      go(1);
    }
  };
  const isDismiss = (t: EventTarget | null) =>
    t instanceof Element && (t === popup || t.hasAttribute('data-dismiss'));
  const onClick = () => {
    /* 按下和抬起都落在「图和信息以外的暗处」才算（拖动图、选信息里的字拖到暗处，不关；暗处按下、在图上抬起也不关）。
       不看 click 的目标：按下和抬起不在同一个元素上时，浏览器把 click 派给它们的共同祖先（窗体自己），看着像暗处 */
    if (isDismiss(E.down) && isDismiss(E.up)) onOpenChange(false);
    E.down = null;
    E.up = null;
  };

  const total = items.length;
  const finalFocus = useCallback(() => {
    if (!latest.current.autoFocus) return false;
    const { getThumb: get, index: i } = latest.current;
    return focusOf(get?.(i) ?? null) ?? focusOf(opener.current) ?? true;
  }, []);
  const popupRef = useRef<HTMLDivElement | null>(null);
  const setPopupRef = useCallback((el: HTMLDivElement | null) => {
    popupRef.current = el;
    setPopup(el);
  }, []);

  if (!item) return null;
  return (
    <BaseDialog.Root
      open={dlg}
      modal={container ? false : true}
      disablePointerDismissal
      onOpenChange={(next) => {
        if (!next) onOpenChange(false);
      }}
      onOpenChangeComplete={(o) => {
        if (!o) onClosed();
      }}
    >
      <BaseDialog.Portal container={container} className="ll-viewer-portal">
        <BaseDialog.Popup
          ref={setPopupRef}
          className="ll-viewer"
          data-contained={container ? '' : undefined}
          data-native-wheel=""
          aria-label={L.dialog}
          initialFocus={autoFocus ? popupRef : false}
          finalFocus={autoFocus ? finalFocus : false}
          onKeyDown={onKeyDown}
          onPointerDown={(e) => {
            E.down = e.target;
            E.up = null;
          }}
          onPointerUpCapture={(e) => {
            E.up = e.target;
          }}
          onClick={onClick}
        >
          <div className="ll-viewer-dim" data-dismiss="" />
          <div
            className="ll-viewer-box"
            ref={boxRef}
            onDoubleClick={onBoxDoubleClick}
            onPointerDown={onBoxPointerDown}
            onPointerMove={onBoxPointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
          >
            {!isLost && (
              <img
                key={item.key}
                src={item.src}
                alt=""
                draggable={false}
                ref={(el) => {
                  if (el && el.complete && el.naturalWidth > 0 && E.loadedKey !== item.key) {
                    E.loadedKey = item.key;
                    setLoadedNat({
                      src: item.src,
                      size: { w: el.naturalWidth, h: el.naturalHeight },
                    });
                  }
                }}
                onLoad={(e) => {
                  E.loadedKey = item.key;
                  const el = e.currentTarget;
                  setLoadedNat({
                    src: item.src,
                    size: { w: el.naturalWidth, h: el.naturalHeight },
                  });
                }}
                onError={() => setLost(item.src)}
              />
            )}
          </div>
          <div className="ll-viewer-main">
            <div className="ll-viewer-stage" ref={stageRef} data-dismiss="">
              {isLost && <div className="ll-viewer-lost">{L.imageLost}</div>}
              {total > 1 && (
                <>
                  <Tooltip content={L.prev} side="right" container={container}>
                    <IconButton
                      className="ll-viewer-nav"
                      data-dir="prev"
                      size="lg"
                      aria-label={L.prev}
                      aria-disabled={index <= 0 ? true : undefined}
                      onClick={() => go(-1)}
                    >
                      <IconChevronLeft />
                    </IconButton>
                  </Tooltip>
                  <Tooltip content={L.next} side="left" container={container}>
                    <IconButton
                      className="ll-viewer-nav"
                      data-dir="next"
                      size="lg"
                      aria-label={L.next}
                      aria-disabled={index >= total - 1 ? true : undefined}
                      onClick={() => go(1)}
                    >
                      <IconChevronRight />
                    </IconButton>
                  </Tooltip>
                  <span className="ll-viewer-count" aria-live="polite">
                    {L.counter(index + 1, total)}
                  </span>
                </>
              )}
            </div>
            <ViewerInfo
              item={item}
              L={L}
              canCopy={canCopy && !isLost}
              container={container}
              onClose={() => onOpenChange(false)}
              onCopy={() =>
                void copyImage(item.src).then((ok) =>
                  ok ? toast(L.copied) : toast(L.copyFailed, { tone: 'danger' }),
                )
              }
            />
          </div>
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}

export function ImageViewer(props: ImageViewerProps) {
  /* 内层只在开着（和关闭动画走完之前）挂着；关的时候用的地方已经把 items 清掉也要能走完动画：用开着时最后一份 */
  const [alive, setAlive] = useState(props.open);
  const last = useRef(props);
  if (props.open) {
    last.current = props;
    if (!alive) setAlive(true);
  }
  const shown = props.open || alive;
  const onClosed = useCallback(() => setAlive(false), []);
  const live = props.open ? props : last.current;
  if (!shown) return null;
  return (
    <Viewer
      {...live}
      open={props.open}
      onOpenChange={props.onOpenChange}
      onIndexChange={props.onIndexChange}
      onClosed={onClosed}
    />
  );
}
