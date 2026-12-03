import type { MenuButtonProps, PopoverButtonProps } from '../../src/overlay';
import { propsTable } from './types';

/* 两个下拉钮的属性表：下拉钮、下拉菜单、弹出框三页都讲到它们，写一处、各页引，免得同一个组件在两页上两种写法 */
export const menuButtonTable = propsTable<MenuButtonProps>(
  [
    { name: 'kind', type: `'pill' | 'slot'`, def: `'pill'` },
    { name: 'size', type: `'xs' | 'sm' | 'md' | 'lg'`, def: `'md'` },
    { name: 'icon', type: 'boolean', def: 'false' },
    { name: 'disabled', type: 'boolean', def: 'false' },
    { name: 'className', type: 'string' },
    { name: 'children', type: 'ReactNode' },
  ],
  `Omit<Menu.Trigger.Props, 'className' | 'children'>`,
);

export const popoverButtonTable = propsTable<PopoverButtonProps>(
  [
    { name: 'kind', type: `'pill' | 'slot'`, def: `'pill'` },
    { name: 'size', type: `'xs' | 'sm' | 'md' | 'lg'`, def: `'md'` },
    { name: 'icon', type: 'boolean', def: 'false' },
    { name: 'disabled', type: 'boolean', def: 'false' },
    { name: 'openOnHover', type: 'boolean', def: 'false' },
    { name: 'delay', type: 'number', def: '300' },
    { name: 'closeDelay', type: 'number', def: '0' },
    { name: 'className', type: 'string' },
    { name: 'children', type: 'ReactNode' },
  ],
  `Omit<Popover.Trigger.Props, 'className' | 'children'>`,
);
