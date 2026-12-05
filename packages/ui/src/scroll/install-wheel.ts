import { motionOn } from '../motion';
import { WHEEL_EVENT, wheelPixels, WheelMotion, wheelRegistry, WheelStream } from '../wheel';
import { zoomOf } from '../zoom';

/* 滚轮缓动挂监听的部分：整个页面只在 document 上挂一份监听（用的地方启动时调一次 installWheel），按滚轮事件的位置找到该滚的竖向滚动区，
   以后新加的竖向滚动区不用单独接。数学（剩下的距离、每帧走多少）在 ../wheel.ts（@luoli/ui/wheel）。
   对外：installWheel({ busy? })。busy 是用的地方给的函数：返回真表示「此刻有大动画在走（形变、让位、拖动副本飞回……）」，
   库在每个滚轮事件上（决定接不接管）、滚动途中的每一帧上（决定还走不走）都调它；不传就是从不忙。
   接管：鼠标滚轮这种整格的滚动。触控板一类的像素级小步、按着 Ctrl/Shift/Alt/Meta 的、关掉动画时、
   busy() 为真时，都不接管，交给浏览器，而且此刻还没走完的滚轮缓动立刻清掉（不要两边抢）；键盘、按下鼠标、触屏也一样。
   大小步混在一起的一串事件（触控板甩动）接不接管只在这一串的第一个事件上定，整串一致（@luoli/ui/wheel 的 WheelStream）。
   找滚动区：从事件的目标往外一层一层找，第一个 overflow-y 是 auto、scroll（或 overlay）而且内容真的超出了的元素；
   找到页面根（html）就用 document.scrollingElement（桌面本身的滚动；页面被锁住时不算：全屏锁滚动时 html 的 overflow-y 是 hidden，
   模态的浮层（对话框）锁的是 body 的 overflow-y：html 是 visible 时视口的 overflow 取 body 的，这两种都看）。
   - 输入框一类（textarea、input、select）自己能滚的，整个交给浏览器；
   - 带 data-native-wheel 的元素里面不接管（待发图片那一排自己把竖滚轮变成横着走）；
   - 横着滚的（代码块、表格、切换条）：overflow-x 是 auto 时，没写的 overflow-y 算出来也是 auto，所以它们过得了「是不是滚动区」这一关；
     靠「内容竖向没有超出 1 像素」才被跳过，滚的就是外面那个竖向的（它们自己设了 contain / none 时例外，见下一条）；
   - 滚到头以后接着滚谁，和浏览器一样：滚动区设了 overscroll-behavior: contain / none（部件的内容区、选会话的菜单）就停在这里，
     没设的（思考内容框）接着滚外面一层；设了 contain / none 的滚动区哪怕内容放得下、没有可滚的，也停在这里（浏览器也是这样，不带着外面走）；
   - 连着滚的一串滚轮事件锁在同一个滚动区（LATCH_MS 内没有新的滚轮事件才重新找）：滚到头的那一瞬间不会突然换成滚外层，
     和浏览器原生「滚到头也不立刻换」的手感一样。
   每个滚动区一个 WheelMotion（登记在 @luoli/ui/wheel 的 wheelRegistry 里，别的代码用 isWheeling、wheelDir、cancelWheel 看它或让它放手）。
   开始往某个方向滚时在滚动区上同步发 WHEEL_EVENT（带 detail.dy），虚拟列表、思考框据此马上不再贴底。 */
const LATCH_MS = 400;
/** 还能往这个方向滚的距离不到这么多 px 算到头了 */
const EDGE = 0.5;
const KEY = '__luoliWheelOff';

const live = new Set<WheelMotion>();
const stream = new WheelStream();
let latch: { el: HTMLElement; t: number } | null = null;
/** 用的地方给的「此刻忙不忙」（installWheel 里设，拆掉时还原） */
let busy: () => boolean = () => false;

const maxOf = (el: HTMLElement) => Math.max(0, el.scrollHeight - el.clientHeight);

function motionFor(el: HTMLElement): WheelMotion {
  const had = wheelRegistry.get(el) as WheelMotion | undefined;
  if (had) return had;
  const m: WheelMotion = new WheelMotion(
    {
      get: () => el.scrollTop,
      set: (v) => {
        el.scrollTop = v;
      },
      max: () => maxOf(el),
      now: () => performance.now(),
      raf: (cb) => requestAnimationFrame(cb),
      caf: (id) => cancelAnimationFrame(id),
    },
    { onIdle: () => live.delete(m), alive: () => motionOn() && !busy() },
  );
  wheelRegistry.set(el, m);
  return m;
}

function capacityOf(el: HTMLElement, dir: 1 | -1) {
  const m = wheelRegistry.get(el) as WheelMotion | undefined;
  if (m) return m.capacity(dir);
  return dir > 0 ? maxOf(el) - el.scrollTop : el.scrollTop;
}

const isControl = (el: Element) => /^(TEXTAREA|INPUT|SELECT)$/.test(el.tagName);

const isScroller = (cs: CSSStyleDeclaration) =>
  cs.overflowY === 'auto' || cs.overflowY === 'scroll' || cs.overflowY === 'overlay';
const overflowsY = (el: Element) => el.scrollHeight - el.clientHeight > 1;
/** 滚到头、或者根本没有可滚的内容时，设了 contain / none 的滚动区把滚轮挡在这里，不往外传 */
const containsOverscroll = (cs: CSSStyleDeclaration) =>
  cs.overscrollBehaviorY === 'contain' || cs.overscrollBehaviorY === 'none';

/** 该滚的滚动区：找到了返回它，交给浏览器（输入框、没有可滚的）返回 null。
    返回的滚动区可能这个方向已经滚不动（contain / none 挡在这里），调用的人要看 capacity。
    导出只为测试（scroll/install-wheel.test.ts 用假的节点和 getComputedStyle 试这些规则），不在 @luoli/ui/scroll 的入口里 */
export function pickScroller(target: Element, dir: 1 | -1, now: number): HTMLElement | null {
  if (target.closest('[data-native-wheel]')) return null;
  if (latch && now - latch.t < LATCH_MS && latch.el.isConnected && latch.el.contains(target))
    return latch.el;
  for (let el: Element | null = target; el; el = el.parentElement) {
    if (el === document.body) continue;
    const cs = getComputedStyle(el);
    if (isControl(el)) {
      if (isScroller(cs) && overflowsY(el)) return null;
      continue;
    }
    if (el === document.documentElement) {
      const root = document.scrollingElement as HTMLElement | null;
      /* 页面被锁住了不算：浏览器把 html 的 overflow 当作视口的，html 是 visible 时取 body 的。
         面板自己锁滚动写在 html 上；Base UI 的模态浮层（对话框）锁的是 body（html 不是滚动容器时锁 body） */
      const viewport =
        cs.overflowY === 'visible' ? getComputedStyle(document.body).overflowY : cs.overflowY;
      if (root && viewport !== 'hidden' && viewport !== 'clip' && maxOf(root) > 1) {
        if (capacityOf(root, dir) > EDGE || containsOverscroll(cs)) return root;
      }
      continue;
    }
    if (!isScroller(cs)) {
      // overflow: hidden 也是滚动容器，设了 contain / none 照样挡住往外传：交给浏览器，它什么也不滚
      if (cs.overflowY === 'hidden' && containsOverscroll(cs)) return null;
      continue;
    }
    if (overflowsY(el) && capacityOf(el as HTMLElement, dir) > EDGE) return el as HTMLElement;
    // 滚到头了，或者内容放得下：设了 contain / none 的停在这里（吞掉，不带着外面走），没设的接着找外面一层
    if (containsOverscroll(cs)) return el as HTMLElement;
  }
  return null;
}

function cancelAll() {
  for (const m of [...live]) m.cancel();
}

function onWheel(e: WheelEvent) {
  if (e.defaultPrevented) return;
  // 没有位移的事件（只带阶段信息）不算，不打断一串，也不清余量
  if (!e.deltaX && !e.deltaY) return;
  const take = stream.decide(e, motionOn() && !busy(), e.timeStamp || performance.now());
  // 浏览器已经在原生滚动、事件取消不掉（比如主线程卡了一下，合成线程先滚了）：让它滚，不要两边一起滚
  if (!take || !e.cancelable) {
    cancelAll();
    return;
  }
  const t = e.target;
  if (!(t instanceof Element)) return;
  const dir = e.deltaY > 0 ? 1 : -1;
  const now = performance.now();
  const el = pickScroller(t, dir, now);
  if (!el) {
    cancelAll();
    return;
  }
  e.preventDefault();
  latch = { el, t: now };
  // 到头了（或者设了 contain / none 的滚动区内容放得下）：这一格吞掉，不攒着，也不带着外面走
  if (capacityOf(el, dir) <= EDGE) return;
  const m = motionFor(el);
  /* 滚轮的距离是视口像素，scrollTop 是滚动区自己的 css 像素：滚动区在 CSS zoom 里时除以它的缩放（wheelPixels 里），走的和原生一样远 */
  const dy = wheelPixels(e, el.clientHeight, zoomOf(el));
  live.add(m);
  m.add(dy);
  el.dispatchEvent(new CustomEvent(WHEEL_EVENT, { detail: { dy } }));
}

export interface InstallWheelOptions {
  /** 此刻有大动画在走就返回真（面板传形变、让位动画、副本飞回的那个判断）；不传就是从不忙 */
  busy?: () => boolean;
}

/** 装上滚轮缓动，返回拆掉的函数。整个页面只装一份（再装一次先拆掉上一次的，热更新也不会装两份） */
export function installWheel(options: InstallWheelOptions = {}): () => void {
  const w = window as unknown as Record<string, (() => void) | undefined>;
  w[KEY]?.();
  busy = options.busy ?? (() => false);
  const opts = { capture: true, passive: true } as const;
  const stop = () => cancelAll();
  document.addEventListener('wheel', onWheel, { capture: true, passive: false });
  for (const ev of ['keydown', 'pointerdown', 'mousedown', 'touchstart'] as const)
    document.addEventListener(ev, stop, opts);
  const off = () => {
    document.removeEventListener('wheel', onWheel, { capture: true });
    for (const ev of ['keydown', 'pointerdown', 'mousedown', 'touchstart'] as const)
      document.removeEventListener(ev, stop, opts);
    cancelAll();
    latch = null;
    stream.reset();
    busy = () => false;
    w[KEY] = undefined;
  };
  w[KEY] = off;
  return off;
}
