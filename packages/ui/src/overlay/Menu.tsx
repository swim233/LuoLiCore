import { Menu as BaseMenu } from '@base-ui/react/menu';
import { useState } from 'react';
import type { ReactNode } from 'react';
import { cx } from '../controls/cx';
import { IconCheck } from '../icons';
import { closedGuard } from './closed-guard';
import { DropdownFace } from './dropdown';
import { positionerInContainer, renderPlaced } from './placed';
import type { DropdownKind, DropdownSize } from './dropdown';

/* 下拉菜单：Base UI 的 Menu 打底（方向键、到头循环、Home / End、输入首字母跳转、Esc、Enter 和空格、焦点进出、role="menu"、aria-expanded 都是它给的），
   这里加类名、样子和悬停、键盘两种高亮。菜单出现在钮的下面（放不下就换到上面），淡入加平移 8。
   - Menu：根。modal 默认改成 false（Base UI 默认 true，会锁页面滚动、让外面的东西不接指针；菜单不该这样）；其余 props 原样给 Base UI；
   - MenuButton：库的下拉钮（kind、size、icon 见 dropdown.css），小箭头库自己加；
   - MenuTrigger：渲染 <button>，没有样式（要库的按钮就 render={<Button … />}）；createMenuHandle：触发按钮不在根里面时用；
   - MenuContent：Portal、Positioner、Popup 合成一个，默认 side="bottom"、align="start"、sideOffset 6、collisionPadding 12；container 指到某个元素里，菜单就留在里面；
   - MenuItem：lead（右边的图标）、hint（右边的小字）、tone="danger"、current（「现在就在这一项」，写成 aria-current），其余透传；
     MenuCheckboxItem、MenuRadioGroup、MenuRadioItem：选中时右边一个勾，点一下默认不关菜单（Base UI 的默认：勾选项、单选项的 closeOnClick 默认 false，只有普通的 MenuItem 默认 true）；
     MenuSeparator、MenuGroup、MenuGroupLabel。
   - 没有做：子菜单、带输入框筛选的菜单、右键菜单。
   悬停和键盘高亮的并存：
   - Base UI 的「鼠标移过去就高亮那一项」保持打开（highlightItemOnHover），所以鼠标停在一项上再按方向键，是从那一项接着走；
   - 两种高亮不同时出现：菜单（Popup）上有 data-nav，最近一次输入是键盘（方向键、Home、End、输入字母）就是 keyboard，是鼠标挪动（真的动了才算，
     布局变了浏览器补发的不算）或按下就是 pointer。keyboard 时走到的那一项（data-highlighted）画一圈框、悬停不画；pointer 时反过来。
     刚打开时是 keyboard：键盘打开时第一项马上有框，鼠标打开时本来就没有高亮的项。
   样子见 menu.css。入口加载时不碰 DOM。 */
export function Menu<Payload = unknown>(props: BaseMenu.Root.Props<Payload>) {
  return <BaseMenu.Root<Payload> modal={false} {...props} />;
}
export const MenuTrigger = BaseMenu.Trigger;
export const createMenuHandle = BaseMenu.createHandle;

export type MenuButtonProps = Omit<BaseMenu.Trigger.Props, 'className' | 'children'> & {
  /** pill 药丸（默认）、slot 槽 */
  kind?: DropdownKind;
  size?: DropdownSize;
  /** 钮上只有一个图标 */
  icon?: boolean;
  className?: string;
  children?: ReactNode;
};
/** 下拉钮：打开菜单用，放在 <Menu> 里面 */
export function MenuButton({
  kind = 'pill',
  size = 'md',
  icon,
  className,
  children,
  ...rest
}: MenuButtonProps) {
  return (
    <BaseMenu.Trigger
      className={cx('ll-dd', className)}
      data-kind={kind}
      data-size={size}
      data-icon={icon ? '' : undefined}
      {...rest}
    >
      <DropdownFace>{children}</DropdownFace>
    </BaseMenu.Trigger>
  );
}

type PositionerKeys =
  | 'side'
  | 'align'
  | 'sideOffset'
  | 'alignOffset'
  | 'collisionPadding'
  | 'collisionAvoidance'
  | 'collisionBoundary'
  | 'anchor'
  | 'sticky'
  | 'positionMethod'
  | 'disableAnchorTracking';

/* 键盘在挪高亮的键：方向键、Home、End、翻页，和输入首字母（单个字符，不带 Ctrl / Meta / Alt） */
const isNavKey = (e: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean }) =>
  /^(Arrow(Up|Down|Left|Right)|Home|End|Page(Up|Down))$/.test(e.key) ||
  (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey);

type PopupProps = Omit<BaseMenu.Popup.Props, 'className'> & { className?: string };

function MenuPopup({ className, onKeyDown, onPointerMove, onPointerDown, ...rest }: PopupProps) {
  const [nav, setNav] = useState<'keyboard' | 'pointer'>('keyboard');
  return (
    <BaseMenu.Popup
      className={cx('ll-pop ll-menu ll-scrollbar', className)}
      data-nav={nav}
      onKeyDown={(e) => {
        if (isNavKey(e)) setNav('keyboard');
        onKeyDown?.(e);
      }}
      onPointerMove={(e) => {
        if (e.pointerType === 'mouse' && (e.movementX !== 0 || e.movementY !== 0))
          setNav('pointer');
        onPointerMove?.(e);
      }}
      onPointerDown={(e) => {
        setNav('pointer');
        onPointerDown?.(e);
      }}
      {...closedGuard}
      {...rest}
    />
  );
}

export type MenuContentProps = PopupProps &
  Pick<BaseMenu.Positioner.Props, PositionerKeys> &
  Pick<BaseMenu.Portal.Props, 'container'>;

export function MenuContent({
  side = 'bottom',
  align = 'start',
  sideOffset = 6,
  alignOffset,
  collisionPadding = 12,
  collisionAvoidance,
  collisionBoundary,
  anchor,
  sticky,
  positionMethod,
  disableAnchorTracking,
  container,
  ...rest
}: MenuContentProps) {
  return (
    <BaseMenu.Portal container={container}>
      <BaseMenu.Positioner
        className="ll-menu-pos"
        render={renderPlaced}
        side={side}
        align={align}
        sideOffset={sideOffset}
        alignOffset={alignOffset}
        collisionPadding={collisionPadding}
        collisionAvoidance={collisionAvoidance}
        collisionBoundary={collisionBoundary}
        anchor={anchor}
        sticky={sticky}
        positionMethod={positionMethod}
        disableAnchorTracking={disableAnchorTracking}
        style={positionerInContainer(container, positionMethod)}
      >
        <MenuPopup {...rest} />
      </BaseMenu.Positioner>
    </BaseMenu.Portal>
  );
}

interface ItemExtras {
  className?: string;
  /** 右边的图标（@luoli/ui/icons 里的，15px） */
  lead?: ReactNode;
  /** 右边的小字：时间、快捷键…… */
  hint?: ReactNode;
  /** danger：危险的操作，字是危险色 */
  tone?: 'danger';
  children?: ReactNode;
}

function ItemBody({ lead, hint, children }: Pick<ItemExtras, 'lead' | 'hint' | 'children'>) {
  return (
    <>
      {lead != null && (
        <span className="ll-menu-lead" aria-hidden="true">
          {lead}
        </span>
      )}
      <span className="ll-menu-label">{children}</span>
      {hint != null && <span className="ll-menu-hint">{hint}</span>}
    </>
  );
}

export type MenuItemProps = Omit<BaseMenu.Item.Props, 'className' | 'children'> &
  ItemExtras & {
    /** 「现在就在这一项」（比如选会话的菜单里当前的会话）：写成 aria-current，底和字亮一档 */
    current?: boolean;
  };
export function MenuItem({
  lead,
  hint,
  tone,
  current,
  className,
  children,
  ...rest
}: MenuItemProps) {
  return (
    <BaseMenu.Item
      className={cx('ll-menu-item', className)}
      data-tone={tone}
      aria-current={current ? 'true' : undefined}
      {...rest}
    >
      <ItemBody lead={lead} hint={hint}>
        {children}
      </ItemBody>
    </BaseMenu.Item>
  );
}

export type MenuCheckboxItemProps = Omit<BaseMenu.CheckboxItem.Props, 'className' | 'children'> &
  ItemExtras;
/** 勾选项：选中时右边一个勾；点一下默认不关菜单（Base UI 的默认，closeOnClick 默认 false），想点完就关写 closeOnClick */
export function MenuCheckboxItem({
  lead,
  hint,
  tone,
  className,
  children,
  ...rest
}: MenuCheckboxItemProps) {
  return (
    <BaseMenu.CheckboxItem className={cx('ll-menu-item', className)} data-tone={tone} {...rest}>
      <ItemBody lead={lead} hint={hint}>
        {children}
      </ItemBody>
      <BaseMenu.CheckboxItemIndicator className="ll-menu-tick" keepMounted>
        <IconCheck />
      </BaseMenu.CheckboxItemIndicator>
    </BaseMenu.CheckboxItem>
  );
}

export type MenuRadioGroupProps = Omit<BaseMenu.RadioGroup.Props, 'className'> & {
  className?: string;
};
/** 单选组：value、onValueChange 在这里，里面放 MenuRadioItem */
export function MenuRadioGroup({ className, ...rest }: MenuRadioGroupProps) {
  return <BaseMenu.RadioGroup className={cx('ll-menu-group', className)} {...rest} />;
}

export type MenuRadioItemProps = Omit<BaseMenu.RadioItem.Props, 'className' | 'children'> &
  ItemExtras;
export function MenuRadioItem({
  lead,
  hint,
  tone,
  className,
  children,
  ...rest
}: MenuRadioItemProps) {
  return (
    <BaseMenu.RadioItem className={cx('ll-menu-item', className)} data-tone={tone} {...rest}>
      <ItemBody lead={lead} hint={hint}>
        {children}
      </ItemBody>
      <BaseMenu.RadioItemIndicator className="ll-menu-tick" keepMounted>
        <IconCheck />
      </BaseMenu.RadioItemIndicator>
    </BaseMenu.RadioItem>
  );
}

export type MenuSeparatorProps = Omit<BaseMenu.Separator.Props, 'className'> & {
  className?: string;
};
export function MenuSeparator({ className, ...rest }: MenuSeparatorProps) {
  return <BaseMenu.Separator className={cx('ll-menu-sep', className)} {...rest} />;
}

export type MenuGroupProps = Omit<BaseMenu.Group.Props, 'className'> & { className?: string };
export function MenuGroup({ className, ...rest }: MenuGroupProps) {
  return <BaseMenu.Group className={cx('ll-menu-group', className)} {...rest} />;
}

export type MenuGroupLabelProps = Omit<BaseMenu.GroupLabel.Props, 'className'> & {
  className?: string;
};
export function MenuGroupLabel({ className, ...rest }: MenuGroupLabelProps) {
  return <BaseMenu.GroupLabel className={cx('ll-menu-group-label', className)} {...rest} />;
}
