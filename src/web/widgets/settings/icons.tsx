import type { ReactNode } from 'react';

/* 只有设置里用的几个图标：线宽、画布和组件库的一样 */

const Line = ({ size = 18, children }: { size?: number; children: ReactNode }) => (
  <svg
    viewBox="0 0 24 24"
    width={size}
    height={size}
    fill="none"
    stroke="currentColor"
    strokeWidth={1.6}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    {children}
  </svg>
);

export const IconKey = () => (
  <Line>
    <circle cx="8" cy="12" r="3.5" />
    <path d="M11.5 12H20M17 12v3M14.5 12v2" />
  </Line>
);
export const IconUser = () => (
  <Line>
    <circle cx="12" cy="9" r="3.2" />
    <path d="M5.5 19c.8-3.4 3.2-5 6.5-5s5.7 1.6 6.5 5" />
  </Line>
);
export const IconUsers = () => (
  <Line>
    <circle cx="9" cy="9.3" r="2.9" />
    <path d="M3.7 18.5c.6-3.1 2.5-4.6 5.3-4.6s4.7 1.5 5.3 4.6M15 6.6a2.8 2.8 0 0 1 0 5.4M16.7 14.2c2 .5 3.2 1.9 3.7 4.3" />
  </Line>
);
