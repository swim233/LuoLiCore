import { useEffect, useLayoutEffect } from 'react';
import type { RefObject } from 'react';

/* 桌面卡片里贴着底往上排的消息（会话的预览、对话）：最上面几条放不下，不让一条消息只露出一半：
   整条落在上边缘淡出带（fade 像素）里或在它上面的，整条藏起来（visibility，不改版面，贴底的位置和上推的动画不变）；
   box 是裁切的那一层（贴底、上边缘淡出），list 是里面整排消息的那一层（要 position: relative，条目是它的直接子元素）。
   预览里还有一条：藏过以后第一条不能是「接着上一条说」的（data-cont，没有头像和名字），否则开头是个没头没脑的气泡；
   最后一条再高也留着。每次渲染后重算，box、list 的大小变了（逐字、图片加载出来、窗口高度变了）也重算。
   位置用 offsetTop 算，不看 getBoundingClientRect：上推的动画期间整排带着 transform，量出来的位置是错的。 */
/** 第一条要显示的下标：tops 是各条上边离裁切层上边的距离（从上到下），conts 是各条是不是「接着上一条说」的；
    上边落在淡出带（fade）里的整条藏掉，noCont 时藏过以后开头的「接着上一条说」的也藏掉；最后一条再靠上也留着 */
export function firstShown(
  tops: readonly number[],
  conts: readonly boolean[],
  fade: number,
  noCont: boolean,
): number {
  const last = tops.length - 1;
  let i = 0;
  while (i < last && tops[i] < fade - 0.5) i++;
  if (noCont) while (i < last && conts[i]) i++;
  return Math.max(0, i);
}

export function clipTop(box: HTMLElement, list: HTMLElement, fade: number, noCont: boolean): void {
  const kids = [...list.children] as HTMLElement[];
  for (const k of kids) k.removeAttribute('data-clip');
  if (!kids.length) return;
  const bottom = box.clientHeight - parseFloat(getComputedStyle(box).paddingBottom || '0');
  const top = bottom - list.offsetHeight;
  const n = firstShown(
    kids.map((k) => top + k.offsetTop),
    kids.map((k) => k.hasAttribute('data-cont')),
    fade,
    noCont,
  );
  for (let i = 0; i < n; i++) kids[i].setAttribute('data-clip', '');
}

export function useClipTop(
  box: RefObject<HTMLElement | null>,
  list: RefObject<HTMLElement | null>,
  fade: number,
  noCont = false,
): void {
  const run = () => {
    if (box.current && list.current) clipTop(box.current, list.current, fade, noCont);
  };
  useLayoutEffect(run);
  useEffect(() => {
    const b = box.current,
      l = list.current;
    if (!b || !l) return;
    const ro = new ResizeObserver(run);
    ro.observe(b);
    ro.observe(l);
    return () => ro.disconnect();
  });
}
