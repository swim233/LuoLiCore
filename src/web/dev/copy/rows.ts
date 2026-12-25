import type { Change, Entry, Part, State } from './api';
import { normalize, textKey, toText } from './parts';

/* 列表的行怎么从服务端的状态和没保存的草稿拼出来、怎么筛；文件被别的东西改过以后，原来的那一句怎么找回来。 */

/** 一句没保存的字 */
export interface Draft {
  /** 这份草稿自己的号：行的 key 会跟着文件的改动变，它不变 */
  seq: number;
  /** 输入框里的字 */
  text: string;
  /** 最近一次读到状态时的这一句；找不回位置以后停在那时 */
  entry: Entry;
}

export interface Row {
  /** 有对应的位时是 Entry.id；已并入、对不上位的改动是 change: 加 Change.key */
  key: string;
  entry?: Entry;
  change?: Change;
  file: string;
  area: string;
  original: Part[];
  parts: Part[];
  /** 变量在输入框里的写法 */
  labels: string[];
}

export const labelsOf = (vars: Entry['vars']) => vars.map((v) => v.label);

/** 原文里的变量怎么写。改过的照改动自己的变量：文件并入以后，位上的变量次序可能和改动记下的不同 */
export const originalLabels = (row: Row) => (row.change ? labelsOf(row.change.vars) : row.labels);

export const sameParts = (a: readonly Part[], b: readonly Part[]) =>
  JSON.stringify(normalize(a)) === JSON.stringify(normalize(b));

function entryRow(entry: Entry, change: Change | undefined): Row {
  return {
    key: entry.id,
    entry,
    change,
    file: entry.file,
    area: entry.area,
    original: change?.original ?? entry.original,
    parts: entry.parts,
    labels: labelsOf(entry.vars),
  };
}

export interface Rows {
  /** 源代码里现有的每一句，前面是找不回位置的草稿 */
  all: Row[];
  /** 改过的：存下的和没保存的 */
  changed: Row[];
  byKey: Map<string, Row>;
}

export function buildRows(state: State, drafts: Record<string, Draft>): Rows {
  const byId = new Map(state.changes.flatMap((c) => (c.id ? [[c.id, c] as const] : [])));
  const entries = state.entries.map((e) => entryRow(e, byId.get(e.id)));
  const byKey = new Map(entries.map((r) => [r.key, r]));
  // 找不回位置的草稿：照打字时的那一句列在最前面，不让它没地方看
  const lost = Object.entries(drafts).flatMap(([key, d]) =>
    byKey.has(key) ? [] : [{ ...entryRow(d.entry, undefined), key, entry: undefined }],
  );
  for (const r of lost) byKey.set(r.key, r);
  // 没挂到任何一句上的改动（已并入、对不上位的）单独成行
  const shown = new Set(entries.map((r) => r.change));
  const loose = state.changes
    .filter((c) => !shown.has(c))
    .map((c): Row => ({
      key: `change:${c.key}`,
      change: c,
      file: c.file,
      area: c.area,
      original: c.original,
      parts: c.parts,
      labels: labelsOf(c.vars),
    }));
  for (const r of loose) byKey.set(r.key, r);
  return {
    all: [...lost, ...entries],
    changed: [
      ...lost,
      ...entries.filter((r) => r.change || Object.hasOwn(drafts, r.key)),
      ...loose,
    ],
    byKey,
  };
}

export interface Filter {
  query: string;
  /** 范围的 id；空串是全部范围 */
  area: string;
  only: 'all' | 'changed';
  /** 只看文字相同的几处（「查看」），值是 textKey */
  exact: string | null;
}

export function filterRows(rows: Rows, f: Filter): Row[] {
  const query = f.query.toLowerCase();
  return rows[f.only].filter((r) => {
    if (f.area && r.area !== f.area) return false;
    if (f.exact !== null) return r.entry !== undefined && textKey(r.parts) === f.exact;
    if (!query) return true;
    return [toText(r.original, originalLabels(r)), toText(r.parts, r.labels), r.file].some((s) =>
      s.toLowerCase().includes(query),
    );
  });
}

/**
 * 原来的各句现在是哪一句（旧 id 到新的那一句；对不上的不在里面）。before、after 是前后两次列出的全部句子。
 * 不能只认编号：前面插了、删了一句，后面的编号就错开了；也不能只认字：一个文件里常有几处一样的。所以一个文件一个文件地对齐两份清单
 */
export function follow(before: readonly Entry[], after: readonly Entry[]): Map<string, Entry> {
  const byFile = (list: readonly Entry[]) => {
    const out = new Map<string, Entry[]>();
    for (const e of list) {
      const same = out.get(e.file);
      if (same) same.push(e);
      else out.set(e.file, [e]);
    }
    return out;
  };
  const next = byFile(after);
  const out = new Map<string, Entry>();
  for (const [file, old] of byFile(before)) {
    const now = next.get(file) ?? [];
    align(old.map(partsKey), now.map(partsKey)).forEach((j, i) => {
      if (j !== undefined) out.set(old[i]!.id, now[j]!);
    });
  }
  return out;
}

const partsKey = (e: Entry) => JSON.stringify(normalize(e.parts));

/** a 的每一项对到 b 的第几项 */
function align(a: string[], b: string[]): (number | undefined)[] {
  const out = Array<number | undefined>(a.length).fill(undefined);
  // 先认头尾没变的：改了一处时，一样的字不会被对到别处去
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) out[head] = head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a.at(-1 - tail) === b.at(-1 - tail)) {
    out[a.length - 1 - tail] = b.length - 1 - tail;
    tail++;
  }
  // 中间按最长的公共子序列对
  const rows = a.length - head - tail;
  const cols = b.length - head - tail;
  const len = Array.from({ length: rows + 1 }, () => Array<number>(cols + 1).fill(0));
  for (let i = rows - 1; i >= 0; i--)
    for (let j = cols - 1; j >= 0; j--)
      len[i]![j] =
        a[head + i] === b[head + j]
          ? len[i + 1]![j + 1]! + 1
          : Math.max(len[i + 1]![j]!, len[i]![j + 1]!);
  for (let i = 0, j = 0; i < rows && j < cols;) {
    if (a[head + i] === b[head + j]) out[head + i++] = head + j++;
    else if (len[i + 1]![j]! >= len[i]![j + 1]!) i++;
    else j++;
  }
  const used = new Set(out);
  // 换了次序的：没用掉的里面只有一处字一样，就是它
  out.forEach((to, i) => {
    if (to !== undefined) return;
    const same = b.flatMap((text, j) => (text === a[i] && !used.has(j) ? [j] : []));
    if (same.length === 1) used.add((out[i] = same[0]!));
  });
  // 剩下的是字被改过的：前后两个对上的邻居之间，两边的句数一样时按位置对
  for (let i = 0; i < a.length; i++) {
    if (out[i] !== undefined) continue;
    let end = i;
    while (end < a.length && out[end] === undefined) end++;
    const from = i === 0 ? -1 : out[i - 1]!;
    const to = end === a.length ? b.length : out[end]!;
    if (to - from === end - i + 1)
      for (let k = i; k < end; k++) if (!used.has(from + 1 + k - i)) out[k] = from + 1 + k - i;
    i = end;
  }
  // 句数没变时，原位置空着就是它
  if (a.length === b.length) {
    const taken = new Set(out);
    out.forEach((to, i) => {
      if (to === undefined && !taken.has(i)) out[i] = i;
    });
  }
  return out;
}

/** 找不回位置的草稿的 key。用草稿自己的号：原来的 id 会被下一句接过去，那一句再丢了草稿就把这一份盖掉了 */
export const lostKey = (draft: Draft) => `lost:${draft.seq}`;
