import { useEffect, useState } from 'react';
import { SOFT } from '@luoli/ui/easing';
import { motionOn } from '@luoli/ui/motion';

/* 列表里的格子来了又走：没有了的先留着收起来，收完再拿掉；新来的长出来。画法在 TaskList.tsx */

export interface Shown<S> {
  /** React 认的名字：同一格挪了次序时换一个，旧的在原处收、新的在新处长 */
  key: string;
  slot: S;
  gone?: boolean;
  fresh?: boolean;
}

/** 上一次画着的加上这一次要有的：没有了的留在原处标成 gone */
export function mergeSlots<S extends { key: string }>(
  was: readonly Shown<S>[],
  next: readonly S[],
): Shown<S>[] {
  const at = new Map<string, number>();
  was.forEach((w, i) => {
    if (!w.gone || !at.has(w.slot.key)) at.set(w.slot.key, i);
  });
  /* 次序没变的留下，跑到前面去的算换了地方 */
  const stay = new Set<number>();
  let top = -1;
  for (const { key } of next) {
    const n = at.get(key) ?? -1;
    if (n > top) stay.add((top = n));
  }
  const out: Shown<S>[] = [];
  let i = 0;
  const leave = (to: number) => {
    for (; i < to; i++) if (!stay.has(i)) out.push({ ...was[i], gone: true });
  };
  for (const slot of next) {
    const n = at.get(slot.key);
    if (n !== undefined && stay.has(n)) {
      leave(n);
      out.push({ ...was[n], slot, gone: false });
    } else out.push({ key: n === undefined ? slot.key : `${was[n].key}~`, slot, fresh: true });
  }
  leave(was.length);
  return out;
}

/** 换了一批：没有了的当场拿掉，新有的当场放好，还在的认原来的名字，元素不换 */
export const swapSlots = <S extends { key: string }>(
  was: readonly Shown<S>[],
  next: readonly S[],
) => {
  const names = new Map(was.filter((w) => !w.gone).map((w) => [w.slot.key, w.key]));
  return next.map((slot): Shown<S> => ({ key: names.get(slot.key) ?? slot.key, slot }));
};

/** sheet 换了就是换了一批，不收也不长 */
export function useSlots<S extends { key: string }>(
  next: readonly S[],
  sheet?: number,
): Shown<S>[] {
  const [kept, setKept] = useState<Shown<S>[]>(() => swapSlots([], next));
  const [on, setOn] = useState(sheet);
  if (on !== sheet) setOn(sheet);
  const live = kept.filter((w) => !w.gone);
  const same = live.length === next.length && live.every((w, i) => w.slot.key === next[i].key);
  const turned = on !== sheet;
  const shown = turned ? swapSlots(kept, next) : same ? kept : mergeSlots(kept, next);
  if (turned || !same) setKept(shown);
  const going = kept.some((w) => w.gone);
  useEffect(() => {
    if (!going) return;
    const drop = () => setKept((s) => s.filter((w) => !w.gone));
    const timer = setTimeout(drop, motionOn() ? SOFT.ms + 40 : 0);
    return () => clearTimeout(timer);
  }, [going, kept]);
  const now = new Map(next.map((s) => [s.key, s]));
  return shown.map((w) => (w.gone ? w : { ...w, slot: now.get(w.slot.key)! }));
}
