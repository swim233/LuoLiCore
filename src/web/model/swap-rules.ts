/* 换字的规则，纯逻辑。「此刻」和「会话」两张卡片都用（画法在 components/Swap.tsx）：
   - 什么时候放切换的动画（旧字下沉淡掉、新字浮上来）：刷新、重连后按现场补发的变化不放；
   - 切换时一叠字的进出（swapFirst、swapPush、swapSettle）。 */

/** 数据被推了几次：实时的和按现场补发的分开数（model/replay.ts）。界面每次渲染取一份，和上一次渲染的比 */
export interface Mark {
  live: number;
  replay: number;
}

/** 这一次变化是不是「只是按现场补发的」：补发的次数变了、实时的没变。这种变化不放动画 */
export function replayOnly(prev: Mark, next: Mark): boolean {
  return next.replay !== prev.replay && next.live === prev.live;
}
/** 内容换了（状态大字、下面一行小字、未读数换成会话数）：放不放换字的动画。内容没换、补发的、关动画时不放 */
export function swapAnimates(prev: Mark, next: Mark, changed: boolean, motion: boolean) {
  return motion && changed && !replayOnly(prev, next);
}

/* 换字的时候旧的字和新的字叠在同一处：一叠里每一项一个编号，on 的是现在这一项，别的在退场（样式里下沉淡掉），退场完了从叠里拿掉 */
export interface SwapItem<T> {
  id: number;
  value: T;
  on: boolean;
  /** 刚浮上来的：样式里放进场的动画（只有换字时有，刚挂上的没有） */
  enter: boolean;
}
export const swapFirst = <T>(value: T, id: number): SwapItem<T>[] => [
  { id, value, on: true, enter: false },
];
/** 换成新的一项：原来的都退场（连还没进完场的），新的浮上来 */
export function swapPush<T>(items: SwapItem<T>[], value: T, id: number): SwapItem<T>[] {
  return [
    ...items.map((it) => (it.on || it.enter ? { ...it, on: false, enter: false } : it)),
    { id, value, on: true, enter: true },
  ];
}
/** 退场的走完了：只留现在这一项 */
export const swapSettle = <T>(items: SwapItem<T>[]): SwapItem<T>[] => items.filter((it) => it.on);
/** 浮上来的动画走完了：把「刚浮上来」的标记去掉（样式里的进场动画跟着类走，不留着）。没有要去的时候原样返回，不触发重画 */
export function swapEnded<T>(items: SwapItem<T>[]): SwapItem<T>[] {
  return items.some((it) => it.enter)
    ? items.map((it) => (it.enter ? { ...it, enter: false } : it))
    : items;
}
