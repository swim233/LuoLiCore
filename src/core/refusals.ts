import type { ModelSource, SourceList } from './sources.js';

// 一个会话里，各家模型来源连着几次回复因为内容过滤拒收了它。到两次就说明不是碰巧：这个会话的回复、整理记忆、摘要都把它排到
// 后面，写完一次回复以后不用它、把上下文压缩掉（见 segments.ts），做完从零数起，又从它用起。
//
// 只数回复；整理记忆、摘要、图片描述这些被拒收只换来源。只记在内存里，重启以后从零数起。只有一家来源时不数。

/** 连着拒收这么多次就算 */
const enough = 2;

export type Refusals = ReturnType<typeof createRefusals>;

export function createRefusals() {
  // 按来源的 id。seq 是最近一次拒收的那次回复的序号
  const counts = new Map<string, { times: number; seq: number }>();
  // 从零数起以后，只数看着这个序号起的段、或者更新的段的回复：还看着旧的一段的，拒收的是已经压缩掉的内容。一个是全部来源的，
  // 一个是只清了几家时各家的
  let allSince = 0;
  const since = new Map<string, number>();

  const refusing = (id: string) => (counts.get(id)?.times ?? 0) >= enough;

  return {
    /**
     * 一次回复结束了，不管成没成。refusedBy 是因为内容过滤拒收了它的各家，finishedBy 是说完了它的那一家（失败、被中止、以内容
     * 过滤结束的没有）；startSeq 是它看的那一段从哪里起，seq 是它自己的序号
     */
    replied({
      sources,
      refusedBy,
      finishedBy,
      startSeq,
      seq,
    }: {
      sources: readonly ModelSource[];
      refusedBy: readonly ModelSource[];
      finishedBy: ModelSource | undefined;
      startSeq: number;
      seq: number;
    }): void {
      if (sources.length === 1) {
        counts.clear();
        return;
      }
      for (const id of new Set(refusedBy.map((source) => source.id))) {
        if (startSeq < Math.max(allSince, since.get(id) ?? 0)) continue;
        counts.set(id, { times: (counts.get(id)?.times ?? 0) + 1, seq });
      }
      if (finishedBy) counts.delete(finishedBy.id);
    },

    /** 名单里连着拒收的排到没事的后面、暂停着的前面，别的先后不变。没有这样的时原样返回 */
    defer(list: SourceList): SourceList {
      const { sources } = list;
      const isDeferred = ({ id, paused }: ModelSource) => !paused && refusing(id);
      const deferred = sources.filter(isDeferred);
      if (sources.length === 1 || deferred.length === 0) return list;
      const [first, ...rest] = [
        ...sources.filter((source) => !source.paused && !isDeferred(source)),
        ...deferred,
        ...sources.filter(({ paused }) => paused),
      ];
      return {
        ...list,
        sources: [first!, ...rest],
        deferred: new Set(deferred.map(({ id }) => id)),
      };
    },

    /**
     * finishedBy 说完了一次回复，要不要因为拒收而压缩：照设置里的先后，有一家连着拒收的排在它前面时要，返回压缩时不用的各家
     * （id），连着拒收的都在内；不要时是空的。sources 是设置给的名单，没有经过 defer
     */
    excluded(sources: readonly ModelSource[], finishedBy: ModelSource): string[] {
      const orderOf = (source: ModelSource) => source.order ?? sources.indexOf(source);
      const found = sources.filter(({ id }) => refusing(id));
      return found.some((source) => orderOf(source) < orderOf(finishedBy))
        ? [...new Set(found.map(({ id }) => id))]
        : [];
    },

    /** 各家都从零数起。换了一段的，startSeq 是新的一段从哪里起 */
    reset(startSeq = allSince): void {
      counts.clear();
      allSince = startSeq;
    },

    /** 自动压缩原样留下了 startSeq 起的消息：最近一次拒收的那次回复不在里面的，从零数起 */
    keptFrom(startSeq: number): void {
      for (const [id, { seq }] of counts) {
        if (seq >= startSeq) continue;
        counts.delete(id);
        since.set(id, startSeq);
      }
    },
  };
}

/** 名单里去掉这几个来源，它们的每个模型都去掉。一家都不剩时抛错 */
export function withoutSources(list: SourceList, ids: readonly string[]): SourceList {
  const [first, ...rest] = list.sources.filter(({ id }) => !ids.includes(id));
  if (!first) throw new Error('没有可用的模型来源');
  return { ...list, sources: [first, ...rest] };
}
