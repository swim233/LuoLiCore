import type { PresetDot } from './types';

/* 色调的两样东西，标签、数字徽标、状态点、转圈几页共用：预设按钮前面的小圆点，舞台里光的颜色（页面定义里的 spot）。
   键是调节里的选项值（default 是不写 tone 的样子）；每页只取自己有的那几个 */
const DOTS: Readonly<Record<string, PresetDot>> = {
  default: 'var(--ll-fg-dim)',
  accent: 'var(--ll-accent)',
  quote: 'var(--ll-quote)',
  star: 'var(--ll-star)',
  tool: 'var(--ll-tool)',
  warning: 'var(--ll-warning)',
  danger: 'var(--ll-danger)',
  ok: 'var(--ll-ok)',
  neutral: 'var(--ll-fg-2)',
  dim: 'var(--ll-fg-dim)',
};
const SPOTS: Readonly<Record<string, string>> = {
  default: 'rgba(200, 210, 255, 0.14)',
  accent: 'rgba(138, 156, 240, 0.4)',
  quote: 'rgba(185, 196, 245, 0.28)',
  star: 'rgba(233, 201, 135, 0.28)',
  tool: 'rgba(168, 183, 243, 0.32)',
  warning: 'rgba(217, 163, 95, 0.3)',
  danger: 'rgba(229, 138, 138, 0.32)',
  ok: 'rgba(134, 207, 162, 0.28)',
  neutral: 'rgba(200, 210, 255, 0.16)',
  dim: 'rgba(200, 210, 255, 0.12)',
};

/** 预设圆点：取这几个色调的；某个色调在这个组件上的样子和通用的不一样时，用 overrides 盖过
    （标签不写 tone 时字和线是 fg-2，转圈不写 tone 时是点睛色，都不是状态点那样的灰） */
export function toneDots<K extends string>(
  keys: readonly K[],
  overrides: Partial<Record<K, PresetDot>> = {},
): Record<K, PresetDot> {
  return Object.fromEntries(keys.map((k) => [k, overrides[k] ?? DOTS[k]!])) as Record<K, PresetDot>;
}
/** 舞台里光的颜色（spot）：这个色调的 */
export function toneSpot(key: string): string {
  return SPOTS[key] ?? SPOTS.default!;
}
