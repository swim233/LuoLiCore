/* 动态、视频贴纸的播放（Pic.tsx 用）：缩略图上面盖一层，能播了才换上。
   - 在视野里、标签页在前台、用的项目没叫停时才播；不播时停在当前帧。第一次能播时才取原文件；
   - 动画关掉时只剩缩略图，原文件也不取；
   - 取不到、数据不对、播放库或视频出错：留着缩略图，不再试（重新挂上时才再试）；
   - 动态贴纸一张一个 worker（lottie.worker.ts），个数有上限；卡死的、画得太慢的、用量超了的结束掉，页面刷新前同一个原文件不再开；
     把标签页带崩过的，这个标签页里都不再开（lottie-crash.ts）。
   盖上了的 .ll-pic 带 data-moving。加载时不碰 DOM。 */
import { motionOn, subscribeMotion } from '../motion';
import { createCrashGuard } from './lottie-crash';
import type { FromLottie, ToLottie } from './lottie-msg';
import { createSlots, MAX_STICKERS } from './lottie-slots';
import type { Slot } from './lottie-slots';
import { createTurns } from './lottie-turns';
import { createWatchdog } from './lottie-watchdog';
import type { ChatImage } from './types';

export type PicMotionSource = NonNullable<ChatImage['motion']>;

export type MotionState = 'off' | 'pause' | 'play';

/** 这一张现在该怎样：off 只显示缩略图（不取原文件），pause 停着（还没取过的不取），play 播 */
export function motionState(env: {
  on: boolean;
  inView: boolean;
  pageVisible: boolean;
  held: boolean;
}): MotionState {
  if (!env.on) return 'off';
  return env.inView && env.pageVisible && !env.held ? 'play' : 'pause';
}

interface Player {
  play(on: boolean, pageVisible: boolean): void;
  destroy(): void;
}
/** 播放器开在 host 里；第一帧画好了调 ready，播不了调 fail */
type OpenPlayer = (host: HTMLElement, src: string, ready: () => void, fail: () => void) => Player;

const openVideo: OpenPlayer = (host, src, ready, fail) => {
  const v = document.createElement('video');
  v.muted = true;
  v.loop = true;
  v.playsInline = true;
  v.disablePictureInPicture = true;
  v.preload = 'auto';
  v.addEventListener('playing', ready);
  v.addEventListener('error', fail);
  v.src = src;
  host.append(v);
  return {
    play(on) {
      if (!on) v.pause();
      // 紧接着又停下时 play() 会被打断，不算出错；真放不了的由 error 事件报
      else if (v.paused) v.play().catch(() => {});
    },
    destroy() {
      v.removeEventListener('playing', ready);
      v.removeEventListener('error', fail);
      v.pause();
      v.removeAttribute('src');
      v.load();
      v.remove();
    },
  };
};

/** 让 worker 卡死过、画得太慢、用量超了或画不出第一帧的原文件：再开还是一样，白占一个 worker */
const stuck = new Set<string>();
const take = createTurns();
let guard: ReturnType<typeof createCrashGuard> | undefined;
/** 第一次要开动态贴纸时才建：加载时不碰 DOM */
function crashGuard() {
  if (!guard) {
    const made = createCrashGuard(() => sessionStorage);
    // 从往返缓存回来时标签页可能还藏着，所以照此刻藏没藏着来
    const sync = () => (document.hidden ? made.leave() : made.back());
    document.addEventListener('visibilitychange', sync);
    window.addEventListener('pagehide', made.leave);
    window.addEventListener('pageshow', sync);
    guard = made;
  }
  return guard;
}
/** 这个原文件不再开 */
const barred = (src: string) => stuck.has(src) || crashGuard().crashed(src);
/** 文件还没取到、worker 应答了这么多次：它在等网络，把开播的位置让给下一张 */
const PONGS_PER_TURN = 5;
/** 文件取到以后又应答了这么多次还没画出第一帧：画不出来了（播放库有些出错既不报、也不停） */
const PONGS_WITHOUT_FRAME = 10;
/** 结束掉一个算着的 worker 以后，它占的内存要过几秒才还回来（试过约 5 秒），这之后再开下一张 */
const COOL_DOWN = 10_000;
/** 开了这么久还没画出第一帧的，按可能占着不少内存算 */
const HEAVY_AFTER = 1000;

const openLottie: OpenPlayer = (host, src, ready, fail) => {
  let worker: Worker | null = null;
  /** 记着「这一张正在开」的话，调它划掉 */
  let safe = () => {};
  let openedAt = 0;
  let dog: ReturnType<typeof createWatchdog> | null = null;
  let alive = false;
  let loaded = false;
  let fetched = false;
  let pongs = 0;
  let want = false;
  let visible = true;
  const post = (m: ToLottie, transfer: Transferable[] = []) => worker?.postMessage(m, transfer);
  // 脚本还没跑起来时不问：网慢不是卡死
  const watch = () => {
    if (alive) dog?.set(!visible ? 'stop' : want || !loaded ? 'watch' : 'idle');
  };
  const giveUp = () => {
    stuck.add(src);
    fail();
  };
  const start = () => {
    if (barred(src)) return fail();
    safe = crashGuard().enter(src);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(host.clientWidth * devicePixelRatio);
    canvas.height = Math.round(host.clientHeight * devicePixelRatio);
    host.append(canvas);
    const offscreen = canvas.transferControlToOffscreen();
    openedAt = Date.now();
    /* Vite 只认 new Worker(new URL('…', import.meta.url), …) 这一整句，不能拆成变量或辅助函数。
       第一张要播时才建，播放库打在它那一块里 */
    worker = new Worker(new URL('./lottie.worker.ts', import.meta.url), { type: 'module' });
    dog = createWatchdog((id) => post({ type: 'ping', id }), giveUp);
    worker.onmessage = ({ data: m }: MessageEvent<FromLottie>) => {
      if (m.type === 'pong') {
        dog?.pong(m.id);
        if (loaded) return;
        pongs++;
        if (fetched && pongs >= PONGS_WITHOUT_FRAME) giveUp();
        else if (!fetched && pongs >= PONGS_PER_TURN) done();
        return;
      }
      if (m.type === 'fetched') {
        fetched = true;
        pongs = 0;
        return;
      }
      if (m.type === 'fail') return fail();
      if (m.type === 'slow' || m.type === 'over') return giveUp();
      if (m.type === 'alive') alive = true;
      else {
        loaded = true;
        done();
        ready();
      }
      watch();
    };
    worker.onerror = (e) => {
      e.preventDefault();
      fail();
    };
    // worker 里的相对地址是照它的脚本算的
    post({ type: 'open', src: new URL(src, location.href).href, canvas: offscreen }, [offscreen]);
    if (want) post({ type: 'play', on: true });
  };
  let destroyed = false;
  // 没人排着时 take 当场就调：推后一步，让 done 和返回的播放器先就位
  const done = take(() =>
    queueMicrotask(() => {
      if (!destroyed) start();
    }),
  );
  return {
    play(on, pageVisible) {
      if (on !== want) post({ type: 'play', on });
      want = on;
      visible = pageVisible;
      watch();
    },
    destroy() {
      destroyed = true;
      if (worker && !loaded && Date.now() - openedAt > HEAVY_AFTER) setTimeout(done, COOL_DOWN);
      else done();
      dog?.set('stop');
      worker?.terminate();
      safe();
      host.textContent = '';
    },
  };
};

interface Item {
  box: Element;
  inView: boolean;
  update(): void;
}
const items = new Map<Element, Item>();
let held: (el: Element) => boolean = () => false;
let observer: IntersectionObserver | null = null;
let listening = false;
const slots = createSlots(MAX_STICKERS, () => queueMicrotask(refreshPicMotion));

/** 用的项目叫停的条件变了（和标签页、动画开关变了）时调：每一张重新看一遍该不该播 */
export function refreshPicMotion() {
  for (const item of items.values()) item.update();
}
/** held 返回真的那一张暂时不播（大动画在走、被别的东西整个盖住……），条件变了由用的项目调 refreshPicMotion */
export function installPicMotion(options: { held: (el: Element) => boolean }) {
  held = options.held;
  return () => {
    held = () => false;
  };
}

function watch(item: Item) {
  observer ??= new IntersectionObserver((entries) => {
    for (const e of entries) {
      const it = items.get(e.target);
      if (!it) continue;
      it.inView = e.isIntersecting;
      it.update();
    }
  });
  if (!listening) {
    listening = true;
    document.addEventListener('visibilitychange', refreshPicMotion);
    subscribeMotion(refreshPicMotion);
  }
  items.set(item.box, item);
  observer.observe(item.box);
}

/** 让 box（.ll-pic）里的 host 播 source；返回停下并释放的函数 */
export function attachPicMotion(
  box: HTMLElement,
  host: HTMLElement,
  source: PicMotionSource,
): () => void {
  let player: Player | null = null;
  let slot: Slot | null = null;
  let failed = false;
  const close = () => {
    player?.destroy();
    player = null;
    slot?.free();
    slot = null;
    delete box.dataset.moving;
  };
  const fail = () => {
    failed = true;
    close();
  };
  const item: Item = {
    box,
    inView: false,
    update() {
      // 「不再开」只挡没开着的：开着的那一份照常停、收
      if (failed || (!player && source.kind === 'lottie' && barred(source.src))) return;
      const covered = held(box);
      const state = motionState({
        on: motionOn(),
        inView: item.inView,
        pageVisible: !document.hidden,
        held: covered,
      });
      if (state === 'off') return close();
      // 被盖着的也算看不见：位置让给上面看得见的
      slot?.seen(item.inView && !covered);
      try {
        if (!player && state === 'play') {
          // 位置满了、开着的都看得见：先停在缩略图，有空位了再开
          if (source.kind === 'lottie' && !(slot = slots(close))) return;
          const open = source.kind === 'video' ? openVideo : openLottie;
          player = open(host, source.src, () => (box.dataset.moving = ''), fail);
        }
        player?.play(state === 'play', !document.hidden);
      } catch {
        fail();
      }
    },
  };
  watch(item);
  return () => {
    observer?.unobserve(box);
    items.delete(box);
    close();
  };
}

/** 复制出来的一份页面（形变的内容层）里，画布是空的、视频会从头取：把 src 里各张此刻的画面画进 copy 里对应的画布。
    copy 须是 src 刚复制出来、还没改过结构的；换掉的元素个数不变 */
export function freezePicMotion(src: Element, copy: Element) {
  const from = src.querySelectorAll('.ll-pic-motion');
  const to = copy.querySelectorAll('.ll-pic-motion');
  from.forEach((host, i) => {
    const live = host.querySelector('canvas, video');
    let still = to[i]?.querySelector('canvas, video');
    if (!live || !still) return;
    const size =
      live instanceof HTMLVideoElement
        ? [live.videoWidth, live.videoHeight]
        : [(live as HTMLCanvasElement).width, (live as HTMLCanvasElement).height];
    if (still instanceof HTMLVideoElement) {
      still.removeAttribute('src');
      const canvas = document.createElement('canvas');
      still.replaceWith(canvas);
      still = canvas;
    }
    const canvas = still as HTMLCanvasElement;
    if (!size[0] || !size[1]) return;
    canvas.width = size[0];
    canvas.height = size[1];
    canvas.getContext('2d')?.drawImage(live as HTMLCanvasElement, 0, 0);
  });
}
