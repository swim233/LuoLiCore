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

/** 今日概况回复数的大字按位数缩一点：4 位以内（含 1,234）不缩，两种形态都是。
    - 大形态（large）：5 位起按「写出来的宽度」（数字加千分位的逗号，逗号算 0.55 个数字宽）和 1,234 的宽度比缩，12,345 缩到 0.82、123,456 缩到 0.69、1,234,567 缩到 0.56；
    - 小形态（small）：右边有缓存命中率的小标签和失败数，大字缩了以后后面的「次回复」会升到小标签那一带，所以要整个（数字、「次回复」）都排在小标签左边：
      可用的宽度 177px（卡片 358 − 左 20 − 小标签占的 100 − 「次回复」53 − 空隙），12,345 缩到 0.64、123,456 缩到 0.54、1,234,567 缩到 0.44。
    再多的缩到下限（large 0.4、small 0.3）为止；不是有限的数、负数当 0。数字一位大约 0.545 个字号宽（实测，字重 800、字距 −0.05em）。 */
export type HeroForm = 'small' | 'large';
const DIGIT_EM = 0.545;
const FULL_FS = 92; // 小形态大字的字号（px）
const SMALL_ROOM = 177; // 小形态里数字可用的宽度（px）
export function heroScale(replies: number, form: HeroForm): number {
  const n = Number.isFinite(replies) ? Math.max(0, Math.floor(replies)) : 0;
  const digits = String(n).length;
  if (digits <= 4) return 1;
  const width = (d: number) => d + 0.55 * Math.floor((d - 1) / 3);
  const k =
    form === 'large' ? width(4) / width(digits) : SMALL_ROOM / (width(digits) * DIGIT_EM * FULL_FS);
  return Math.max(form === 'large' ? 0.4 : 0.3, Math.round(Math.min(1, k) * 100) / 100);
}
