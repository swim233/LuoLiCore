import type { ChatSide } from '../../src/chat';

/* 首页的纯逻辑：逐字输出每次到几个字、代码卡片里气泡的用法代码、条目的总数和各类别的数目、
   光标在不在视口里、格子上鼠标的位置。不碰 DOM、不用 React，测试在 home.test.ts。 */

/** 逐字输出的下一步：已经到了 at 个字，这次再到 speed 个，最多到全部 length 个 */
export function revealStep(at: number, length: number, speed: number): number {
  return Math.min(length, at + speed);
}

/** 代码卡片里气泡的用法代码：位置跟着「气泡位置」，关了毛玻璃多一行 glass */
export function heroCode({ side, blur }: { side: ChatSide; blur: boolean }): string {
  return [
    '<ChatBubble',
    '  role="assistant"',
    `  side="${side}"`,
    '  name="洛璃"',
    `  parts={[{ kind: 'text', text }]}`,
    '  live={{ streamId, streaming }}',
    ...(blur ? [] : ['  glass={{ blur: false }}']),
    '/>',
  ].join('\n');
}

export interface CategoryLike {
  id: string;
  title: string;
  entries: readonly { id: string }[];
}
export interface CategoryCount {
  id: string;
  title: string;
  count: number;
  /** 这一类的第一个条目：点了到那一页 */
  first: string;
}

/** 「条目」那一格：各类别和各自的数目（空的类别不列），点了到那一类的第一个条目 */
export function categoryCounts(categories: readonly CategoryLike[]): CategoryCount[] {
  return categories.flatMap((c) =>
    c.entries.length > 0
      ? [{ id: c.id, title: c.title, count: c.entries.length, first: c.entries[0]!.id }]
      : [],
  );
}

/** 条目的总数（各类别的数目加起来） */
export function entryTotal(categories: readonly CategoryLike[]): number {
  return categories.reduce((sum, c) => sum + c.entries.length, 0);
}

interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}
/** 一个矩形的中心点在不在视口里（页面往下滚走了，光标在视口外时不放星尘） */
export function centerInViewport(r: Rect, viewW: number, viewH: number): boolean {
  const x = (r.left + r.right) / 2;
  const y = (r.top + r.bottom) / 2;
  return x >= 0 && x <= viewW && y >= 0 && y <= viewH;
}

interface Box {
  left: number;
  top: number;
  width: number;
}
/** 鼠标在一个元素里的位置（元素自己的坐标，用来画跟着鼠标的光）。
    屏幕上量出来的框带着展示页的缩放，offsetWidth 没有，两者的比就是缩放的倍数，除掉它 */
export function pointerInBox(
  clientX: number,
  clientY: number,
  box: Box,
  offsetWidth: number,
): { x: number; y: number } {
  const ratio = box.width / offsetWidth;
  const k = Number.isFinite(ratio) && ratio > 0 ? ratio : 1;
  return { x: (clientX - box.left) / k, y: (clientY - box.top) / k };
}
