import type { ComponentType } from 'react';
import {
  IconAlert,
  IconArrange,
  IconCheck,
  IconChevronDown,
  IconChevronLeft,
  IconChevronRight,
  IconChevronUp,
  IconEdit,
  IconEye,
  IconEyeOff,
  IconGrip,
  IconInfo,
  IconMax,
  IconMin,
  IconMinus,
  IconMore,
  IconPlus,
  IconRestore,
  IconSearch,
  IconTrash,
  IconX,
  Star4,
} from '../../src/icons';
import type { IconProps } from '../../src/icons';

/* 图标页、图标按钮页用的图标清单：和 @luoli/ui/icons 的 22 个一一对应（测试里对着库的转出核对），键就是组件名 */
export const ICON_LIST = [
  ['Star4', Star4],
  ['IconMin', IconMin],
  ['IconMax', IconMax],
  ['IconRestore', IconRestore],
  ['IconArrange', IconArrange],
  ['IconGrip', IconGrip],
  ['IconCheck', IconCheck],
  ['IconX', IconX],
  ['IconSearch', IconSearch],
  ['IconEye', IconEye],
  ['IconEyeOff', IconEyeOff],
  ['IconPlus', IconPlus],
  ['IconMinus', IconMinus],
  ['IconMore', IconMore],
  ['IconChevronUp', IconChevronUp],
  ['IconChevronDown', IconChevronDown],
  ['IconChevronLeft', IconChevronLeft],
  ['IconChevronRight', IconChevronRight],
  ['IconAlert', IconAlert],
  ['IconInfo', IconInfo],
  ['IconEdit', IconEdit],
  ['IconTrash', IconTrash],
] as const satisfies readonly (readonly [string, ComponentType<IconProps>])[];

export type IconName = (typeof ICON_LIST)[number][0];

/** 按组件名取图标 */
export function iconOf(name: string): ComponentType<IconProps> {
  return ICON_LIST.find(([n]) => n === name)?.[1] ?? Star4;
}
