import type { ComponentProps, ReactNode } from 'react';
import { Button } from '../../src/controls';
import { IconPlus, IconSearch, IconX } from '../../src/icons';
import {
  Menu,
  MenuButton,
  MenuCheckboxItem,
  MenuContent,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from '../../src/overlay';
import type {
  MenuCheckboxItemProps,
  MenuContentProps,
  MenuItemProps,
  MenuRadioGroupProps,
  MenuRadioItemProps,
} from '../../src/overlay';
import { OvlBox } from './overlay-common';
import { jsx, jsxOpen, lit, stateDecl } from './jsx';
import { menuButtonTable } from './overlay-tables';
import { definePage, named, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 下拉菜单的页面定义：带浮层的组件，舞台里按原大小摆，菜单画在舞台里（container），舞台高一点、钮居中，上下左右都放得下。
   「展开」是受控的 open，是演示和舞台之间传的状态（hidden）；勾选、单选、当前会话也是舞台里的状态（hidden），用户在菜单里点了会写回。
   自动演示：打开（长开）、指针在几项之间走（悬停的高亮跟着滑）、真的点一项收起；换成勾选的内容，打开、真的点两个勾选项和一个单选项（菜单不收），收起以后值回到开头。
   打开会把焦点放进菜单，收起以后回到钮：演示照下拉选择页的规矩（popup、restore）。 */

const CONVS: readonly (readonly [string, string])[] = [
  ['星空观测站', '14:02'],
  ['周末打球', '昨天'],
  ['读书会', '周二'],
  ['推荐几部科幻小说', '周一'],
];

const controls = [
  {
    key: 'content',
    label: '内容',
    kind: 'select',
    options: [
      ['plain', '平常'],
      ['current', '当前项'],
      ['checks', '勾选'],
      ['groups', '分组'],
    ],
    init: 'plain',
  },
  {
    key: 'side',
    label: '方向',
    kind: 'select',
    options: [
      ['bottom', 'bottom'],
      ['top', 'top'],
      ['right', 'right'],
      ['left', 'left'],
    ],
    init: 'bottom',
  },
  {
    key: 'align',
    label: '对齐',
    kind: 'seg',
    options: [
      ['start', 'start'],
      ['center', 'center'],
      ['end', 'end'],
    ],
    init: 'start',
  },
  { key: 'grow', label: '长开', kind: 'switch', init: true },
  { key: 'open', label: '展开', kind: 'switch', init: false, hidden: true },
  { key: 'time', label: '显示时间', kind: 'switch', init: true, hidden: true },
  { key: 'avatar', label: '显示头像', kind: 'switch', init: false, hidden: true },
  {
    key: 'density',
    label: '密度',
    kind: 'seg',
    options: [
      ['tight', '紧凑'],
      ['std', '标准'],
      ['loose', '宽松'],
    ],
    init: 'std',
    hidden: true,
  },
  {
    key: 'conv',
    label: '当前会话',
    kind: 'seg',
    options: CONVS.map(([title]) => [title, title] as const),
    init: CONVS[0]![0],
    hidden: true,
  },
] as const satisfies readonly Control[];
export type MenuValues = ValuesOf<typeof controls>;

/** 钮上的字：当前项的菜单是选值的，钮上写当前会话；别的写「更多操作」 */
const buttonText = (v: MenuValues): string => (v.content === 'current' ? v.conv : '更多操作');
/** 会长开：打开着的是下拉钮、往上或往下开（不是下拉钮的触发元素、往左右开的照老样子淡入） */
const grows = (v: MenuValues): boolean => v.grow && (v.side === 'top' || v.side === 'bottom');

/** 菜单里的几项：和舞台里一一对上 */
function itemsUsage(v: MenuValues): string[] {
  if (v.content === 'current')
    return [
      '    {CONVS.map(([t, time]) => (',
      '      <MenuItem',
      '        key={t}',
      '        current={t === cur}',
      '        hint={time}',
      '        onClick={() => setCur(t)}',
      '      >',
      '        {t}',
      '      </MenuItem>',
      '    ))}',
      jsx('MenuItem', ['lead={<IconPlus />}'], '新对话', 4),
    ];
  if (v.content === 'checks')
    return [
      jsx('MenuCheckboxItem', ['checked={time}', 'onCheckedChange={setTime}'], '显示时间', 4),
      jsx('MenuCheckboxItem', ['checked={avatar}', 'onCheckedChange={setAvatar}'], '显示头像', 4),
      '    <MenuSeparator />',
      ...jsxOpen('MenuRadioGroup', ['value={density}', 'onValueChange={setDensity}'], 4),
      jsx('MenuGroupLabel', [], '密度', 6),
      jsx('MenuRadioItem', ['value="tight"'], '紧凑', 6),
      jsx('MenuRadioItem', ['value="std"'], '标准', 6),
      jsx('MenuRadioItem', ['value="loose"'], '宽松', 6),
      '    </MenuRadioGroup>',
    ];
  if (v.content === 'groups')
    return [
      '    <MenuGroup>',
      jsx('MenuGroupLabel', [], '会话', 6),
      jsx('MenuItem', [], '新建对话', 6),
      jsx('MenuItem', [], '搜索', 6),
      '    </MenuGroup>',
      '    <MenuSeparator />',
      '    <MenuGroup>',
      jsx('MenuGroupLabel', [], '更多', 6),
      jsx('MenuItem', ['disabled'], '已归档', 6),
      jsx('MenuItem', ['tone="danger"'], '删除此会话', 6),
      '    </MenuGroup>',
    ];
  return [
    jsx('MenuItem', ['lead={<IconPlus />}', 'hint="⌘N"'], '新建对话', 4),
    jsx('MenuItem', ['lead={<IconSearch />}', 'hint="⌘K"'], '搜索', 4),
    jsx('MenuItem', ['disabled'], '已归档', 4),
    jsx('MenuItem', ['tone="danger"', 'lead={<IconX />}'], '删除此会话', 4),
  ];
}

/** 用法的几行：和默认值一样的属性不写（方向 bottom；对齐长开时是 start、不长开时是 center） */
export function menuUsage(v: MenuValues): string {
  const text = buttonText(v);
  const trigger = v.grow
    ? [
        ...jsxOpen('MenuButton', v.content === 'current' ? ['kind="slot"'] : [], 2),
        `    ${v.content === 'current' ? '{cur}' : text}`,
        '  </MenuButton>',
      ]
    : [
        ...jsxOpen('MenuTrigger', ['render={<Button />}'], 2),
        `    ${v.content === 'current' ? '{cur}' : text}`,
        '  </MenuTrigger>',
      ];
  const content = [
    v.side === 'bottom' ? null : `side="${v.side}"`,
    v.align === (grows(v) ? 'start' : 'center') ? null : `align="${v.align}"`,
  ].filter((a) => a !== null);
  const decls =
    v.content === 'current'
      ? [
          'const CONVS = [',
          ...CONVS.map(([title, time]) => `  [${lit(title)}, ${lit(time)}],`),
          '];',
          ...stateDecl('cur', lit(v.conv)),
          '',
        ]
      : v.content === 'checks'
        ? [
            ...stateDecl('time', String(v.time)),
            ...stateDecl('avatar', String(v.avatar)),
            ...stateDecl('density', lit(v.density)),
            '',
          ]
        : [];
  return [
    ...decls,
    '<Menu>',
    ...trigger,
    ...jsxOpen('MenuContent', content, 2),
    ...itemsUsage(v),
    '  </MenuContent>',
    '</Menu>',
  ].join('\n');
}

/** 菜单项的 data-mi：脚本里按它找项 */
function Items({
  v,
  set,
}: {
  v: MenuValues;
  set: (patch: Partial<MenuValues>) => void;
}): ReactNode {
  if (v.content === 'current')
    return (
      <>
        {CONVS.map(([title, time]) => (
          <MenuItem
            key={title}
            current={title === v.conv}
            hint={time}
            onClick={() => set({ conv: title })}
            data-mi={`conv-${title === v.conv ? 'now' : title}`}
          >
            {title}
          </MenuItem>
        ))}
        <MenuItem lead={<IconPlus />} data-mi="new">
          新对话
        </MenuItem>
      </>
    );
  if (v.content === 'checks')
    return (
      <>
        <MenuCheckboxItem checked={v.time} onCheckedChange={(time) => set({ time })} data-mi="time">
          显示时间
        </MenuCheckboxItem>
        <MenuCheckboxItem
          checked={v.avatar}
          onCheckedChange={(avatar) => set({ avatar })}
          data-mi="avatar"
        >
          显示头像
        </MenuCheckboxItem>
        <MenuSeparator />
        <MenuRadioGroup value={v.density} onValueChange={(density) => set({ density })}>
          <MenuGroupLabel>密度</MenuGroupLabel>
          <MenuRadioItem value="tight" data-mi="tight">
            紧凑
          </MenuRadioItem>
          <MenuRadioItem value="std" data-mi="std">
            标准
          </MenuRadioItem>
          <MenuRadioItem value="loose" data-mi="loose">
            宽松
          </MenuRadioItem>
        </MenuRadioGroup>
      </>
    );
  if (v.content === 'groups')
    return (
      <>
        <MenuGroup>
          <MenuGroupLabel>会话</MenuGroupLabel>
          <MenuItem data-mi="new">新建对话</MenuItem>
          <MenuItem data-mi="search">搜索</MenuItem>
        </MenuGroup>
        <MenuSeparator />
        <MenuGroup>
          <MenuGroupLabel>更多</MenuGroupLabel>
          <MenuItem disabled data-mi="archive">
            已归档
          </MenuItem>
          <MenuItem tone="danger" data-mi="delete">
            删除此会话
          </MenuItem>
        </MenuGroup>
      </>
    );
  return (
    <>
      <MenuItem lead={<IconPlus />} hint="⌘N" data-mi="new">
        新建对话
      </MenuItem>
      <MenuItem lead={<IconSearch />} hint="⌘K" data-mi="search">
        搜索
      </MenuItem>
      <MenuItem disabled data-mi="archive">
        已归档
      </MenuItem>
      <MenuItem tone="danger" lead={<IconX />} data-mi="delete">
        删除此会话
      </MenuItem>
    </>
  );
}

const mi = (name: string) => `[data-mi="${name}"]`;

export const menuPage = definePage({
  zoom: 1,
  controls,
  stageHeight: 480,
  preset: 'content',
  related: ['dropdown', 'popover', 'select'],
  script: [
    { wait: 900, to: { sel: '[data-menu="trigger"]' } },
    { wait: 700, press: true, popup: true, set: { open: true } },
    { wait: 1300, to: { sel: mi('new'), move: true } },
    { wait: 900, to: { sel: mi('search'), move: true } },
    { wait: 900, to: { sel: mi('delete'), move: true } },
    { wait: 800, click: true, result: { open: false }, restore: true },
    { wait: 1000, to: { sel: '[data-menu="trigger"]' }, set: { content: 'checks' } },
    { wait: 700, press: true, popup: true, set: { open: true } },
    { wait: 1200, to: { sel: mi('time'), move: true } },
    { wait: 700, click: true, result: { time: false } },
    { wait: 900, to: { sel: mi('avatar'), move: true } },
    { wait: 700, click: true, result: { avatar: true } },
    { wait: 900, to: { sel: mi('loose'), move: true } },
    { wait: 700, click: true, result: { density: 'loose' } },
    { wait: 900, press: true, set: { open: false }, restore: true },
    { wait: 700, to: 'away', set: { content: 'plain', time: true, avatar: false, density: 'std' } },
  ],
  Stage: ({ v, set }) => (
    <OvlBox w={520} h={420}>
      {(box) => {
        const text = buttonText(v);
        return (
          <Menu open={v.open} onOpenChange={(open) => set({ open })}>
            {v.grow ? (
              <MenuButton kind={v.content === 'current' ? 'slot' : 'pill'} data-menu="trigger">
                {text}
              </MenuButton>
            ) : (
              <MenuTrigger render={<Button />} data-menu="trigger">
                {text}
              </MenuTrigger>
            )}
            <MenuContent
              side={v.side as MenuContentProps['side']}
              align={v.align as MenuContentProps['align']}
              container={box}
            >
              <Items v={v} set={set} />
            </MenuContent>
          </Menu>
        );
      }}
    </OvlBox>
  ),
  imports: (v) => {
    const icons =
      v.content === 'plain'
        ? 'IconPlus, IconSearch, IconX'
        : v.content === 'current'
          ? 'IconPlus'
          : null;
    const checks = v.content === 'checks';
    const groups = v.content === 'groups';
    return [
      v.content === 'current' || checks ? `import { useState } from 'react';` : null,
      !v.grow ? `import { Button } from '@luoli/ui/controls';` : null,
      icons ? `import { ${icons} } from '@luoli/ui/icons';` : null,
      'import {',
      '  Menu,',
      v.grow ? '  MenuButton,' : null,
      checks ? '  MenuCheckboxItem,' : null,
      '  MenuContent,',
      groups ? '  MenuGroup,' : null,
      groups || checks ? '  MenuGroupLabel,' : null,
      checks ? null : '  MenuItem,',
      checks ? '  MenuRadioGroup,' : null,
      checks ? '  MenuRadioItem,' : null,
      groups || checks ? '  MenuSeparator,' : null,
      !v.grow ? '  MenuTrigger,' : null,
      `} from '@luoli/ui/overlay';`,
    ]
      .filter((line) => line !== null)
      .join('\n');
  },
  usage: menuUsage,
  tables: [
    named(
      'Menu',
      propsTable<ComponentProps<typeof Menu>>(
        [
          { name: 'open', type: 'boolean' },
          { name: 'defaultOpen', type: 'boolean', def: 'false' },
          { name: 'onOpenChange', type: '(open, details) => void' },
          { name: 'modal', type: 'boolean', def: 'false' },
          { name: 'handle', type: 'MenuHandle' },
        ],
        'Menu.Root.Props',
      ),
    ),
    named('MenuButton', menuButtonTable),
    named(
      'MenuContent',
      propsTable<MenuContentProps>(
        [
          { name: 'side', type: `'top' | 'right' | 'bottom' | 'left'`, def: `'bottom'` },
          { name: 'align', type: `'start' | 'center' | 'end'`, def: `'start'` },
          { name: 'sideOffset', type: 'number', def: '4' },
          { name: 'alignOffset', type: 'number' },
          { name: 'collisionPadding', type: 'number | Padding', def: '8' },
          { name: 'collisionAvoidance', type: 'CollisionAvoidance' },
          { name: 'collisionBoundary', type: 'Boundary' },
          { name: 'anchor', type: 'Element | VirtualElement | …' },
          { name: 'sticky', type: 'boolean' },
          { name: 'positionMethod', type: `'absolute' | 'fixed'` },
          { name: 'disableAnchorTracking', type: 'boolean' },
          {
            name: 'container',
            type: 'HTMLElement | null | RefObject<HTMLElement | null>',
            def: '<body>',
          },
          { name: 'head', type: 'ReactNode' },
          { name: 'className', type: 'string' },
        ],
        `Omit<Menu.Popup.Props, 'className'>`,
      ),
    ),
    named(
      'MenuItem',
      propsTable<MenuItemProps>(
        [
          { name: 'lead', type: 'ReactNode' },
          { name: 'hint', type: 'ReactNode' },
          { name: 'tone', type: `'danger'` },
          { name: 'current', type: 'boolean', def: 'false' },
          { name: 'disabled', type: 'boolean', def: 'false' },
          { name: 'closeOnClick', type: 'boolean', def: 'true' },
          { name: 'onClick', type: 'MouseEventHandler' },
        ],
        `Omit<Menu.Item.Props, 'className' | 'children'>`,
      ),
    ),
    named(
      'MenuCheckboxItem',
      propsTable<MenuCheckboxItemProps>(
        [
          { name: 'checked', type: 'boolean' },
          { name: 'defaultChecked', type: 'boolean', def: 'false' },
          { name: 'onCheckedChange', type: '(checked, details) => void' },
          { name: 'lead', type: 'ReactNode' },
          { name: 'hint', type: 'ReactNode' },
          { name: 'tone', type: `'danger'` },
          { name: 'closeOnClick', type: 'boolean', def: 'false' },
        ],
        `Omit<Menu.CheckboxItem.Props, 'className' | 'children'>`,
      ),
    ),
    named(
      'MenuRadioGroup',
      propsTable<MenuRadioGroupProps>(
        [
          { name: 'value', type: 'any' },
          { name: 'defaultValue', type: 'any' },
          { name: 'onValueChange', type: '(value, details) => void' },
          { name: 'disabled', type: 'boolean', def: 'false' },
        ],
        `Omit<Menu.RadioGroup.Props, 'className'>`,
      ),
    ),
    named(
      'MenuRadioItem',
      propsTable<MenuRadioItemProps>(
        [
          { name: 'value', type: 'any' },
          { name: 'lead', type: 'ReactNode' },
          { name: 'hint', type: 'ReactNode' },
          { name: 'tone', type: `'danger'` },
          { name: 'closeOnClick', type: 'boolean', def: 'false' },
        ],
        `Omit<Menu.RadioItem.Props, 'className' | 'children'>`,
      ),
    ),
  ],
});
