import { useRef } from 'react';
import type { CSSProperties, ReactNode, RefObject } from 'react';

/* 浮层类各页共用的舞台零件：一块带定位的区域，浮层（container）画在这一块里面。
   带浮层的组件在舞台里按原大小摆（zoom 1），浮层留在舞台里，不被舞台的放大带歪，鼠标移到浮层上也算在舞台里；
   宽度不超过舞台宽（--sp-fit），高度由页面定；对话框页例外：这一块不占尺寸，遮罩铺满整个舞台。 */
export function OvlBox({
  w,
  h,
  align = 'center',
  dialog,
  children,
}: {
  /** 宽度上限（像素）；对话框页不用 */
  w?: number;
  /** 高度（像素）；对话框页不用 */
  h?: number;
  /** 触发的钮摆在哪：偏上、居中 */
  align?: 'top' | 'center';
  /** 放对话框：遮罩和定位容器改成铺满整个舞台（库里写的是铺满视口），这一块自己不占尺寸 */
  dialog?: boolean;
  children: (box: RefObject<HTMLDivElement | null>) => ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  return (
    <div
      className="sp-ovl"
      ref={box}
      data-align={align}
      data-dialog={dialog ? '' : undefined}
      style={
        {
          '--sp-ovl-w': w === undefined ? undefined : `${w}px`,
          '--sp-ovl-h': h === undefined ? undefined : `${h}px`,
        } as CSSProperties
      }
    >
      {children(box)}
    </div>
  );
}
