/* token 数在卡片上的缩写，写法同 Telegram 回复尾部（src/telegram/footer.ts 的 formatCount；网页不能引它的代码，这里照规则另写一份）：
   不到 1000 原样；1000 以上除以 1000、四舍五入到一位小数加 k（小数是 0 不写）；写出来到了 1000k 的及更大的，除以 1000000 同样写，加 M。
   4096 是 4.1k，203792 是 203.8k，999950 是 1M。全用整数运算（先算出十分位的个数），不经过二进制小数。 */
export function abbrCount(count: number): string {
  const n = Number.isFinite(count) ? Math.max(0, Math.round(count)) : 0;
  if (n < 1000) return String(n);
  const tenthsOfK = roundDiv(n, 100);
  if (tenthsOfK < 10_000) return `${trimmed(tenthsOfK)}k`;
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

/** 今日概况回复数的大字按位数缩一点：4 位以内（含 1,234）不缩；5 位起按「写出来的宽度」（数字加千分位的逗号，逗号算 0.55 个数字宽）和 1,234 的宽度比缩，
    12,345 缩到 0.82、123,456 缩到 0.69、1,234,567 缩到 0.56；再多的缩到下限 0.4 为止；不是有限的数、负数当 0 */
export function heroScale(replies: number): number {
  const n = Number.isFinite(replies) ? Math.max(0, Math.floor(replies)) : 0;
  const digits = String(n).length;
  if (digits <= 4) return 1;
  const width = (d: number) => d + 0.55 * Math.floor((d - 1) / 3);
  return Math.max(0.4, Math.round(Math.min(1, width(4) / width(digits)) * 100) / 100);
}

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

/** 比例写成百分数：一位小数（0.0545 是「5.5%」） */
export const pctText = (ratio: number) =>
  `${((Number.isFinite(ratio) ? Math.max(0, ratio) : 0) * 100).toFixed(1)}%`;

/** 栏头里「今天」后面那句：「12 月 8 日 · 周二 · 服务器时区 Asia/Singapore」。date 是 YYYY-MM-DD（服务器时区的今天）；认不出日期时是空串，没有时区时不写后一段 */
export function dateLine(date: string, timeZone: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return '';
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const week = '日一二三四五六'[new Date(Date.UTC(y, mo - 1, d)).getUTCDay()];
  return [`${mo} 月 ${d} 日`, `周${week}`, ...(timeZone ? [`服务器时区 ${timeZone}`] : [])].join(
    ' · ',
  );
}

/** 缓存命中：命中的 token ÷ 输入 token（没有输入时是 0） */
export const cacheRatio = (cacheRead: number, input: number) => (input > 0 ? cacheRead / input : 0);

/** 失败率：失败 ÷（回复 + 失败）（都是 0 时是 0） */
export const failRatio = (failed: number, replies: number) =>
  failed + replies > 0 ? failed / (failed + replies) : 0;

/** 失败格下面那一句：「失败率 5.7%」；今天没有回复也没有失败时（0 ÷ 0）没有 */
export const failRateLine = (failed: number, replies: number): string | null =>
  failed + replies > 0 ? `失败率 ${pctText(failRatio(failed, replies))}` : null;

export type PurposeKey = 'reply' | 'summary' | 'curate';
/** 三种用途在界面上的叫法，按横条里的顺序 */
export const PURPOSES: ReadonlyArray<readonly [PurposeKey, string]> = [
  ['reply', '回复'],
  ['summary', '摘要'],
  ['curate', '整理记忆'],
];
export interface PurposeRow {
  key: PurposeKey;
  label: string;
  input: number;
  output: number;
  /** 占百分之几（一位小数）：三种各自的输入加输出占三种加起来的；三个加起来正好 100，今天没有调用时都是 0 */
  share: number;
}
/** 「token 按用途」的三行：回复、摘要、整理记忆；缺的用途按 0 算 */
export function purposeRows(
  by: Partial<Record<PurposeKey, { inputTokens: number; outputTokens: number }>> | undefined,
): PurposeRow[] {
  const rows = PURPOSES.map(([key, label]) => ({
    key,
    label,
    input: Math.max(0, by?.[key]?.inputTokens ?? 0),
    output: Math.max(0, by?.[key]?.outputTokens ?? 0),
  }));
  const shares = sharesOf(rows.map((r) => r.input + r.output));
  return rows.map((r, i) => ({ ...r, share: shares[i] }));
}
