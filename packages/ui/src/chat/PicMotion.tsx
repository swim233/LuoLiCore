import { useEffect, useRef } from 'react';
import { attachPicMotion } from './pic-motion';
import type { PicMotionSource } from './pic-motion';

/** 盖在缩略图上面的那一层（Pic.tsx）：里面的画布、视频由 pic-motion.ts 开和关 */
export function PicMotion({ src, kind }: PicMotionSource) {
  const host = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = host.current;
    if (el?.parentElement) return attachPicMotion(el.parentElement, el, { src, kind });
  }, [src, kind]);
  return <span className="ll-pic-motion" ref={host} aria-hidden="true" />;
}
