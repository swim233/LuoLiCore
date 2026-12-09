import { Tabs as BaseTabs } from '@base-ui/react/tabs';
import { useEffect, useState } from 'react';
import { cx } from './cx';

/* 标签页：Base UI 的 Tabs 打底（键盘走法、roving tabindex、aria-selected / aria-controls / role 都是它给的），这里只加类名和样子。
   - 方向键在标签之间走（横排左右、orientation="vertical" 时上下），Home、End 到两头，只有选中的那个在 Tab 键的顺序里；
   - 默认方向键只挪焦点，回车或空格才选中（Base UI 的做法）；TabList 的 activateOnFocus 原样透出，走到就选中；
   - 根 Tabs 渲染一个 <div>（多包的一层，没有任何样式）；要不要 TabPanel、内容区怎么摆由用的地方定；
   - 面板（TabPanel）：里面有能用 Tab 键走到的东西（按钮、输入框、链接……）时，面板自己不进 Tab 的顺序（tabindex -1）；
     里面没有（空的状态、只有文字的页）时面板自己进（tabindex 0，读屏和键盘用户才够得着内容），走到它时画库统一的焦点框（画在面板里面，免得被外面裁掉）；
   - 入口加载时不碰 DOM。样式见 controls/tabs.css。 */
export type TabsProps = Omit<BaseTabs.Root.Props, 'className'> & { className?: string };
export function Tabs({ className, ...rest }: TabsProps) {
  return <BaseTabs.Root className={cx('ll-tabs', className)} {...rest} />;
}

export type TabListProps = Omit<BaseTabs.List.Props, 'className'> & {
  className?: string;
  /** 不写是药丸一排（顶栏的标签条）；row 是右栏里的标签页（一行 56 高、下面一道细线）；side 是侧栏（竖排，一项一整行） */
  variant?: 'row' | 'side';
};
export function TabList({ variant, className, ...rest }: TabListProps) {
  return (
    <BaseTabs.List className={cx('ll-tabs-list', className)} data-variant={variant} {...rest} />
  );
}

export type TabProps = Omit<BaseTabs.Tab.Props, 'className'> & {
  className?: string;
  /** 不写是高 32；sm 是更紧凑的一种（高 26） */
  size?: 'sm';
};
export function Tab({ size, className, ...rest }: TabProps) {
  return <BaseTabs.Tab className={cx('ll-tab', className)} data-size={size} {...rest} />;
}

export type TabPanelProps = Omit<BaseTabs.Panel.Props, 'className'> & { className?: string };
/** 一块里面有没有能用 Tab 键走到的东西（不算被禁用的、tabindex 为负的、藏起来的和 inert 里面的；aria-disabled 的钮还能聚焦，算） */
const TABBABLE =
  'a[href], button, input, select, textarea, summary, [tabindex], [contenteditable="true"]';
export function hasTabbable(root: HTMLElement): boolean {
  for (const el of root.querySelectorAll<HTMLElement>(TABBABLE)) {
    if (el.matches(':disabled') || el.tabIndex < 0) continue;
    if (el.matches('input[type="hidden"]') || el.closest('[hidden], [inert]')) continue;
    return true;
  }
  return false;
}

export function TabPanel({ className, ...rest }: TabPanelProps) {
  /* 没选中的面板挂载时 Base UI 不渲染它的元素（选中了才有）：用回调 ref 记着元素，元素出现、换掉时重新盯，
     不能只在挂载时盯一次（那时拿不到元素，之后再选中也不会重跑） */
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const [own, setOwn] = useState(true);
  /* 里面的东西会变（列表出来、按钮禁用）：盯着子树，变了重新看一次 */
  useEffect(() => {
    if (!el) return;
    const check = () => setOwn(!hasTabbable(el));
    check();
    const mo = new MutationObserver(check);
    mo.observe(el, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['disabled', 'tabindex', 'hidden', 'inert', 'href'],
    });
    return () => mo.disconnect();
  }, [el]);
  return (
    <BaseTabs.Panel
      ref={setEl}
      className={cx('ll-tab-panel', className)}
      tabIndex={own ? 0 : -1}
      {...rest}
    />
  );
}
