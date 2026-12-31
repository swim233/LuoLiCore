import { useEffect, useRef, useState } from 'react';
import { motionOn } from '@luoli/ui/motion';
import { SLOW } from '../../lib/debug';
import { motionBusy } from '../../shell/morph';
import { desk } from '../../state/desk';
import type { WidgetHandle } from '../types';

/* 数据统计里几种动画共用的：时长、收尾、形变途中先不换数。 */

/** 数滚到新的值 */
export const NUM_MS = 420 * SLOW;
/** 换了范围、换了图：旧的柱子缩下去、新的长上来 */
export const SWAP_MS = 440 * SLOW;
/** 新数据来了：柱子从原来的高走到新的高 */
export const DATA_MS = 600 * SLOW;
/** 出现、消失的淡 */
export const FADE_MS = 200 * SLOW;

/** 先快后慢，三次方。t 是走了几成时间 */
export const easeOut = (t: number) => 1 - (1 - Math.min(1, Math.max(0, t))) ** 3;

/* 整页打开、收回的那一刻要量飞的字两头在哪：还在滚的数、还在换位的行先直接到位（外壳先改状态、再开始动，见 state/actions.ts） */
const settlers = new Set<() => void>();
export function onSettle(fn: () => void) {
  settlers.add(fn);
  return () => {
    settlers.delete(fn);
  };
}
let full = desk.get().full;
desk.subscribe(() => {
  const now = desk.get().full;
  if (now === full) return;
  full = now;
  for (const fn of settlers) fn();
});

/** 形变途中数据、范围、图变了，等停下再换：飞着的字是开头复制的，途中换了，落地时会忽然变成别的数 */
export function useSteady<T>(handle: WidgetHandle, value: T): T {
  const [, again] = useState(0);
  const held = useRef(value);
  if (!motionBusy() || !motionOn()) held.current = value;
  const waiting = held.current !== value;
  useEffect(() => {
    if (waiting) return handle.afterMorph(() => again((n) => n + 1));
  }, [handle, waiting]);
  return held.current;
}
