import type { HTMLAttributes, ReactNode } from 'react';
import { cx } from '../controls/cx';
import { IconChevronRight } from '../icons';

export interface SetRowProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title' | 'children'> {
  /** 名称（13、第一档） */
  name: ReactNode;
  /** 名称下面的说明（12、第三档） */
  desc?: ReactNode;
  /** 在这里改过：名称后面一个 6 像素的强调色点 */
  changed?: boolean;
  /** 选中（右栏正在看这一项）：强调色 15% 的实底，上下的线不出 */
  selected?: boolean;
  /** 名称能点（点了在右栏看这一项）：名称是个按钮，后面一个最淡的箭头；不写名称就是一段字 */
  onName?: () => void;
  /** 右边的控件 */
  children?: ReactNode;
}

/* 设置行：左边名称和说明，右边是控件；行和行之间一道细线，选中的行上下的线不出。行的底往外多出 10、名称对在栏的线上（放在 ColScroll 里直接用，不用另写负的外边距）。
   名称能点时：名称后面一个最淡的箭头，移上去名称下面出一道线、箭头变亮；改过的点跟在名称后面，名称自己的位置不动。样式见 layout/setrow.css */
export function SetRow({
  name,
  desc,
  changed,
  selected,
  onName,
  className,
  children,
  ...rest
}: SetRowProps) {
  const mark = changed ? <i className="ll-mdot" aria-hidden="true" /> : null;
  return (
    <div
      className={cx('ll-setrow', className)}
      aria-current={selected ? true : undefined}
      {...rest}
    >
      <div className="ll-setrow-text">
        {onName ? (
          <button type="button" className="ll-setname" aria-pressed={!!selected} onClick={onName}>
            {name}
            {mark}
            <IconChevronRight className="ll-setname-chev" />
          </button>
        ) : (
          <span className="ll-setname">
            {name}
            {mark}
          </span>
        )}
        {desc != null && <div className="ll-setdesc">{desc}</div>}
      </div>
      {children != null && <div className="ll-setrow-ctl">{children}</div>}
    </div>
  );
}
