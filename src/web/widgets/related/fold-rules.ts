/* 一串会增减的行：没了的先留在原处收起来再拿走。哪一行什么时候动在 FoldRows.tsx */

export interface FoldSlot<T> {
  key: string;
  item: T;
  /** 没了，正在收 */
  out: boolean;
}

/** 接着上一次的画：现有的照给的次序和内容，没了的排在它原来前一行的后面 */
export function foldSlots<T>(
  prev: readonly FoldSlot<T>[],
  items: readonly { key: string; item: T }[],
): FoldSlot<T>[] {
  const out = items.map(({ key, item }): FoldSlot<T> => ({ key, item, out: false }));
  const here = new Set(items.map((i) => i.key));
  prev.forEach((s, i) => {
    if (here.has(s.key)) return;
    const at = i === 0 ? 0 : out.findIndex((o) => o.key === prev[i - 1]!.key) + 1;
    out.splice(at, 0, { ...s, out: true });
  });
  return out;
}
