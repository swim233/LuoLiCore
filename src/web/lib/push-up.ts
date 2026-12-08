import { useLayoutEffect, useRef } from 'react';
import type { RefObject } from 'react';
import { EASE_OUT_CSS } from '@luoli/ui/easing';
import { motionOn } from '@luoli/ui/motion';

/* 桌面卡片里贴着底往上排的消息（会话的预览、对话）：新来一条以后内容变高，贴底的排法把旧的往上顶，这里让整排从下面滑回来，不是一下子跳上去。
   box 是整排消息那一层；key 是哪个会话（换了会话不放）；count 是消息的条数（只有变多才放）。动画关掉时不放 */
export function usePushUp(box: RefObject<HTMLElement | null>, key: string, count: number) {
  const last = useRef<{ key: string; count: number; h: number } | null>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const h = el.offsetHeight;
    const prev = last.current;
    last.current = { key, count, h };
    if (!prev || prev.key !== key || count <= prev.count || h <= prev.h || !motionOn()) return;
    el.animate([{ transform: `translateY(${h - prev.h}px)` }, { transform: 'none' }], {
      duration: 320,
      easing: EASE_OUT_CSS,
    });
  });
}
