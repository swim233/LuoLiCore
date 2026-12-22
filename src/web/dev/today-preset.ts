import type { TodaySummary } from '../model/types';

type TokenTotals = TodaySummary['tokenHours'][number];

/* 开发模式：数据统计的数据档位（演示控制面板里「数据统计的数据」）。
   模拟的数据按浏览器的钟点分，半夜里看今天只有 0 点一个小时有数，曲线只剩一个点；这里造几组固定的每小时回复数，
   连同「现在是几点几分」（经 lib/dev-slot.ts 的 devClock 盖掉卡片里按核心服务的时区算的钟面时间）一起换。
   每 5 分钟的回复数（slots）从每小时的数里按固定的规矩分出来（splitHour）。
   每小时的 token 也是固定造的（tokenHoursOf，有的小时没有回复但有 token），token 的总数和按用途的六项跟着它改；失败数、各会话的数照模拟的原样（「无回复」除外：一次都没有时也都是 0）。
   只在开发模式里用，正式构建里没有这个文件。 */
export type TodayPreset = 'actual' | 'sample' | 'none' | 'h0' | 'h23';

const zeros = () => Array.from({ length: 24 }, () => 0);
const fill = (pairs: Record<number, number>) => {
  const h = zeros();
  for (const [k, v] of Object.entries(pairs)) h[Number(k)] = v;
  return h;
};

/** demo 里的那一天：0～19 点，合计 51 */
const SAMPLE = [0, 0, 0, 0, 0, 0, 1, 1, 3, 4, 5, 4, 3, 4, 5, 6, 4, 3, 4, 4, 0, 0, 0, 0];

/** 档位里「现在」的分钟：每个固定的档位都是这个分钟（40 分落在第 8 段，每小时 2、3、4 根时各落在第 2、3、4 根的哪一根都有） */
const PRESET_MINUTE = 40;

interface PresetData {
  hours: number[];
  /** 现在是几点；null 是照实际 */
  hour: number | null;
}

/** 档位的数据；「实际」没有（照模拟的调用记录） */
function presetData(p: TodayPreset): PresetData | null {
  switch (p) {
    case 'actual':
      return null;
    case 'sample':
      return { hours: SAMPLE, hour: 19 };
    case 'none':
      return { hours: zeros(), hour: null };
    case 'h0':
      return { hours: fill({ 0: 3 }), hour: 0 };
    case 'h23':
      // 最多的在 21、22 点，现在是 23 点
      return {
        hours: fill({
          8: 2,
          9: 3,
          10: 1,
          12: 2,
          13: 3,
          14: 2,
          15: 1,
          16: 2,
          17: 3,
          18: 4,
          19: 5,
          20: 6,
          21: 9,
          22: 8,
          23: 6,
        }),
        hour: 23,
      };
  }
}

/** 这个档位下卡片里「现在」的钟面时间；null 是照核心服务的时区算 */
export const presetNow = (p: TodayPreset): { hour: number; minute: number } | null => {
  const hour = presetData(p)?.hour;
  return hour === null || hour === undefined ? null : { hour, minute: PRESET_MINUTE };
};

/** 把 n 按权重分成整数，合计正好是 n（最大余数法）；没有可分的、权重全是 0 时都是 0 */
export function share(n: number, w: readonly number[]): number[] {
  const sum = w.reduce((a, b) => a + b, 0);
  if (n <= 0 || sum <= 0) return w.map(() => 0);
  const exact = w.map((x) => (n * x) / sum);
  const floors = exact.map(Math.floor);
  let left = n - floors.reduce((a, b) => a + b, 0);
  const order = exact
    .map((e, i) => ({ i, frac: e - floors[i] }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const { i } of order) {
    if (left <= 0) break;
    floors[i]++;
    left--;
  }
  return floors;
}

/** 把一小时的 n 次回复分到这一小时的前 count 个 5 分钟段里（一整小时是 12 段；「现在」那一小时只到现在的分钟为止，更少）。
    确定的、不随机：每一段的权重是小时和段号的固定函数（各段不一样），合计正好是 n */
export function splitHour(n: number, count: number, hour: number): number[] {
  return share(
    n,
    Array.from({ length: count }, (_, i) => 1 + ((hour * 5 + i * 7) % 6)),
  );
}

/** 把 total 分给几个会话，三项加起来各等于 total。weights 是各会话的多少；命中率按第几个固定地变，各会话不都一样。
    命中缓存、未命中各分各的，每个会话的命中缓存就不会比输入多 */
export function shareTokens(total: TokenTotals, weights: readonly number[]): TokenTotals[] {
  const hit = share(
    total.cacheReadTokens,
    weights.map((w, i) => w * (6 + ((i * 5) % 7))),
  );
  const miss = share(
    total.inputTokens - total.cacheReadTokens,
    weights.map((w, i) => w * (6 + ((i * 3) % 5))),
  );
  const out = share(total.outputTokens, weights);
  return weights.map((_, i) => ({
    inputTokens: hit[i] + miss[i],
    cacheReadTokens: hit[i],
    outputTokens: out[i],
  }));
}

/** 固定档位里没有回复、但有 token 的小时（整理记忆、合并记忆这些调用） */
const QUIET: Record<Exclude<TodayPreset, 'actual'>, readonly number[]> = {
  sample: [0, 3],
  none: [],
  h0: [],
  h23: [3, 11],
};

/** 每小时的 token：固定的数，不从总数分。有回复的小时按回复数乘上这一小时每次回复的量；没有回复、但在 quiet 里的小时有一小份；别的小时是 0 */
function tokenHoursOf(hours: readonly number[], quiet: readonly number[]): TokenTotals[] {
  return hours.map((replies, h) => {
    const [hit, miss, output] = replies
      ? [
          replies * (2600 + ((h * 7) % 5) * 1100),
          replies * (700 + ((h * 11) % 7) * 420),
          replies * (150 + ((h * 5) % 4) * 80),
        ]
      : quiet.includes(h)
        ? [900, 2300, 260]
        : [0, 0, 0];
    return { inputTokens: hit + miss, cacheReadTokens: hit, outputTokens: output };
  });
}

/** 各项加起来 */
const sumTokens = (list: readonly TokenTotals[]): TokenTotals =>
  list.reduce(
    (a, v) => ({
      inputTokens: a.inputTokens + v.inputTokens,
      cacheReadTokens: a.cacheReadTokens + v.cacheReadTokens,
      outputTokens: a.outputTokens + v.outputTokens,
    }),
    { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
  );

/** 回复以外五种用途各占总数的百分之几（命中缓存、未命中、输出），回复拿剩下的 */
const OTHER_PURPOSES = {
  summary: [5, 5, 4],
  curate: [2, 3, 2],
  caption: [0, 6, 5],
  merge: [1, 8, 3],
  worker: [4, 6, 5],
} as const;

/** 总数按用途分开：六项加起来正好是总数 */
function byPurpose(total: TokenTotals): TodaySummary['tokensByPurpose'] {
  const miss = total.inputTokens - total.cacheReadTokens;
  const of = ([h, m, o]: readonly [number, number, number]): TokenTotals => {
    const hit = Math.floor((total.cacheReadTokens * h) / 100);
    return {
      inputTokens: hit + Math.floor((miss * m) / 100),
      cacheReadTokens: hit,
      outputTokens: Math.floor((total.outputTokens * o) / 100),
    };
  };
  const others = {
    summary: of(OTHER_PURPOSES.summary),
    curate: of(OTHER_PURPOSES.curate),
    caption: of(OTHER_PURPOSES.caption),
    merge: of(OTHER_PURPOSES.merge),
    worker: of(OTHER_PURPOSES.worker),
  };
  const rest = sumTokens(Object.values(others));
  return {
    reply: {
      inputTokens: total.inputTokens - rest.inputTokens,
      cacheReadTokens: total.cacheReadTokens - rest.cacheReadTokens,
      outputTokens: total.outputTokens - rest.outputTokens,
    },
    ...others,
  };
}

/** 每小时的数分成 288 段；现在那一小时只分到现在的分钟所在的那一段（含），后面的段是 0 */
function slotsOf(hours: readonly number[], now: { hour: number; minute: number } | null): number[] {
  const slots = Array.from({ length: 288 }, () => 0);
  hours.forEach((n, h) => {
    const count = now && h === now.hour ? Math.floor(now.minute / 5) + 1 : 12;
    splitHour(n, h > (now?.hour ?? 23) ? 0 : count, h).forEach((v, i) => {
      slots[h * 12 + i] = v;
    });
  });
  return slots;
}

/** 把档位盖到模拟服务算出的数据统计上：每 5 分钟的回复数和每小时的 token 换成档位的，回复数、token 的总数、按用途的六项和各会话的 token 跟着改（几处对得上），各会话的回复数和别的照原样；
    「无回复」是新的一天刚开始：没有任何模型调用，数全是 0，没有耗时、没有各会话的回复 */
export function applyTodayPreset(base: TodaySummary, p: TodayPreset): TodaySummary {
  const d = presetData(p);
  if (!d || p === 'actual') return base;
  const tokenHours = tokenHoursOf(d.hours, QUIET[p]);
  const total = sumTokens(tokenHours);
  const own = shareTokens(
    total,
    base.conversations.map((c) => c.inputTokens + c.outputTokens),
  );
  const next: TodaySummary = {
    ...base,
    ...total,
    tokensByPurpose: byPurpose(total),
    slots: slotsOf(d.hours, presetNow(p)),
    tokenHours,
    replies: d.hours.reduce((a, b) => a + b, 0),
    conversations: base.conversations.map((c, i) => ({ ...c, ...own[i] })),
  };
  if (p === 'none') {
    delete next.replyTiming;
    next.failedReplies = 0;
    next.conversations = [];
  }
  return next;
}
