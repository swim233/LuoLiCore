/* 面板自己的图标：内联 SVG，各平台长得一样。通用的在组件库（@luoli/ui/icons） */
import type { CSSProperties } from 'react';
const lineIcon = {
  viewBox: '0 0 20 20',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.4,
  'aria-hidden': true,
} as const;
/* 图形离 20 格方框左右两边的比例（量出来的）：标签里最前面是图标时，库的标签（.ll-tab）用它把图形挪回内边距的线上（@luoli/ui 的 icons/ink.css） */
const ink = (l: number, r: number) => ({ '--ll-ink-l': l, '--ll-ink-r': r }) as CSSProperties;
export const IconSettings = (
  <svg {...lineIcon} strokeLinecap="round" style={ink(0.1146, 0.1146)}>
    <path d="M3 6h8.5M15.5 6H17M3 14h1.5M8.5 14H17" />
    <circle cx="13.5" cy="6" r="2" />
    <circle cx="6.5" cy="14" r="2" />
  </svg>
);
