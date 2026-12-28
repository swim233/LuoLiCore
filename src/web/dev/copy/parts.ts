import type { Part } from './api';

/* 输入框里的字和 Part[] 互相换。变量在输入框里是一段带花括号的字（如 {n}，即服务给的 label，它保证和这一句原有的字撞不上）；
   只认和它一模一样的，别的花括号都是普通的字。 */

/** 相邻的两段字合成一段，空的去掉 */
export function normalize(parts: readonly Part[]): Part[] {
  const out: Part[] = [];
  for (const part of parts) {
    if (part === '') continue;
    const last = out.at(-1);
    if (typeof part === 'string' && typeof last === 'string') out[out.length - 1] = last + part;
    else out.push(part);
  }
  return out;
}

export function toText(parts: readonly Part[], labels: readonly string[]): string {
  return parts.map((p) => (typeof p === 'string' ? p : labels[p.v])).join('');
}

export function toParts(text: string, labels: readonly string[]): Part[] {
  // 长的先认：一个变量的写法可能是另一个的开头
  const order = labels
    .map((label, v) => ({ label, v }))
    .sort((a, b) => b.label.length - a.label.length);
  const out: Part[] = [];
  let plain = 0;
  let i = 0;
  while (i < text.length) {
    const hit = order.find((x) => text.startsWith(x.label, i));
    if (!hit) {
      i++;
      continue;
    }
    out.push(text.slice(plain, i), { v: hit.v });
    i += hit.label.length;
    plain = i;
  }
  out.push(text.slice(plain));
  return normalize(out);
}

/** 每个变量在这一句里出现几次 */
export function varCounts(parts: readonly Part[], count: number): number[] {
  const out = Array<number>(count).fill(0);
  for (const p of parts) if (typeof p !== 'string') out[p.v]!++;
  return out;
}

/** 新的字不能保存的原因（给用户看的话，和服务端查的一样）；空数组就是能保存 */
export const problems = (parts: readonly Part[], labels: readonly string[]): string[] =>
  varCounts(parts, labels.length).flatMap((n, v) => {
    if (n === 1) return [];
    return [n === 0 ? `缺少变量 ${labels[v]}` : `变量 ${labels[v]} 重复`];
  });

/** 整句是空的：没有变量，也没有字（只有空白的算没有，服务端照空的存） */
export const isEmpty = (parts: readonly Part[]): boolean =>
  parts.every((p) => typeof p === 'string' && p.trim() === '');

/** 两句是不是「文字相同」：字加变量在哪，不看变量叫什么，和服务端数 same 的比法一样 */
export const textKey = (parts: readonly Part[]) =>
  parts.map((p) => (typeof p === 'string' ? p : '\0')).join('');

/** 一句里最长的一段普通的字 */
export const longestText = (parts: readonly Part[]) =>
  parts.reduce<string>((best, p) => {
    const t = typeof p === 'string' ? p.trim() : '';
    return t.length > best.length ? t : best;
  }, '');

/** 原文首尾有空格、新文丢了的提示（能照样保存）；整句都空了就不提 */
export function spaceHints(original: readonly Part[], next: readonly Part[]): string[] {
  if (isEmpty(next)) return [];
  const startsSpaced = (p: readonly Part[]) => {
    const first = normalize(p)[0];
    return typeof first === 'string' && /^\s/.test(first);
  };
  const endsSpaced = (p: readonly Part[]) => {
    const last = normalize(p).at(-1);
    return typeof last === 'string' && /\s$/.test(last);
  };
  const out: string[] = [];
  if (startsSpaced(original) && !startsSpaced(next)) out.push('原文以空格开头，新文没有。');
  if (endsSpaced(original) && !endsSpaced(next)) out.push('原文以空格结尾，新文没有。');
  return out;
}
