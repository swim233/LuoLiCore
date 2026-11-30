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
