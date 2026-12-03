/* 光面的演示卡片（「面」页）：暗着时的颜色，和什么时候带入场。纯逻辑，页面上用它定 data-lit-in 和 --ll-lit-hue。
   规矩照库的说明（surfaces/lit.css）：暗着时把 --ll-lit-hue 写成 var(--ll-lit-dim-hue)，并且不加 data-lit-in */
export const LIT_DIM_HUE = 'var(--ll-lit-dim-hue)';

export function litDemoState(o: { hover: boolean; dim: boolean; hue: string }): {
  hue: string;
  entered: boolean;
  label: '平时' | '入场' | '暗着';
} {
  if (o.dim) return { hue: LIT_DIM_HUE, entered: false, label: '暗着' };
  return { hue: o.hue, entered: o.hover, label: o.hover ? '入场' : '平时' };
}
