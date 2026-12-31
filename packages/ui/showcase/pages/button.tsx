import { Button, Chevron } from '../../src/controls';
import type { ButtonProps, ButtonSize, ButtonVariant } from '../../src/controls';
import { IconCheck } from '../../src/icons';
import { definePage, propsTable } from './types';
import type { Control, PresetDot, ValuesOf } from './types';

/* 按钮的页面定义：自己不会动，靠自动演示：指针移上去（悬停）、点一下换一种样式，再换尺寸、去掉图标，最后回到开头 */

const controls = [
  {
    key: 'variant',
    label: '样式',
    kind: 'select',
    options: [
      ['soft', 'soft'],
      ['primary', 'primary'],
      ['danger', 'danger'],
      ['glass', 'glass'],
      ['ghost', 'ghost'],
      ['link', 'link'],
    ],
    init: 'primary',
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
  { key: 'text', label: '文字', kind: 'text', init: '发送' },
  {
    key: 'icon',
    label: '图标',
    kind: 'seg',
    options: [
      ['none', '无'],
      ['lead', '在前'],
      ['chev', '小箭头'],
    ],
    init: 'lead',
  },
  { key: 'pressed', label: '按下保持', kind: 'switch', init: false },
  { key: 'disabled', label: '禁用', kind: 'switch', init: false },
] as const satisfies readonly Control[];
type ButtonValues = ValuesOf<typeof controls>;

/** 舞台里光的颜色（glow）：跟着样式走 */
const GLOW: Record<string, string> = {
  soft: 'rgba(200, 210, 255, 0.2)',
  primary: 'rgba(83, 233, 241, 0.5)',
  danger: 'rgba(229, 138, 138, 0.34)',
  glass: 'rgba(70, 110, 220, 0.4)',
  ghost: 'rgba(200, 210, 255, 0.1)',
  link: 'rgba(200, 210, 255, 0.1)',
};

/** 预设按钮前面的小圆点：和各个样式的主色对应（两步确认页也用） */
export const VARIANT_DOTS: Readonly<Record<ButtonVariant, PresetDot>> = {
  soft: 'var(--ll-fg-dim)',
  primary: 'var(--ll-accent)',
  danger: 'var(--ll-danger)',
  glass: { fill: '#3c4a8c', ring: 'rgba(160, 175, 240, 0.5)' },
  ghost: { fill: 'transparent', ring: 'var(--ll-fg-dim)' },
  link: 'var(--ll-accent-text)',
};

/** 引入的几行：用到小箭头、前置图标时多引一个 */
function buttonImports(v: ButtonValues): string {
  return [
    `import { Button${v.icon === 'chev' ? ', Chevron' : ''} } from '@luoli/ui/controls';`,
    v.icon === 'lead' ? `import { IconCheck } from '@luoli/ui/icons';` : null,
  ]
    .filter((line) => line !== null)
    .join('\n');
}

/** 用法的几行：和默认值一样的属性不写出来 */
function buttonUsage(v: ButtonValues): string {
  const attrs = [
    v.variant !== 'soft' ? `variant="${v.variant}"` : null,
    v.size !== 'md' ? `size="${v.size}"` : null,
    v.pressed ? 'pressed' : null,
    v.disabled ? 'disabled' : null,
  ].filter((a) => a !== null);
  return [
    '<Button',
    ...attrs.map((a) => `  ${a}`),
    '  onClick={send}',
    '>',
    v.icon === 'lead' ? '  <IconCheck />' : null,
    `  ${v.text || '按钮'}`,
    v.icon === 'chev' ? '  <Chevron dir="down" />' : null,
    '</Button>',
  ]
    .filter((line) => line !== null)
    .join('\n');
}

export const buttonPage = definePage({
  zoom: 2.4,
  controls,
  preset: 'variant',
  dots: VARIANT_DOTS,
  glow: (v) => GLOW[v.variant] ?? GLOW.soft!,
  related: ['icon-button', 'confirm', 'link'],
  script: [
    { wait: 900, to: 'target' },
    { wait: 1300, press: true, set: { variant: 'soft', text: '保存' } },
    { wait: 1500, press: true, set: { variant: 'danger', text: '中止', icon: 'none' } },
    { wait: 1500, press: true, set: { variant: 'glass', text: '回到最新', icon: 'chev' } },
    { wait: 1500, press: true, set: { variant: 'ghost', text: '返回', icon: 'none' } },
    { wait: 1500, press: true, set: { variant: 'primary', text: '发送', icon: 'lead' } },
    { wait: 1100, set: { size: 'lg' } },
    { wait: 800, set: { size: 'sm' } },
    { wait: 800, set: { size: 'md' } },
    { wait: 900, press: true, set: { pressed: true } },
    { wait: 1200, press: true, set: { pressed: false } },
    { wait: 900, to: 'away' },
    { wait: 1200 },
  ],
  Stage: ({ v }) => (
    <Button
      variant={v.variant as ButtonVariant}
      size={v.size as ButtonSize}
      pressed={v.pressed ? true : undefined}
      disabled={v.disabled}
    >
      {v.icon === 'lead' && <IconCheck />}
      {v.text || '按钮'}
      {v.icon === 'chev' && <Chevron dir="down" />}
    </Button>
  ),
  imports: buttonImports,
  usage: buttonUsage,
  tables: [
    propsTable<ButtonProps>(
      [
        {
          name: 'variant',
          type: `'soft' | 'primary' | 'danger' | 'glass' | 'ghost'`,
          def: `'soft'`,
        },
        { name: 'size', type: `'xs' | 'sm' | 'md' | 'lg'`, def: `'md'` },
        { name: 'pressed', type: 'boolean' },
        { name: 'type', type: `'button' | 'submit' | 'reset'`, def: `'button'` },
        { name: 'ref', type: 'Ref<HTMLButtonElement>' },
      ],
      'ButtonHTMLAttributes<HTMLButtonElement>',
    ),
  ],
});
