import type { HTMLAttributes, Ref } from 'react';

/* 展示页里的一扇小窗口：库的面（.ll-face）。高度和版面由用的地方的类写 */
export function LitWin({
  className = '',
  ...rest
}: { ref?: Ref<HTMLDivElement> } & HTMLAttributes<HTMLDivElement>) {
  return <div {...rest} className={`ll-face sc-litwin ${className}`} />;
}
