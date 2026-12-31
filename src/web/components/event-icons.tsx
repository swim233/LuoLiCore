import type { ReactNode } from 'react';

/* 时间线里的几个图标：任务、监听、worker、插件。样子在 log-parts.css 的 .evr-ic */
const icon = (body: ReactNode) => () => (
  <svg className="evr-ic" viewBox="0 0 24 24" aria-hidden="true">
    {body}
  </svg>
);

export const IconClock = icon(
  <>
    <circle cx="12" cy="12" r="7.5" />
    <path d="M12 8v4.5l3 1.5" />
  </>,
);
export const IconWatch = icon(
  <>
    <path d="M4 12c2.2-3.7 4.9-5.5 8-5.5s5.8 1.8 8 5.5c-2.2 3.7-4.9 5.5-8 5.5S6.2 15.7 4 12z" />
    <circle cx="12" cy="12" r="2.2" />
  </>,
);
export const IconFork = icon(
  <>
    <circle cx="7" cy="6.5" r="2" />
    <circle cx="7" cy="17.5" r="2" />
    <circle cx="17" cy="9.5" r="2" />
    <path d="M7 8.5v7M17 11.5c0 3-6 2-9.2 4.3" />
  </>,
);
export const IconArrow = icon(<path d="M5 12H18M12.5 6.5L18 12l-5.5 5.5" />);
