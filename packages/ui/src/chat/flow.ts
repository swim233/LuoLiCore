import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { motionOn } from '../motion';
import { advanceCp, cpLen, DROP_MS, dropMs, Pacer, Rate, Spans } from './typing';
import type { Batch } from './typing';

/* 放字的循环：到达的文字排成队（typing.ts 的 Pacer），每帧放出轮到的字，记下刚出现、还在落下的几批。
   逐字输出的回复（Typed.tsx）和纯文字的逐字显示（FlowText.tsx）共用。
   文字不是接着原来的往后写、或者关了动画时直接放到头 */

/** 开始时刻和这一批的第一个字相差不到这么多的相邻字，包在同一个 span 里。不到一帧（144 Hz 下 6.9 ms）：这几个字本来就在同一帧出现，
 *  落下的起点最多差 8 ms（top 差不到半个像素），看不出来；好处是追赶（间隔缩到 1 ms）、切回标签页时一帧里的 span 少几倍 */
const MERGE_MS = 8;

export interface FlowView {
  /** 已经放出的是全文的前 end 个 UTF-16 单位 */
  end: number;
  /** 刚放出、还在落下的各批 */
  fresh: Batch[];
}

export function useFlow(
  text: string,
  {
    fromStart = false,
    free: freeOf,
    unsettled,
  }: {
    /** 挂上时已经有的字也照节奏放（默认直接显示） */
    fromStart?: boolean;
    /** 末尾同时最多这么几个字没落定：到得快时落下变短、直到直接出现。不写时每个字都落 DROP_MS */
    unsettled?: number;
    /** 全文里不占放字时间的字 */
    free?: (text: string) => Spans;
  } = {},
): { view: FlowView; pacer: Pacer; free: Spans } {
  const ref = useRef<{
    pacer: Pacer;
    /** 最新的全文 */
    text: string;
    end: number;
    batches: Batch[];
    seq: number;
    raf: number;
    free: Spans;
    rate: Rate;
  } | null>(null);
  const instant = !fromStart || !motionOn();
  if (!ref.current) {
    ref.current = {
      pacer: new Pacer(instant ? cpLen(text) : 0),
      text: instant ? text : '',
      end: instant ? text.length : 0,
      batches: [],
      seq: 0,
      raf: 0,
      free: new Spans(),
      rate: new Rate(),
    };
  }
  const r = ref.current;
  const [view, setView] = useState<FlowView>({ end: r.end, fresh: [] });
  const commit = () => setView({ end: r.end, fresh: r.batches });
  const tick = (now: number) => {
    r.raf = 0;
    const before = r.pacer.shown;
    const starts = r.pacer.advance(now, r.free);
    const released = r.pacer.shown - before; // 比 starts 多出来的是不占时间的字
    // 落完的字：和新出现的一起更新（没有新字时等全落完再清，不白白每帧重画）
    const cutoff = now - DROP_MS;
    const alive = r.batches.filter((b) => b.at > now - (b.ms ?? DROP_MS));
    const ms = unsettled ? dropMs(r.rate.per(now), unsettled) : DROP_MS;
    if (released > 0) {
      r.end = advanceCp(r.text, r.end, released);
      for (const t of starts) {
        // 开始时刻早于 DROP_MS 以前的，落下的时间已经过完（切回标签页，一次轮到一大堆）：直接是普通文字，不建 span
        if (t <= cutoff || !ms) continue;
        const last = alive.at(-1);
        if (last && t - last.at < MERGE_MS) alive[alive.length - 1] = { ...last, n: last.n + 1 };
        else alive.push({ id: ++r.seq, n: 1, at: t, ...(ms < DROP_MS && { ms }) });
      }
      r.batches = alive;
      commit();
    } else if (r.batches.length && !alive.length) {
      r.batches = [];
      commit();
    }
    if (r.pacer.pending > 0 || r.batches.length) r.raf = requestAnimationFrame(tick);
  };
  const kick = () => {
    if (r.raf) return;
    r.raf = requestAnimationFrame(tick);
  };

  /* 新到的文字：进队列（关了动画、不是接着往后写的直接放到头） */
  useLayoutEffect(() => {
    const prev = r.text;
    if (text === prev) return;
    r.text = text;
    r.free = freeOf ? freeOf(text) : r.free;
    if (!text.startsWith(prev) || !motionOn()) {
      r.pacer.snap(cpLen(text));
      r.end = text.length;
      r.batches = [];
      commit();
      return;
    }
    const now = performance.now();
    r.rate.add(cpLen(text.slice(prev.length)), now);
    r.pacer.arrive(cpLen(text), now);
    kick();
  }, [text]);

  useEffect(() => {
    if (r.pacer.pending > 0) kick();
    return () => {
      if (r.raf) cancelAnimationFrame(r.raf);
      r.raf = 0;
    };
  }, []);

  return { view, pacer: r.pacer, free: r.free };
}
