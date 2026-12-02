import type { State } from './status';
import { replayOnly } from './swap-rules';
import type { Mark } from './swap-rules';

/* 「此刻」卡片上跟着状态走的几样，纯逻辑（画在 widgets/now/，部件色的口子在 widgets/types.ts 的 litHue）：
   - 八种状态分三档：平静（空闲、离线）、金（等待合并、思考中、回复中、调用工具、重试中）、红（出错）；
   - 每一档的部件色、状态大字的颜色；
   - 档换了时徽记散一圈星尘：页面刚加载、重连后按现场补发的不放（换字的规则、补发的计数是两张卡片共用的，在 swap-rules.ts）。 */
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
export interface FxMark extends Mark {
  tier: Tier;
}

/** 档换了：徽记散一圈星尘。同一档里换状态（思考中 → 回复中 → 调用工具）不散；补发的、关动画时不散 */
export function burstAnimates(prev: FxMark, next: FxMark, motion: boolean) {
  return motion && next.tier !== prev.tier && !replayOnly(prev, next);
}
