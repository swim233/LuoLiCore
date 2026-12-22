/* 页面这头看着播动态贴纸的 worker：隔一会儿问一次，连着几次没应答就算卡死（纯逻辑，只用定时器）。
   按问过的次数算、不按钟点：页面自己忙、机器休眠时定时器跟着晚到，不会把账一次算到 worker 头上。 */

/** 多久问一次 */
export const PING_EVERY = 1000;
/** 连着这么多次没等到应答就算卡死。机器忙时正常的贴纸一帧也可能要一两秒，留得宽一些 */
export const MAX_MISSES = 5;

/** 一帧超过这么多毫秒算慢。见过的最重的真实贴纸画一帧不到 30 毫秒 */
export const SLOW_FRAME = 500;
/** 最近这么多帧里有这么多帧慢才算画不动：机器忙时偶尔慢一两帧；要连着慢的话，快慢交替的写法永远凑不满 */
export const RECENT_FRAMES = 10;
export const SLOW_FRAMES = 7;

/** 每一帧报它用的毫秒；返回现在算不算画不动。看门狗管不到这种：每帧之间它都应答得了，却一直占着一个核 */
export function slowFrames() {
  const recent: boolean[] = [];
  return (ms: number) => {
    recent.push(ms > SLOW_FRAME);
    if (recent.length > RECENT_FRAMES) recent.shift();
    return recent.filter(Boolean).length >= SLOW_FRAMES;
  };
}

/** watch：一直问着（在播、还没画出第一帧）。idle：停下了，问到一次应答（停下的消息处理过了）就不再问。
    stop：不问，账清零（标签页在后台，定时器和 worker 都可能被系统降速） */
export type WatchMode = 'watch' | 'idle' | 'stop';

export function createWatchdog(ping: (id: number) => void, stuck: () => void) {
  let mode: WatchMode = 'stop';
  let timer: ReturnType<typeof setInterval> | undefined;
  let seq = 0;
  /** 还没应答的那一问；0 是没有 */
  let waiting = 0;
  let misses = 0;
  const send = () => {
    waiting = ++seq;
    ping(waiting);
  };
  const halt = () => {
    clearInterval(timer);
    timer = undefined;
    waiting = 0;
    misses = 0;
  };
  const tick = () => {
    if (!waiting) send();
    else if (++misses >= MAX_MISSES) {
      halt();
      stuck();
    }
  };
  return {
    set(next: WatchMode) {
      if (next === mode) return;
      mode = next;
      if (next === 'stop') return halt();
      // 停下的消息刚发出去：重新问一次，停下之前问的那次应答不算数
      if (next === 'idle') send();
      timer ??= setInterval(tick, PING_EVERY);
    },
    pong(id: number) {
      if (id !== waiting) return;
      waiting = 0;
      misses = 0;
      if (mode === 'idle') halt();
    },
  };
}
