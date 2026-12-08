/* 各部件的图标（此刻、会话、对话、设置、今日概况、任务）：内联 SVG，各平台长得一样，不靠字体里的 ✦。
   四角星、标题栏按钮、整理、拖动把手这些通用图标在组件库（@luoli/ui/icons） */
import type { CSSProperties } from 'react';
import { STAR_PATH } from '@luoli/ui/icons';
const lineIcon = {
  viewBox: '0 0 20 20',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.4,
  'aria-hidden': true,
} as const;
/* 图形离 20 格方框左右两边的比例（量出来的）：标签里最前面是图标时，库的标签（.ll-tab）用它把图形挪回内边距的线上（@luoli/ui 的 icons/ink.css） */
const ink = (l: number, r: number) => ({ '--ll-ink-l': l, '--ll-ink-r': r }) as CSSProperties;
export const IconNow = (
  <svg viewBox="-50 -50 100 100" aria-hidden="true">
    <path fill="currentColor" d={STAR_PATH} />
  </svg>
);
export const IconSessions = (
  <svg {...lineIcon} strokeLinejoin="round" style={ink(0.1042, 0.1042)}>
    <path d="M2.8 5.3A2.3 2.3 0 0 1 5.1 3h6.3a2.3 2.3 0 0 1 2.3 2.3v3.4a2.3 2.3 0 0 1-2.3 2.3H6.8l-3 2.4v-2.6a2.3 2.3 0 0 1-1-1.9z" />
    <path d="M13.7 7.4h1.2a2.3 2.3 0 0 1 2.3 2.3v3.2a2.3 2.3 0 0 1-1 1.9v2.4l-2.8-1.9H9.9a2.3 2.3 0 0 1-2.2-1.6" />
  </svg>
);
export const IconChat = (
  <svg {...lineIcon} strokeLinecap="round" strokeLinejoin="round" style={ink(0.1396, 0.1313)}>
    <path d="M3.5 4h13v9.5H9.2L5.5 16.5v-3H3.5z" />
    <path d="M7 7.6h6M7 10.2h3.8" />
    <path
      d="M15.6 1.4l.5 1.3 1.3.5-1.3.5-.5 1.3-.5-1.3-1.3-.5 1.3-.5z"
      fill="currentColor"
      stroke="none"
    />
  </svg>
);
export const IconSettings = (
  <svg {...lineIcon} strokeLinecap="round" style={ink(0.1146, 0.1146)}>
    <path d="M3 6h8.5M15.5 6H17M3 14h1.5M8.5 14H17" />
    <circle cx="13.5" cy="6" r="2" />
    <circle cx="6.5" cy="14" r="2" />
  </svg>
);
export const IconToday = (
  <svg {...lineIcon} strokeWidth={1.6} strokeLinecap="round" style={ink(0.1583, 0.1583)}>
    <path d="M4 16V10M8 16V5.5M12 16v-7M16 16V7.5" />
  </svg>
);
export const IconTasks = (
  <svg {...lineIcon} strokeLinecap="round" strokeLinejoin="round" style={ink(0.1083, 0.1104)}>
    <circle cx="10" cy="10.5" r="6.6" />
    <path d="M10 6.8v4l2.6 1.6" />
    <path d="M4.6 3.4 2.9 5M15.4 3.4 17.1 5" />
  </svg>
);

/* 桌面卡片标题栏里的两个按钮（缩小、放大到全屏）：和库里的 IconMin、IconMax 一样的线，拆成能分别动的几段，
   鼠标移到按钮上时：缩小的横线收短下落，放大的两个箭头各往外挪（样式在 app.css 的「标题栏」一节）。
   全屏窗口里的按钮、胶囊、全屏的标签仍用库的图标 */
const box16 = {
  viewBox: '0 0 16 16',
  fill: 'none',
  stroke: 'currentColor',
  'aria-hidden': true,
  focusable: false,
} as const;
export const CardIconMin = () => (
  <svg {...box16} strokeWidth={1.6} strokeLinecap="round">
    <path className="ic-mi" d="M3.5 8h9" />
  </svg>
);
export const CardIconPlus = () => (
  <svg {...box16} strokeWidth={1.6} strokeLinecap="round">
    <path className="ic-pl" d="M8 3.5v9M3.5 8h9" />
  </svg>
);
export const CardIconMax = () => (
  <svg {...box16} strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round">
    <path className="ic-a1" d="M9.5 2.5h4v4M13.5 2.5 9 7" />
    <path className="ic-a2" d="M6.5 13.5h-4v-4M2.5 13.5 7 9" />
  </svg>
);
