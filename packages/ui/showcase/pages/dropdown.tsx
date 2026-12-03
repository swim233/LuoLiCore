import { IconMore } from '../../src/icons';
import {
  Menu,
  MenuButton,
  MenuContent,
  MenuItem,
  Popover,
  PopoverButton,
  PopoverContent,
  PopoverDescription,
} from '../../src/overlay';
import type { DropdownKind, DropdownSize } from '../../src/overlay';
import { OvlBox } from './overlay-common';
import { jsxOpen } from './jsx';
import { menuButtonTable, popoverButtonTable } from './overlay-tables';
import { definePage, named } from './types';
import type { Control, ValuesOf } from './types';

/* 下拉钮的页面定义：这一页讲的是钮本身（MenuButton、PopoverButton），打开的是菜单还是弹出框由「打开」选。带浮层的组件，舞台里按原大小摆，
   浮层画在舞台里（container），钮偏上，下面留出地方让浮层长开。「展开」是受控的 open，是演示和舞台之间传的状态（hidden）。
   自动演示：指针挪到钮上、打开（长开）、收起，换成槽再来一遍，再换成小一号的弹出框；规矩照下拉选择页（popup、restore）。 */

const controls = [
  {
    key: 'kind',
    label: '样式',
    kind: 'seg',
    options: [
      ['pill', 'pill'],
      ['slot', 'slot'],
    ],
    init: 'pill',
  },
  {
    key: 'size',
    label: '尺寸',
    kind: 'seg',
    options: [
      ['xs', 'xs'],
      ['sm', 'sm'],
      ['md', 'md'],
      ['lg', 'lg'],
    ],
    init: 'md',
  },
  { key: 'icon', label: '只有图标', kind: 'switch', init: false },
  { key: 'text', label: '文字', kind: 'text', init: '更多操作' },
  {
    key: 'opens',
    label: '浮层',
    kind: 'seg',
    options: [
      ['menu', '菜单'],
      ['popover', '弹出框'],
    ],
    init: 'menu',
  },
  { key: 'disabled', label: '禁用', kind: 'switch', init: false },
  { key: 'open', label: '展开', kind: 'switch', init: false, hidden: true },
] as const satisfies readonly Control[];
export type DropdownValues = ValuesOf<typeof controls>;

/** 用法的几行：和默认值一样的属性不写（样式 pill、尺寸 md） */
export function dropdownUsage(v: DropdownValues): string {
  const menu = v.opens === 'menu';
  const name = menu ? 'MenuButton' : 'PopoverButton';
  const attrs = [
    v.kind === 'slot' ? 'kind="slot"' : null,
    v.size === 'md' ? null : `size="${v.size}"`,
    v.icon ? 'icon' : null,
    v.icon ? 'aria-label="更多"' : null,
    v.disabled ? 'disabled' : null,
  ].filter((a) => a !== null);
  return [
    menu ? '<Menu>' : '<Popover>',
    ...jsxOpen(name, attrs, 2),
    v.icon ? '    <IconMore />' : `    ${v.text}`,
    `  </${name}>`,
    ...(menu
      ? [
          '  <MenuContent>',
          '    <MenuItem>新建对话</MenuItem>',
          '    <MenuItem>搜索</MenuItem>',
          '    <MenuItem tone="danger">',
          '      删除此会话',
          '    </MenuItem>',
          '  </MenuContent>',
        ]
      : [
          '  <PopoverContent>',
          '    <PopoverDescription>',
          '      每天 08:00 说说天气',
          '    </PopoverDescription>',
          '  </PopoverContent>',
        ]),
    menu ? '</Menu>' : '</Popover>',
  ].join('\n');
}

export const dropdownPage = definePage({
  zoom: 1,
  controls,
  stageHeight: 420,
  preset: 'size',
  related: ['menu', 'popover', 'button'],
  blurb: '打开菜单或弹出框',
  script: [
    { wait: 900, to: { sel: '.ll-dd' } },
    { wait: 700, press: true, popup: true, set: { open: true } },
    { wait: 2000 },
    { wait: 800, press: true, set: { open: false }, restore: true },
    { wait: 1000, to: { sel: '.ll-dd' }, set: { kind: 'slot', text: '星空观测站' } },
    { wait: 700, press: true, popup: true, set: { open: true } },
    { wait: 2000 },
    { wait: 800, press: true, set: { open: false }, restore: true },
    {
      wait: 1000,
      to: { sel: '.ll-dd' },
      set: { kind: 'pill', text: '3 个任务', opens: 'popover', size: 'sm' },
    },
    { wait: 700, press: true, popup: true, set: { open: true } },
    { wait: 1800 },
    { wait: 800, press: true, set: { open: false }, restore: true },
    { wait: 800, to: 'away', set: { text: '更多操作', opens: 'menu', size: 'md' } },
  ],
  Stage: ({ v, set }) => (
    <OvlBox w={460} h={340} align="top">
      {(box) => {
        const props = {
          kind: v.kind as DropdownKind,
          size: v.size as DropdownSize,
          icon: v.icon,
          disabled: v.disabled,
          'aria-label': v.icon ? '更多' : undefined,
        };
        const face = v.icon ? <IconMore /> : v.text;
        return v.opens === 'menu' ? (
          <Menu open={v.open} onOpenChange={(open) => set({ open })}>
            <MenuButton {...props}>{face}</MenuButton>
            <MenuContent container={box}>
              <MenuItem>新建对话</MenuItem>
              <MenuItem>搜索</MenuItem>
              <MenuItem tone="danger">删除此会话</MenuItem>
            </MenuContent>
          </Menu>
        ) : (
          <Popover open={v.open} onOpenChange={(open) => set({ open })}>
            <PopoverButton {...props}>{face}</PopoverButton>
            <PopoverContent container={box}>
              <PopoverDescription>每天 08:00 说说天气</PopoverDescription>
            </PopoverContent>
          </Popover>
        );
      }}
    </OvlBox>
  ),
  imports: (v) => {
    const menu = v.opens === 'menu';
    return [
      v.icon ? `import { IconMore } from '@luoli/ui/icons';` : null,
      'import {',
      menu ? '  Menu,' : '  Popover,',
      menu ? '  MenuButton,' : '  PopoverButton,',
      menu ? '  MenuContent,' : '  PopoverContent,',
      menu ? '  MenuItem,' : '  PopoverDescription,',
      `} from '@luoli/ui/overlay';`,
    ]
      .filter((line) => line !== null)
      .join('\n');
  },
  usage: dropdownUsage,
  tables: [named('MenuButton', menuButtonTable), named('PopoverButton', popoverButtonTable)],
});
