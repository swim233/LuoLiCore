import type { TodaySummary } from '../../model/types';

/* token 数在卡片上的缩写，规则同 Telegram 回复尾部（那边的 k 是小写）（src/telegram/footer.ts 的 formatCount；网页不能引它的代码，这里照规则另写一份）：
   不到 1000 原样；1000 以上除以 1000、四舍五入到一位小数加 K（小数是 0 不写）；写出来到了 1000K 的及更大的，除以 1000000 同样写，加 M。
   4096 是 4.1K，203792 是 203.8K，999950 是 1M。全用整数运算（先算出十分位的个数），不经过二进制小数。 */
export function abbrCount(count: number): string {
  const n = Number.isFinite(count) ? Math.max(0, Math.round(count)) : 0;
  if (n < 1000) return String(n);
  const tenthsOfK = roundDiv(n, 100);
  if (tenthsOfK < 10_000) return `${trimmed(tenthsOfK)}K`;
  return `${trimmed(roundDiv(n, 100_000))}M`;
}
/** 四舍五入的整数除法（只用在非负数上） */
const roundDiv = (a: number, b: number) => Math.floor((a + Math.floor(b / 2)) / b);
/** 以 0.1 为单位的整数写成小数：50 → "5"，41 → "4.1" */
const trimmed = (tenths: number) => {
  const whole = Math.floor(tenths / 10),
    frac = tenths % 10;
  return frac ? `${whole}.${frac}` : String(whole);
};

/** 耗时的写法：不到 60 秒写「4.2 秒」（一位小数），更长写「1 分 5 秒」（四舍五入到秒；59.95 秒以上也算一分钟）。不是有限的数、负数当 0 */
export function fmtDuration(ms: number): string {
  const v = Number.isFinite(ms) ? Math.max(0, ms) : 0;
  if (Math.round(v / 100) < 600) return `${(Math.round(v / 100) / 10).toFixed(1)} 秒`;
  const total = Math.round(v / 1000);
  return `${Math.floor(total / 60)} 分 ${total % 60} 秒`;
}

/** 几个数各占总数的百分之几，一位小数，加起来正好 100（最大余数法：先按下取整分，剩下的零点几依次补给小数部分最大的）；总数是 0 时全是 0。负数、不是有限的数当 0 */
export function sharesOf(values: readonly number[]): number[] {
  const v = values.map((x) => (Number.isFinite(x) ? Math.max(0, x) : 0));
  const sum = v.reduce((a, b) => a + b, 0);
  if (sum <= 0) return v.map(() => 0);
  const raw = v.map((x) => (x / sum) * 1000);
  const tenths = raw.map(Math.floor);
  let left = 1000 - tenths.reduce((a, b) => a + b, 0);
  const order = raw
    .map((r, i) => [r - Math.floor(r), i] as const)
    .sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (const [, i] of order) {
    if (left <= 0) break;
    tenths[i]++;
    left--;
  }
  return tenths.map((t) => t / 10);
}

/** 缓存命中：命中的 token ÷ 输入 token（没有输入时是 0）。有的服务报的命中缓存比输入多：最多算到输入 */
export const cacheRatio = (cacheRead: number, input: number) =>
  input > 0 ? Math.min(cacheRead, input) / input : 0;

/** 失败率：失败 ÷（回复 + 失败）（都是 0 时是 0） */
export const failRatio = (failed: number, replies: number) =>
  failed + replies > 0 ? failed / (failed + replies) : 0;

/** 平均耗时、最长耗时、首段输出的平均，毫秒；平均四舍五入到整数 */
interface ReplyTimes {
  averageMs: number;
  maxMs: number;
  /** 只在记了首段输出时间的回复里平均；一个都没记时没有 */
  firstOutputAverageMs?: number;
}
/** 服务给的耗时合计除成平均；没有回复时没有 */
export function replyTimes(t: TodaySummary['replyTiming']): ReplyTimes | undefined {
  if (!t || t.replies <= 0) return undefined;
  return {
    averageMs: Math.round(t.totalMs / t.replies),
    maxMs: t.maxMs,
    ...(t.firstOutputReplies > 0
      ? { firstOutputAverageMs: Math.round(t.firstOutputTotalMs / t.firstOutputReplies) }
      : {}),
  };
}

type PurposeKey = 'reply' | 'summary' | 'curate' | 'caption' | 'merge' | 'title';
/** 六行在界面上的叫法，按行的顺序。worker 的并在「回复」那一行里（用户定的，以后可能单独一行） */
const PURPOSES: ReadonlyArray<readonly [PurposeKey, string]> = [
  ['reply', '回复'],
  ['summary', '摘要'],
  ['curate', '整理记忆'],
  ['caption', '描述图片'],
  ['merge', '合并往事'],
  ['title', '生成标题和摘要'],
];
interface TokenTotals {
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
}
/** 图上分开画的三项 */
export interface TokenParts {
  /** 命中缓存 */
  hit: number;
  /** 未命中：输入减命中缓存 */
  miss: number;
  /** 输出 */
  out: number;
}
/** 输入、命中缓存、输出分成三项。有的服务报的命中缓存比输入多：最多算到输入。负数、不是数的当 0 */
export function splitTokens(t: Partial<TokenTotals> | undefined): TokenParts {
  const n = (v: number | undefined) => (v !== undefined && Number.isFinite(v) && v > 0 ? v : 0);
  const input = n(t?.inputTokens);
  const hit = Math.min(input, n(t?.cacheReadTokens));
  return { hit, miss: input - hit, out: n(t?.outputTokens) };
}

interface PurposeRow extends TokenParts {
  key: PurposeKey;
  label: string;
  input: number;
  output: number;
  /** 占百分之几（一位小数）：六行各自的输入加输出占六行加起来的；六个加起来正好 100，今天没有调用时都是 0 */
  share: number;
}
/**
 * 「token 消耗分布」的六行：回复（含 worker）、摘要、整理记忆、描述图片、合并往事、生成标题和摘要；缺的用途（旧的核心服务没给的）按 0 算
 */
export function purposeRows(
  by: Partial<Record<PurposeKey | 'worker', Partial<TokenTotals>>> | undefined,
): PurposeRow[] {
  const rows = PURPOSES.map(([key, label]) => {
    const own = splitTokens(by?.[key]);
    const worker = splitTokens(key === 'reply' ? by?.worker : undefined);
    const parts = {
      hit: own.hit + worker.hit,
      miss: own.miss + worker.miss,
      out: own.out + worker.out,
    };
    return { key, label, ...parts, input: parts.hit + parts.miss, output: parts.out };
  });
  const shares = sharesOf(rows.map((r) => r.input + r.output));
  return rows.map((r, i) => ({ ...r, share: shares[i] }));
}

/** 把写出来的数拆成数字和单位两种段：数字、千位的逗号、小数点是数字，别的（K、M、%、秒、分）是单位，单位两边的空格去掉 */
export function unitParts(text: string): Array<{ unit: boolean; text: string }> {
  return text
    .split(/([\d.,]+)/)
    .map((part) => ({ unit: !/^[\d.,]+$/.test(part), text: part.trim() }))
    .filter((p) => p.text);
}
