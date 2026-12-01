import type { State } from './status';

/* 「此刻」卡片上跟着状态走的几样，纯逻辑（画在 widgets/now/，部件色的口子在 widgets/types.ts 的 litHue）：
   - 八种状态分三档：平静（空闲、离线）、金（等待合并、思考中、回复中、调用工具、重试中）、红（出错）；
   - 每一档的部件色、状态大字的颜色；
   - 什么时候放切换的动画（旧字下沉淡掉、新字浮上来；档换了时徽记散一圈星尘）：页面刚加载、重连后按现场补发的不放；
   - 切换时一叠字的进出（swapPush、swapSettle）。 */
export type Tier = 'calm' | 'gold' | 'red';

export function tierOf(state: State): Tier {
  if (state === 'error') return 'red';
  if (state === 'idle' || state === 'offline') return 'calm';
  return 'gold';
}
/** 部件色：平静是「此刻」原来的 #9fb0ff，金和红照 final.md */
export const TIER_HUE: Record<Tier, string> = {
  calm: '#9fb0ff',
  gold: '#e9c987',
  red: '#e58a8a',
};
/** 状态大字的颜色：平静的用正文色（样式里的 --ll-fg），金和红各一种浅的 */
export const TIER_TEXT: Record<Tier, string> = {
  calm: 'var(--ll-fg)',
  gold: '#f6ebcc',
  red: '#ffc9c9',
};
export const hueOfState = (state: State): string => TIER_HUE[tierOf(state)];

/** 状态汇总被推了几次：实时的（回复里发生的事）和按现场补发的（刷新、重连时重建）分开数，tier 是当时的档 */
export interface FxMark {
  tier: Tier;
  live: number;
  replay: number;
}

/** 这一次变化是不是「只是按现场补发的」：补发的次数变了、实时的没变。这种变化不放动画 */
export function replayOnly(prev: FxMark, next: FxMark): boolean {
  return next.replay !== prev.replay && next.live === prev.live;
}
/** 内容换了（状态大字、下面一行小字）：放不放换字的动画。内容没换、补发的、关动画时不放 */
export function swapAnimates(prev: FxMark, next: FxMark, changed: boolean, motion: boolean) {
  return motion && changed && !replayOnly(prev, next);
}
/** 档换了：徽记散一圈星尘。同一档里换状态（思考中 → 回复中 → 调用工具）不散；补发的、关动画时不散 */
export function burstAnimates(prev: FxMark, next: FxMark, motion: boolean) {
  return motion && next.tier !== prev.tier && !replayOnly(prev, next);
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
