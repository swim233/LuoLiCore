/* 通用的小工具：随机、哈希、数字与时间的格式、字符串 */
export const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
export const rand = (a: number, b: number) => a + Math.random() * (b - a);
export const randi = (a: number, b: number) => Math.floor(rand(a, b + 1));
export const pick = <T>(arr: readonly T[]): T => arr[Math.floor(Math.random() * arr.length)];
/* FNV-1a 32 位：同一个人（用户 id，没有就用名字）永远同一个颜色 */
export function hashStr(s: string) {
  let x = 2166136261;
  for (const c of String(s)) {
    x ^= c.codePointAt(0)!;
    x = Math.imul(x, 16777619);
  }
  return x >>> 0;
}
export const nf = (n: number) => Math.round(n).toLocaleString('zh-CN');
export const pad2 = (n: number) => String(n).padStart(2, '0');
export const fmtTime = (ms: number) => {
  const d = new Date(ms);
  return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
};
export function startOfDay(ms: number) {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}
let idSeq = 0;
export const uid = (p: string) => p + '_' + Date.now().toString(36) + (idSeq++).toString(36);
export const chars = (s: string) => Array.from(s);
