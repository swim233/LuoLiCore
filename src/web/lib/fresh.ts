/* 「刚出现」的记账（时间线、对话里新来的气泡、事件那一行放出现动画用）：
   打开（或重新取）时已有的、往上翻取回的更早的消息不放；之后第一次见到的条目是新的，出现动画是 0.35 秒，
   所以从第一次见到起 FRESH_MS 内不管重渲染几次都还算「刚出现」，过了才不算。
   以前只在第一次渲染时算新的，下一次渲染（同时来的会话更新、状态、别的事件都会让列表重渲染，常常在几十毫秒内）就变成不新的，
   库的 data-new 随之撤掉、动画放到一小半被截断。
   这里只记账，纯函数；时间由调用的人给（渲染时 Date.now()），过了 FRESH_MS 才重渲染到的，属性撤掉时动画早放完了 */
export const FRESH_MS = 600;

export interface Fresh {
  /** 这一份账是哪一次打开的（会话和取回的批次）；换了就重新记 */
  key: string | null;
  /** 已经见过、不算新的 */
  known: Set<string>;
  /** 新的条目第一次见到的时刻 */
  since: Map<string, number>;
  /** 打开时最早一条的序号：序号不比它大的（往上翻取回的更早的消息）不算新的 */
  minSeq: number;
}

/** 一次打开：这时已有的条目（ids）都不算新的 */
export function openFresh(key: string | null, ids: Iterable<string>, minSeq: number): Fresh {
  return { key, known: new Set(ids), since: new Map(), minSeq };
}

/** 这个条目现在算不算「刚出现」。newer：它是不是比打开时最早一条新（取回的更早的消息不是）。每次渲染对每个条目调一次 */
export function isFresh(s: Fresh, key: string, newer: boolean, now: number): boolean {
  const t = s.since.get(key);
  if (t !== undefined) return now - t < FRESH_MS;
  if (s.known.has(key) || !newer) {
    s.known.add(key);
    return false;
  }
  s.since.set(key, now);
  return true;
}
