import type { HTMLAttributes, ReactNode } from 'react';
import { Chevron } from '../controls/Chevron';
import { cx } from '../controls/cx';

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
  /** 名称按钮的读屏名（旁边的控件读屏名就是名称时，写「关于此项：名称」免得重名）；不写读名称的字 */
  nameLabel?: string;
  /** 控件占满名称下面的一整行（列表、长的输入框、多行输入）：不写时控件在右边、贴身 */
  wide?: boolean;
  /** 这一行的状态（保存中、已保存、尚未保存）：右边控件的前面；wide 时在名称那一行的右边 */
  state?: ReactNode;
  /** 整行宽的一句小字，在控件下面（出错的原因、来源的说明）；右边控件的行里靠右，wide 时靠左 */
  foot?: ReactNode;
  /** 右边的控件 */
  children?: ReactNode;
}

/* 设置行：左边名称和说明，右边是控件；行和行之间一道细线，选中的行上下的线不出。行的底往外多出 10、名称对在栏的线上（放在 ColScroll 里直接用，不用另写负的外边距）。
   名称能点时：名称后面一个最淡的箭头，移上去名称下面出一道线、箭头变亮；改过的点跟在名称后面，名称自己的位置不动。
   wide：控件在名称下面占满一行（state 到名称那一行的右边）；foot：控件下面整行宽的一句小字。样式见 layout/setrow.css */
export function SetRow({
  name,
  desc,
  changed,
  selected,
  onName,
  nameLabel,
  wide,
  state,
  foot,
  className,
  children,
  ...rest
}: SetRowProps) {
  const mark = changed ? <i className="ll-mdot" aria-hidden="true" /> : null;
  return (
    <div
      className={cx('ll-setrow', className)}
      aria-current={selected ? true : undefined}
      data-wide={wide ? '' : undefined}
      {...rest}
    >
      <div className="ll-setrow-text">
        {onName ? (
          <button
            type="button"
            className="ll-setname"
            aria-pressed={!!selected}
            aria-label={nameLabel}
            onClick={onName}
          >
            {name}
            {mark}
            <Chevron className="ll-setname-chev" />
          </button>
        ) : (
          <span className="ll-setname">
            {name}
            {mark}
          </span>
        )}
        {desc != null && <div className="ll-setdesc">{desc}</div>}
      </div>
      {state != null && wide && <div className="ll-setrow-state">{state}</div>}
      {(children != null || (state != null && !wide)) && (
        <div className="ll-setrow-ctl">
          {!wide && state}
          {children}
        </div>
      )}
      {foot != null && <div className="ll-setrow-foot">{foot}</div>}
    </div>
  );
}
