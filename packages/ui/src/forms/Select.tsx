import { Select as BaseSelect } from '@base-ui/react/select';
import { Fragment, useMemo, useState } from 'react';
import type { ReactNode, Ref } from 'react';
import { cx } from '../controls/cx';
import { IconCheck } from '../icons';
import { closedGuard } from '../overlay/closed-guard';
import { DropdownFace } from '../overlay/dropdown';
import { positionerInContainer, renderPlaced } from '../overlay/placed';
import { useFormConfig } from './config';
import type { FormSize } from './config';

/* 下拉选择 Select：Base UI 的 Select（键盘、输入首字母跳到那一项、读屏的 listbox 角色、接 Field 的校验和表单提交都是它给的）。
   打开它的钮就是库的下拉钮的「槽」（.ll-dd，data-kind='slot'）加小箭头，浮层和菜单同一套样子（.ll-menu、.ll-menu-item），当前项右边多一个勾。
   - 选项：options 是 { value, label, disabled?, hint? } 的数组；要分组就给 { label, options } 的数组（标题是组名，组之间有一道细线）；
   - 选项多了：浮层高度限在可用高度里，里面滚（库的细滚动条）；
   - 位置：在钮的下面，放不下整块就换到上面，不翻到左右；至少和钮一样宽，靠钮的右边对齐。Base UI 的 Select 默认让浮层盖住钮、
     把选中那一项和钮上的字对齐（alignItemWithTrigger），这里关掉；
   - 不是模态的（modal=false）：页面不锁滚动、不因为浮层多出一条滚动条而抖，和菜单一致；
   - placeholder：没选时钮上写的字（淡色）；value 是选项的 value，没选是 null；onValueChange 只给新的 value。
   其余属性（name、required、disabled、readOnly、id、aria-label……）见 Base UI。 */
export interface SelectOption {
  value: string;
  label: ReactNode;
  disabled?: boolean;
  /** 右边的小字（说明、快捷键……） */
  hint?: ReactNode;
}
export interface SelectGroup {
  label: string;
  options: readonly SelectOption[];
}
export type SelectItems = readonly (SelectOption | SelectGroup)[];

const isGroup = (x: SelectOption | SelectGroup): x is SelectGroup => 'options' in x;

/** 把选项（可能带分组）摊平成一维：Base UI 用它把 value 对到 label */
export function flattenOptions(items: SelectItems): SelectOption[] {
  return items.flatMap((x) => (isGroup(x) ? [...x.options] : [x]));
}

export interface SelectProps {
  options: SelectItems;
  value?: string | null;
  defaultValue?: string | null;
  onValueChange?: (value: string | null) => void;
  placeholder?: string;
  size?: FormSize;
  className?: string;
  invalid?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  required?: boolean;
  name?: string;
  id?: string;
  'aria-label'?: string;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** 浮层放哪（默认 <body>） */
  container?: HTMLElement | null | React.RefObject<HTMLElement | null>;
  ref?: Ref<HTMLButtonElement>;
}

type Nav = 'keyboard' | 'pointer';

function SelectPopup({
  nav,
  setNav,
  children,
}: {
  nav: Nav;
  setNav: (nav: Nav) => void;
  children: ReactNode;
}) {
  return (
    <BaseSelect.Popup
      className="ll-pop ll-menu ll-select-popup ll-scrollbar"
      data-nav={nav}
      onKeyDown={() => setNav('keyboard')}
      onPointerMove={(e) => {
        if (e.pointerType === 'mouse' && (e.movementX !== 0 || e.movementY !== 0))
          setNav('pointer');
      }}
      onPointerDown={() => setNav('pointer')}
      {...closedGuard}
    >
      <BaseSelect.List className="ll-menu-group">{children}</BaseSelect.List>
    </BaseSelect.Popup>
  );
}

function Item({ o }: { o: SelectOption }) {
  return (
    <BaseSelect.Item value={o.value} disabled={o.disabled} className="ll-menu-item ll-select-item">
      <BaseSelect.ItemText className="ll-menu-label">{o.label}</BaseSelect.ItemText>
      {o.hint != null && <span className="ll-menu-hint">{o.hint}</span>}
      <BaseSelect.ItemIndicator className="ll-menu-tick">
        <IconCheck />
      </BaseSelect.ItemIndicator>
    </BaseSelect.Item>
  );
}

const COLLISION = { fallbackAxisSide: 'none' } as const;

export function Select({
  options,
  value,
  defaultValue,
  onValueChange,
  placeholder,
  size,
  className,
  invalid,
  disabled,
  readOnly,
  required,
  name,
  id,
  'aria-label': ariaLabel,
  open,
  defaultOpen,
  onOpenChange,
  container,
  ref,
}: SelectProps) {
  const cfg = useFormConfig({ size });
  /* 最近一次输入是谁（同菜单，见 Menu.tsx）。打开时选中的那一项就是高亮的，所以要从怎么打开的算起：鼠标点开的不画键盘的框 */
  const [nav, setNav] = useState<Nav>('keyboard');
  const flat = useMemo(() => flattenOptions(options), [options]);
  return (
    <BaseSelect.Root
      modal={false}
      items={flat}
      value={value}
      defaultValue={defaultValue}
      onValueChange={(v) => onValueChange?.(v as string | null)}
      disabled={disabled}
      readOnly={readOnly}
      required={required}
      name={name}
      id={id}
      open={open}
      defaultOpen={defaultOpen}
      onOpenChange={(o, { event }) => {
        const byMouse = event instanceof MouseEvent && (event.type !== 'click' || event.detail > 0);
        if (o) setNav(byMouse ? 'pointer' : 'keyboard');
        onOpenChange?.(o);
      }}
    >
      <SelectTrigger
        ref={ref}
        size={cfg.size}
        className={className}
        invalid={invalid}
        placeholder={placeholder}
        ariaLabel={ariaLabel}
      />
      <BaseSelect.Portal container={container}>
        <BaseSelect.Positioner
          className="ll-menu-pos"
          render={renderPlaced}
          alignItemWithTrigger={false}
          side="bottom"
          align="end"
          sideOffset={6}
          collisionPadding={12}
          collisionAvoidance={COLLISION}
          style={positionerInContainer(container)}
        >
          <SelectPopup nav={nav} setNav={setNav}>
            {options.map((x, i) =>
              isGroup(x) ? (
                <Fragment key={`g${i}`}>
                  {i > 0 && <BaseSelect.Separator className="ll-menu-sep" />}
                  <BaseSelect.Group className="ll-menu-group">
                    <BaseSelect.GroupLabel className="ll-menu-group-label">
                      {x.label}
                    </BaseSelect.GroupLabel>
                    {x.options.map((o) => (
                      <Item key={o.value} o={o} />
                    ))}
                  </BaseSelect.Group>
                </Fragment>
              ) : (
                <Item key={x.value} o={x} />
              ),
            )}
          </SelectPopup>
        </BaseSelect.Positioner>
      </BaseSelect.Portal>
    </BaseSelect.Root>
  );
}

function SelectTrigger({
  size,
  className,
  invalid,
  placeholder,
  ariaLabel,
  ref,
}: {
  size: FormSize;
  className?: string;
  invalid?: boolean;
  placeholder?: string;
  ariaLabel?: string;
  ref?: Ref<HTMLButtonElement>;
}) {
  return (
    <BaseSelect.Trigger
      ref={ref}
      className={cx('ll-dd ll-select', className)}
      data-kind="slot"
      data-size={size}
      data-invalid={invalid ? '' : undefined}
      aria-label={ariaLabel}
      aria-invalid={invalid ? true : undefined}
    >
      <DropdownFace>
        <BaseSelect.Value placeholder={placeholder} />
      </DropdownFace>
    </BaseSelect.Trigger>
  );
}
