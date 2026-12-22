import { createContext, useContext, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { motionOn } from '@luoli/ui/motion';
import { SLOW } from '../../../lib/debug';
import { timeline } from './cues';
import type { Cue, Timeline, Upd } from './cues';
import { Tw } from './tween';

/* 数据统计入场和更新动画的引擎（补间 Tw 见 tween.ts，时间表见 cues.ts）。
   - Clock：一个窗口（桌面卡片或全屏）一份。管「入场开始了没有、从哪一刻起」和逐帧的重渲染：所有 Tw 在同一帧里按同一个钟读值。
     没有在走的 Tw 时不排下一帧（keepUntil 记着最晚的结束时刻）。
   - 部件里用 useAnim() 拿到钟（并订阅它：每一帧、开始入场时都重渲染），用 useTw、useTws 管一个、一串 Tw。 */

/** 一个窗口里的钟。started 之前所有 Tw 是 pre；begin() 以后各自按 t0 加自己的延迟起走 */
export class Clock {
  epoch = 0;
  started = false;
  /** 入场开始的时刻（performance.now 的时间轴） */
  t0 = 0;
  readonly tl: Timeline;
  private ver = 0;
  private until = 0;
  private raf = 0;
  private subs = new Set<() => void>();
  /** 动画关着：一律直接到位。每次读都看开关，开着页面拨了开关马上生效 */
  get instant() {
    return !motionOn();
  }
  constructor(readonly surface: 'card' | 'full') {
    this.tl = timeline(surface, SLOW);
  }
  subscribe = (fn: () => void) => {
    this.subs.add(fn);
    return () => {
      this.subs.delete(fn);
    };
  };
  snapshot = () => this.ver;
  private emit() {
    this.ver++;
    this.subs.forEach((f) => f());
  }
  /** 入场开始 */
  begin() {
    this.started = true;
    this.t0 = performance.now();
    this.epoch++;
    this.emit();
  }
  /** 回到入场之前（数据没了、要重新来） */
  reset() {
    if (!this.started) return;
    this.started = false;
    this.epoch++;
    this.emit();
  }
  /** 到 t 为止每一帧都要重渲染 */
  keepUntil(t: number) {
    if (t > this.until) this.until = t;
    if (!this.raf && performance.now() < this.until) this.raf = requestAnimationFrame(this.tick);
  }
  private tick = () => {
    this.raf = 0;
    this.emit();
    if (performance.now() < this.until) this.raf = requestAnimationFrame(this.tick);
  };
  dispose() {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.subs.clear();
  }
}

export const AnimCtx = createContext<Clock | null>(null);

/** 拿到本窗口的钟，并订阅它（每一帧、开始入场时重渲染） */
export function useAnim(): Clock {
  const clock = useContext(AnimCtx);
  if (!clock) throw new Error('数据统计的动画：缺 AnimCtx');
  useSyncExternalStore(clock.subscribe, clock.snapshot);
  return clock;
}

/** 管一个 Tw：每次渲染校准一下，让钟记着它走到几时。返回它和这一刻的值。
    enter：挂上时入场已经开始过的话，从 0 走一遍（见 Tw.enter）；jump：挂上时直接到位（见 Tw.jump） */
export function useTw(
  clock: Clock,
  target: number,
  cue: Cue,
  upd: Upd,
  enter = false,
  jump = false,
) {
  const ref = useRef<Tw>(null);
  const now = performance.now();
  if (!ref.current) {
    ref.current = new Tw();
    if (enter) ref.current.enter(clock, target, cue, now);
    else if (jump) ref.current.jump(clock, target, now);
  }
  const tw = ref.current;
  tw.sync(clock, target, cue, upd, now);
  useLayoutEffect(() => {
    clock.keepUntil(tw.end());
  });
  return { tw, v: tw.value(now), now };
}

/** 一串 Tw（图里每一根一个）：targets 的长度可以变。resetKey 变了（卡片里每小时画几根换了，每一项的意思都变了）：
    入场开始以后各项直接到位，不走动画。enter 同 useTw，只管挂上那一次的各项 */
export function useTws(
  clock: Clock,
  targets: readonly number[],
  cueOf: (i: number) => Cue,
  upd: Upd,
  resetKey: unknown = 0,
  enter = false,
): { tws: Tw[]; vs: number[]; now: number } {
  const ref = useRef<Tw[]>(null);
  const keyRef = useRef(resetKey);
  const now = performance.now();
  const fresh = !ref.current;
  ref.current ??= [];
  const tws = ref.current;
  while (tws.length < targets.length) tws.push(new Tw());
  if (fresh && enter) targets.forEach((t, i) => tws[i].enter(clock, t, cueOf(i), now));
  const reset = keyRef.current !== resetKey;
  keyRef.current = resetKey;
  const vs = targets.map((t, i) => {
    if (reset) tws[i].jump(clock, t, now);
    tws[i].sync(clock, t, cueOf(i), upd, now);
    return tws[i].value(now);
  });
  useLayoutEffect(() => {
    for (const tw of tws) clock.keepUntil(tw.end());
  });
  return { tws, vs, now };
}
