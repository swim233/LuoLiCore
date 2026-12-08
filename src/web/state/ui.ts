import { createPopoverHandle } from '@luoli/ui/overlay';

/* 页面上零碎的界面状态：
   toast 用库的（@luoli/ui/overlay 的 toast()，调用处照旧 import { toast } from state/ui）；
   popHandle 是各群状态弹出框的 handle：「此刻」全屏里的大徽记是它的触发元素（顶栏的状态钮没有悬停弹出框，点它是开「此刻」的小窗），Overlays.tsx 的 Pop 是它的根；
   要把弹出框收起来的地方（按 Esc、进出全屏）直接调 popHandle.close() */
export { toast } from '@luoli/ui/overlay';
export const popHandle = createPopoverHandle();
