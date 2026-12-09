import type { ElementType, HTMLAttributes, ReactNode } from 'react';
import { Chevron } from './Chevron';
import { cx } from './cx';

export type TitleLevel = 'page' | 'col' | 'sec' | 'nav' | 'card';

export interface TitleProps extends Omit<HTMLAttributes<HTMLElement>, 'title'> {
  /** 哪一种：page 页面（17/600）、col 栏（15/600）、sec 小节（12/600，可带计数和折叠）、nav 导航里分组的小字（11/500）、card 卡片和窗口（13/600，前面一个部件色的点） */
  level: TitleLevel;
  /** 渲染成的标签：不写，page 是 h2、col 是 h3、sec 是 h4、nav 和 card 是 div */
  as?: ElementType;
  /** 右边的计数（只有 sec 有）：12/400、最淡 */
  count?: ReactNode;
  /** 部件色（card 前面的点；任何 CSS 颜色，也可以是 var(…)） */
  hue?: string;
  /** 能折叠的小节（只有 sec）：写了就是一个按钮，前面带一个小箭头（挂在线的外面，字仍对在线上）；expanded 是现在展开着没有 */
  expanded?: boolean;
  onToggle?: () => void;
  children?: ReactNode;
}

const DEFAULT_TAG: Record<TitleLevel, ElementType> = {
  page: 'h2',
  col: 'h3',
  sec: 'h4',
  nav: 'div',
  card: 'div',
};

/* 标题：五种，样式见 controls/title.css。小节的标题下面不带线；折叠的箭头挂在线的外面 */
export function Title({
  level,
  as,
  count,
  hue,
  expanded,
  onToggle,
  className,
  style,
  children,
  ...rest
}: TitleProps) {
  const Tag = as ?? DEFAULT_TAG[level];
  const foldable = level === 'sec' && expanded !== undefined;
  const text = foldable ? (
    <button type="button" className="ll-title-fold" aria-expanded={expanded} onClick={onToggle}>
      <Chevron />
      <span>{children}</span>
    </button>
  ) : (
    children
  );
  return (
    <Tag
      className={cx('ll-title', className)}
      data-level={level}
      style={hue != null ? { ['--ll-title-c' as string]: hue, ...style } : style}
      {...rest}
    >
      {text}
      {level === 'sec' && count != null && <span className="ll-title-count">{count}</span>}
    </Tag>
  );
}

/* 计数：跟在标题、名字后面的数（12、最淡、等宽数字）：窗口标题栏的「会话 14 个」、栏头、一行里的小字 */
export function Count({ className, ...rest }: HTMLAttributes<HTMLSpanElement>) {
  return <span className={cx('ll-count', className)} {...rest} />;
}
