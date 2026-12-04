import { Input } from '../../src/forms';
import type { InputProps } from '../../src/forms';
import { IconSearch } from '../../src/icons';
import { disabledControl, formSize, invalidControl, sizeAttr, sizeControl } from './form-common';
import { lit, stateDecl, strAttr } from './jsx';
import { definePage, propsTable, typing } from './types';
import type { Control, ValuesOf } from './types';

/* 单行输入的页面定义：舞台里的输入框用户自己也能点进去打字（打的字写回「文字」，调节的格子、用法代码跟着变）。
   自动演示：指针挪到输入框上、显示成有焦点、一个字一个字打出来、指针到清除钮上清掉。
   焦点是显示出来的（强制的类），键盘焦点不动；清除钮真的点会把焦点挪进输入框，所以清掉用换值代替，指针上放一圈光 */

const controls = [
  { key: 'value', label: '文字', kind: 'text', init: '' },
  { key: 'placeholder', label: '占位文字', kind: 'text', init: '模型' },
  {
    key: 'leading',
    label: '前缀',
    kind: 'seg',
    options: [
      ['none', '无'],
      ['search', '搜索'],
    ],
    init: 'none',
  },
  { key: 'trailing', label: '后缀', kind: 'text', init: '' },
  { key: 'clearable', label: '可清除', kind: 'switch', init: true },
  sizeControl,
  invalidControl,
  disabledControl,
  { key: 'readonly', label: '只读', kind: 'switch', init: false },
] as const satisfies readonly Control[];
export type InputValues = ValuesOf<typeof controls>;

/** 引入的几行：用法里有 useState；前缀是图标时多引一个图标 */
export function inputImports(v: InputValues): string {
  return [
    `import { useState } from 'react';`,
    `import { Input } from '@luoli/ui/forms';`,
    v.leading === 'search' ? `import { IconSearch } from '@luoli/ui/icons';` : null,
  ]
    .filter((line) => line !== null)
    .join('\n');
}

/** 用法的几行：值是状态里的（初值是现在的字）；和默认值一样的属性不写 */
export function inputUsage(v: InputValues): string {
  return [
    ...stateDecl('model', lit(v.value)),
    '',
    '<Input',
    '  aria-label="模型"',
    '  value={model}',
    '  onValueChange={setModel}',
    v.placeholder ? `  ${strAttr('placeholder', v.placeholder)}` : null,
    v.leading === 'search' ? '  leading={<IconSearch />}' : null,
    v.trailing ? `  ${strAttr('trailing', v.trailing)}` : null,
    v.clearable ? '  clearable' : null,
    sizeAttr(v.size) ? `  ${sizeAttr(v.size)}` : null,
    v.invalid ? '  invalid' : null,
    v.disabled ? '  disabled' : null,
    v.readonly ? '  readOnly' : null,
    '/>',
  ]
    .filter((line) => line !== null)
    .join('\n');
}

export const inputPage = definePage({
  zoom: 2,
  controls,
  preset: 'size',
  related: ['password', 'number', 'form-field'],
  glow: (v) => (v.invalid ? 'rgba(230, 120, 120, 0.26)' : 'rgba(138, 156, 240, 0.3)'),
  script: [
    { wait: 900, to: { sel: '.ll-input', at: [0.3, 0.55] } },
    { wait: 700, press: true, focus: '.ll-input-el' },
    ...typing('value', 'demo-chat-fast', 120),
    { wait: 1100 },
    { wait: 900, to: { sel: '.ll-input-btn' } },
    { wait: 800, press: true, set: { value: '' } },
    { wait: 700, to: 'away', focus: false },
    { wait: 1000, set: { invalid: true } },
    { wait: 1400, set: { invalid: false, leading: 'search', placeholder: '搜索' } },
    { wait: 1500, set: { leading: 'none', placeholder: '模型' } },
  ],
  Stage: ({ v, set }) => (
    <div className="sp-fm-box">
      <Input
        aria-label="模型"
        value={v.value}
        onValueChange={(value) => set({ value })}
        placeholder={v.placeholder || undefined}
        leading={v.leading === 'search' ? <IconSearch /> : undefined}
        trailing={v.trailing || undefined}
        clearable={v.clearable}
        size={formSize(v.size)}
        invalid={v.invalid}
        disabled={v.disabled}
        readOnly={v.readonly}
      />
    </div>
  ),
  imports: inputImports,
  usage: inputUsage,
  tables: [
    propsTable<InputProps>(
      [
        { name: 'value', type: 'string' },
        { name: 'defaultValue', type: 'string' },
        { name: 'onValueChange', type: '(value: string) => void' },
        { name: 'size', type: `'sm' | 'md' | 'lg'`, def: `'lg'` },
        { name: 'leading', type: 'ReactNode' },
        { name: 'trailing', type: 'ReactNode' },
        { name: 'clearable', type: 'boolean' },
        { name: 'clearLabel', type: 'string', def: `'清除'` },
        { name: 'invalid', type: 'boolean' },
        { name: 'className', type: 'string' },
        { name: 'inputClassName', type: 'string' },
        { name: 'ref', type: 'Ref<HTMLInputElement>' },
      ],
      `Omit<BaseInput.Props, 'className' | 'size' | 'prefix' | 'value' | 'defaultValue' | 'onValueChange' | 'ref'>`,
    ),
  ],
});
