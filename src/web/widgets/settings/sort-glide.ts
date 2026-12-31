import { useLayoutEffect, useRef } from 'react';
import { bezierSteps } from '@luoli/ui/easing';
import type { Bezier } from '@luoli/ui/easing';
import { motionOn } from '@luoli/ui/motion';
import { spotOf } from './glide';

/** 键盘换位时各行滑过去：多久（毫秒）、哪条曲线，和拖动时旁边几行让位的一样 */
const GLIDE_MS = 260;
const GLIDE: Bezier = [0.3, 0.8, 0.3, 1];

/** 键盘换的位没有手带着走：先后变了以后，各行从眼下的位置滑过去（上一次还没滑完又换也一样）。拖动的已经在位置上了，不滑 */
export function useGlide(ids: string) {
  const list = useRef<HTMLDivElement>(null);
  const tops = useRef(new Map<string, number>());
  const moving = useRef(new Map<string, Animation>());
  const skip = useRef(false);
  useLayoutEffect(() => {
    const was = tops.current;
    const now = new Map<string, number>();
    const rows = list.current?.querySelectorAll<HTMLElement>(':scope > .set-src') ?? [];
    for (const row of rows) now.set(row.dataset.id!, row.offsetTop);
    tops.current = now;
    const still = skip.current || !motionOn();
    skip.current = false;
    if (still || was.size !== now.size) return;
    const dpr = window.devicePixelRatio || 1;
    for (const row of rows) {
      const id = row.dataset.id!;
      const top = (was.get(id) ?? now.get(id)!) + spotOf(row).top;
      const far = Math.round((top - now.get(id)!) * dpr) / dpr;
      moving.current.get(id)?.cancel();
      moving.current.delete(id);
      if (!far) continue;
      const a = row.animate([{ transform: `translateY(${far}px)` }, { transform: 'none' }], {
        duration: GLIDE_MS,
        easing: bezierSteps(GLIDE, far, GLIDE_MS),
      });
      moving.current.set(id, a);
    }
  }, [ids]);
  return { list, skip };
}
