import type { ReactNode } from 'react';
import { Chevron } from '../controls/Chevron';

/** pill 药丸（操作菜单用）、slot 槽（选值的、钮上写着「现在选的是哪个」的用） */
export type DropdownKind = 'pill' | 'slot';
/** 尺寸，和库的按钮 Button 的四档一样 */
export type DropdownSize = 'xs' | 'sm' | 'md' | 'lg';

/** 下拉钮里的东西：内容加小箭头。样子见 dropdown.css */
export function DropdownFace({ children }: { children?: ReactNode }) {
  return (
    <>
      <span className="ll-dd-main">{children}</span>
      <Chevron dir="down" className="ll-dd-chev" />
    </>
  );
}
