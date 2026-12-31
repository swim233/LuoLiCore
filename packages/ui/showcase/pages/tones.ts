import type { PresetDot } from './types';

/* 预设按钮前面的小圆点，标签、数字徽标、状态点、转圈几页共用。
   键是调节里的选项值（default 是不写 tone 的样子）；每页只取自己有的那几个 */
const DOTS: Readonly<Record<string, PresetDot>> = {
  default: 'var(--ll-fg-dim)',
  accent: 'var(--ll-accent-text)',
  warn: 'var(--ll-warn)',
  danger: 'var(--ll-danger)',
  ok: 'var(--ll-ok)',
  neutral: 'var(--ll-fg-2)',
  dim: 'var(--ll-fg-dim)',
};

/** 预设圆点：取这几个色调的；某个色调在这个组件上的样子和通用的不一样时，用 overrides 盖过
    （标签、转圈不写 tone 时跟着字的颜色，不是状态点那样的灰） */
export function toneDots<K extends string>(
  keys: readonly K[],
  overrides: Partial<Record<K, PresetDot>> = {},
): Record<K, PresetDot> {
  return Object.fromEntries(keys.map((k) => [k, overrides[k] ?? DOTS[k]!])) as Record<K, PresetDot>;
}
