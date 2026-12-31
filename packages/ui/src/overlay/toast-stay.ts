/* 提示条停多久（毫秒），够读完：12 个字以内 2.6 秒，每多一个字加 0.1 秒，最长 5 秒；带钮的还要留时间去点，6 秒。
   标点和空格也算字，标题和说明一起算 */
const SHORT = 12;
export function toastStay(text: string, hasAction: boolean): number {
  if (hasAction) return 6000;
  return Math.min(5000, 2600 + Math.max(0, [...text].length - SHORT) * 100);
}
