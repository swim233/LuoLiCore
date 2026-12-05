import type { CSSProperties, ReactNode } from 'react';
import { LitLayers } from '../../src/lit';

/* 舞台：对比块、示例的底。两种：
   - page：页面底（--ll-bg）；
   - lit：光面（库的 .ll-lit 加两层加细线），面板里的窗口现在是这个，示例默认摆在它上面。不挪的光面：一页里小舞台有十几二十个，光都在挪太吵、也费。
   光面的抖动贴图由 main.tsx 启动时调 startLitGrain() 画好。讲夜空窗口的底这种面本身的地方（「面」页、「变量」页）不用舞台的底，自己写 .ll-sky。
   舞台自己的圆角、不要外阴影、光面的参数写在 showcase.css 里 */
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
      className={`sc-stage is-${kind}${kind === 'lit' ? ' ll-lit' : ''} ${className}`}
      data-stage={kind}
      data-lit-still={kind === 'lit' ? '' : undefined}
      style={style}
    >
      {kind === 'lit' && <LitLayers />}
      {children}
      {kind === 'lit' && <i className="ll-lit-line" aria-hidden="true" />}
    </div>
  );
}
