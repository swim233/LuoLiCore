import { useEffect, useRef } from 'react';
import type { KeyboardEvent, RefObject } from 'react';
import { isWheeling } from '@luoli/ui/wheel';

/* 刚做了滚动的操作（滚轮、触摸、按键、点滚动条）后这么久内的滚动，算用户滚的 */
const USER_MS = 250;

/** 分得出一次滚动是用户滚的，还是程序滚的（贴底、保持视野里的行不动、内容变矮被浏览器夹住）。handlers 写在滚动区上。
    onAct：用户在里面滚了、点了、按了键（Tab 和单按修饰键不算） */
export function useUserScroll(clip: RefObject<HTMLElement | null>, onAct: () => void) {
  const at = useRef(-Infinity);
  const pressed = useRef(false);
  useEffect(() => {
    const up = () => {
      pressed.current = false;
    };
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    return () => {
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
  }, []);
  const touch = () => {
    at.current = performance.now();
    onAct();
  };
  return {
    /* 滚轮的滑行要 0.3 秒以上，最后一个滚轮事件过了很久还在滚的也算 */
    scrolling: () =>
      pressed.current || performance.now() - at.current < USER_MS || isWheeling(clip.current!),
    handlers: {
      onWheel: touch,
      onTouchMove: touch,
      onKeyDown(e: KeyboardEvent) {
        if (!/^(Tab|Shift|Control|Alt|Meta)$/.test(e.key)) touch();
      },
      onPointerDown() {
        pressed.current = true;
        touch();
      },
    },
  };
}
