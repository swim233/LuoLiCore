import { IconButton } from '../../src/controls';
import type { IconButtonProps } from '../../src/controls';
import { iconOf } from './icon-list';
import { definePage, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 图标按钮的页面定义：自己不会动，靠自动演示：指针移上去（悬停）、按一下、换图标，再试按下保持和禁用。
   图标取面板窗口标题栏、桌面上真在用的几个；aria-label 是图标的名字，读屏靠它 */

/** 图标的选项：[组件名, 名字（也是 aria-label）, 点了以后的处理函数名（用法代码里写）] */
const ICON_CHOICES = [
  ['IconMin', '缩小', 'minimize'],
  ['IconMax', '放大', 'maximize'],
  ['IconRestore', '还原', 'restore'],
  ['IconArrange', '整理', 'arrange'],
  ['IconX', '关闭', 'close'],
  ['IconSearch', '搜索', 'search'],
  ['IconMore', '更多', 'openMenu'],
] as const;

const controls = [
  {
    key: 'icon',
    label: '图标',
    kind: 'select',
    options: ICON_CHOICES.map(([name, label]) => [name, label] as const),
    init: 'IconSearch',
  },
  {
    key: 'size',
    label: '大小',
    kind: 'seg',
    options: [
      ['sm', 'sm · 22'],
      ['md', 'md · 28'],
      ['lg', 'lg · 32'],
    ],
    init: 'md',
  },
  { key: 'pressed', label: '按下保持', kind: 'switch', init: false },
  { key: 'disabled', label: '禁用', kind: 'switch', init: false },
] as const satisfies readonly Control[];
export type IconButtonValues = ValuesOf<typeof controls>;

const choice = (icon: string) => ICON_CHOICES.find(([name]) => name === icon) ?? ICON_CHOICES[0];

/** 引入的几行：按钮从 controls 引，图标从 icons 引 */
export function iconButtonImports(v: IconButtonValues): string {
  return [
    `import { IconButton } from '@luoli/ui/controls';`,
    `import { ${choice(v.icon)[0]} } from '@luoli/ui/icons';`,
  ].join('\n');
}

/** 用法的几行：没有文字，aria-label 必写；和默认值一样的属性不写 */
export function iconButtonUsage(v: IconButtonValues): string {
  const [name, label, handler] = choice(v.icon);
  return [
    '<IconButton',
    `  aria-label="${label}"`,
    v.size !== 'md' ? `  size="${v.size}"` : null,
    v.pressed ? '  pressed' : null,
    v.disabled ? '  disabled' : null,
    `  onClick={${handler}}`,
    '>',
    `  <${name} />`,
    '</IconButton>',
  ]
    .filter((line) => line !== null)
    .join('\n');
}

export const iconButtonPage = definePage({
  zoom: 3.6,
  controls,
  related: ['button', 'icons', 'switch'],
  script: [
    { wait: 900, to: 'target' },
    { wait: 1300, press: true, set: { pressed: true } },
    { wait: 1500, press: true, set: { pressed: false } },
    { wait: 1300, press: true, set: { icon: 'IconMin' } },
    { wait: 1300, press: true, set: { icon: 'IconMax' } },
    { wait: 1300, press: true, set: { icon: 'IconSearch' } },
    { wait: 1300, set: { size: 'sm' } },
    { wait: 1300, set: { size: 'lg' } },
    { wait: 1300, set: { size: 'md' } },
    { wait: 1000, set: { disabled: true } },
    { wait: 1300, set: { disabled: false } },
    { wait: 900, to: 'away' },
    { wait: 1000 },
  ],
  Stage: ({ v }) => {
    const [, label] = choice(v.icon);
    const Icon = iconOf(v.icon);
    return (
      <IconButton
        aria-label={label}
        size={v.size === 'md' ? undefined : (v.size as 'sm' | 'lg')}
        pressed={v.pressed ? true : undefined}
        disabled={v.disabled}
      >
        <Icon />
      </IconButton>
    );
  },
  imports: iconButtonImports,
  usage: iconButtonUsage,
  tables: [
    propsTable<IconButtonProps>(
      [
        { name: 'aria-label', type: 'string' },
        { name: 'size', type: `'sm' | 'md' | 'lg'`, def: `'md'` },
        { name: 'edge', type: `'start' | 'end'` },
        { name: 'pressed', type: 'boolean' },
        { name: 'type', type: `'button' | 'submit' | 'reset'`, def: `'button'` },
        { name: 'ref', type: 'Ref<HTMLButtonElement>' },
      ],
      'ButtonHTMLAttributes<HTMLButtonElement>',
    ),
  ],
});
