import type { CSSProperties, ReactNode } from 'react';

/* 舞台：对比块、示例的底。两种：page 是页面底（--ll-bg），lit 是一块面（库的 .ll-face），面板里的卡片是这个，示例默认摆在它上面 */
export type StageKind = 'page' | 'lit';

export function Stage({
  kind = 'lit',
  className = '',
  style,
  children,
}: {
  kind?: StageKind;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}) {
  return (
    <div
      className={`sc-stage is-${kind}${kind === 'lit' ? ' ll-face' : ''} ${className}`}
      data-stage={kind}
      style={style}
    >
      {children}
    </div>
  );
}
