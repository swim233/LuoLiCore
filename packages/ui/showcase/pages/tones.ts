import type { PresetDot } from './types';

/* 色调的两样东西，标签、数字徽标、状态点、转圈几页共用：预设按钮前面的小圆点，舞台里光的颜色（页面定义里的 glow）。
   state（状态色）在页面上同强调色：没有换过颜色的地方状态色默认就是强调色，换了颜色的窗口里才不同（「变量」页的「强调色」一组有演示）。
   键是调节里的选项值（default 是不写 tone 的样子）；每页只取自己有的那几个 */
const DOTS: Readonly<Record<string, PresetDot>> = {
  default: 'var(--ll-fg-dim)',
  accent: 'var(--ll-accent)',
  state: 'var(--ll-accent-text)',
  quote: 'var(--ll-fg-3)',
  star: 'var(--ll-accent-text)',
  tool: 'var(--ll-fg-3)',
  warning: 'var(--ll-warn)',
  danger: 'var(--ll-danger)',
  ok: 'var(--ll-ok)',
  neutral: 'var(--ll-fg-2)',
  dim: 'var(--ll-fg-dim)',
};
const GLOWS: Readonly<Record<string, string>> = {
  default: 'rgba(210, 215, 224, 0.14)',
  accent: 'rgba(83, 233, 241, 0.34)',
  state: 'rgba(83, 233, 241, 0.34)',
  quote: 'rgba(156, 240, 246, 0.26)',
  star: 'rgba(233, 201, 135, 0.28)',
  tool: 'rgba(116, 236, 243, 0.3)',
  warning: 'rgba(217, 163, 95, 0.3)',
  danger: 'rgba(229, 138, 138, 0.32)',
  ok: 'rgba(134, 207, 162, 0.28)',
  neutral: 'rgba(210, 215, 224, 0.16)',
  dim: 'rgba(141, 148, 163, 0.14)',
};

/** 预设圆点：取这几个色调的；某个色调在这个组件上的样子和通用的不一样时，用 overrides 盖过
    （标签不写 tone 时字和线是 fg-2，转圈不写 tone 时是点睛色，都不是状态点那样的灰） */
export function toneDots<K extends string>(
  keys: readonly K[],
  overrides: Partial<Record<K, PresetDot>> = {},
): Record<K, PresetDot> {
  return Object.fromEntries(keys.map((k) => [k, overrides[k] ?? DOTS[k]!])) as Record<K, PresetDot>;
}
/** 舞台里光的颜色（glow）：这个色调的 */
export function toneGlow(key: string): string {
  return GLOWS[key] ?? GLOWS.default!;
}
