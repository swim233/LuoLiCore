import type { TodaySummary } from '../model/types';

/* 开发模式：今日概况的数据档位（演示控制面板里「今日概况的数据」）。
   模拟的数据按浏览器的钟点分，半夜里看今天只有 0 点一个小时有数，曲线只剩一个点；这里造几组固定的每小时回复数，
   连同「现在是几点几分」（经 lib/dev-slot.ts 的 devClock 盖掉卡片里按核心服务的时区算的钟面时间）一起换。
   每 5 分钟的回复数（slots）从每小时的数里按固定的规矩分出来（splitHour）。
   token、失败数、各会话的数照模拟的原样，不另造（「无回复」除外：一次都没有时 token、失败、各会话的数也都是 0）。只在开发模式里用，正式构建里没有这个文件。 */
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

/** 把一小时的 n 次回复分到这一小时的前 count 个 5 分钟段里（一整小时是 12 段；「现在」那一小时只到现在的分钟为止，更少）。
    确定的、不随机：每一段的权重是小时和段号的固定函数（各段不一样），按最大余数法分，合计正好是 n */
export function splitHour(n: number, count: number, hour: number): number[] {
  const out = Array.from({ length: count }, () => 0);
  if (n <= 0 || count <= 0) return out;
  const w = out.map((_, i) => 1 + ((hour * 5 + i * 7) % 6));
  const sum = w.reduce((a, b) => a + b, 0);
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

/** 把档位盖到模拟服务算出的今日概况上：每小时、每 5 分钟的回复数换成档位的，回复数等于各小时之和，别的照原样；
    「无回复」是新的一天刚开始：没有任何模型调用，数全是 0（token 按用途也是），没有耗时、没有各会话的回复 */
export function applyTodayPreset(base: TodaySummary, p: TodayPreset): TodaySummary {
  const d = presetData(p);
  if (!d) return base;
  const slots = slotsOf(d.hours, presetNow(p));
  if (p === 'none') {
    const zero = { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 };
    const { replyTiming: _timing, ...rest } = base;
    void _timing;
    return {
      ...rest,
      replies: 0,
      failedReplies: 0,
      ...zero,
      tokensByPurpose: {
        reply: { ...zero },
        summary: { ...zero },
        curate: { ...zero },
        caption: { ...zero },
        merge: { ...zero },
      },
      conversations: [],
      hours: [...d.hours],
      slots,
    };
  }
  return { ...base, hours: [...d.hours], slots, replies: d.hours.reduce((a, b) => a + b, 0) };
}
