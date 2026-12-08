import type { CSSProperties } from 'react';
import { contentHueOf, hueOf } from '../state/desk';
import type { WidgetDef } from '../widgets/types';

/* 光面窗口（桌面卡片的外层 .w、全屏窗口的 .w-card）上写的变量。
   --ll-lit-hue 是窗口自己的光、点、亮边用的，换色时过渡 0.9 秒（逐帧变），连接断开时是灰蓝；内容用的是 --w-hue（不注册、不过渡，
   是部件自己的颜色，不看连接，样式里把内容那一层的 --ll-lit-hue 接成它），内容里的渐变字、标签、刻度直接换成新颜色，
   不跟着逐帧重算、重画；连接断开、恢复时它不变，内容那一整棵树也不用重算 */
export function litVarsOf(def: WidgetDef): CSSProperties {
  return {
    '--ll-lit-hue': hueOf(def),
    '--w-hue': contentHueOf(def),
    '--ll-lit-x': def.lit.x,
    '--ll-lit-y': def.lit.y,
    '--ll-lit-period': def.lit.period,
    '--ll-lit-delay': def.lit.delay,
  } as CSSProperties;
}
