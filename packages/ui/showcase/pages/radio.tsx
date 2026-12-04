import { Radio, RadioGroup } from '../../src/forms';
import type { RadioGroupProps, RadioProps } from '../../src/forms';
import { disabledControl, formSize, sizeAttr, sizeControl } from './form-common';
import { jsx, jsxOpen, lit, stateDecl } from './jsx';
import { definePage, named, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 单选的页面定义：舞台里是面板里「抓取方式」那样的单选组（第三项停用），用户自己也能点、用方向键走。
   自动演示：指针依次真的点各项（对框派发点击，不动键盘焦点；点文字那一行浏览器会把焦点放到框上，所以不点它）；再摆成一行、各点一遍；指针到停用的那一项上不点 */

const controls = [
  {
    key: 'value',
    label: '当前项',
    kind: 'select',
    options: [
      ['article', '正文模式'],
      ['page', '整页模式'],
    ],
    init: 'article',
  },
  {
    key: 'orientation',
    label: '排法',
    kind: 'seg',
    options: [
      ['column', '竖排'],
      ['row', 'row'],
    ],
    init: 'column',
  },
  sizeControl,
  disabledControl,
] as const satisfies readonly Control[];
export type RadioValues = ValuesOf<typeof controls>;

/** 用法的几行：当前项是状态里的初值；和默认值一样的属性不写 */
export function radioUsage(v: RadioValues): string {
  return [
    ...stateDecl('mode', lit(v.value)),
    '',
    ...jsxOpen('RadioGroup', [
      'aria-label="抓取方式"',
      'value={mode}',
      'onValueChange={setMode}',
      ...(v.orientation === 'row' ? ['orientation="row"'] : []),
      ...(sizeAttr(v.size) ? [sizeAttr(v.size)!] : []),
      ...(v.disabled ? ['disabled'] : []),
    ]),
    jsx('Radio', ['value="article"'], '正文模式', 2),
    jsx('Radio', ['value="page"'], '整页模式', 2),
    jsx('Radio', ['value="raw"', 'disabled'], '原始（尚未支持）', 2),
    '</RadioGroup>',
  ].join('\n');
}

export const radioPage = definePage({
  zoom: 2,
  controls,
  stageHeight: 380,
  preset: 'orientation',
  related: ['checkbox', 'seg', 'form-field'],
  glow: () => 'rgba(138, 156, 240, 0.3)',
  script: [
    { wait: 900, to: { sel: '.ll-check:nth-of-type(2) .ll-check-box' } },
    { wait: 800, click: true, result: { value: 'page' } },
    { wait: 1100, to: { sel: '.ll-check:nth-of-type(1) .ll-check-box' } },
    { wait: 800, click: true, result: { value: 'article' } },
    { wait: 1000, to: { sel: '.ll-check:nth-of-type(3) .ll-check-box' } },
    { wait: 1300, to: 'away' },
    { wait: 700, set: { orientation: 'row' } },
    { wait: 1000, to: { sel: '.ll-check:nth-of-type(2) .ll-check-box' } },
    { wait: 800, click: true, result: { value: 'page' } },
    { wait: 1100, to: { sel: '.ll-check:nth-of-type(1) .ll-check-box' } },
    { wait: 800, click: true, result: { value: 'article' } },
    { wait: 900, to: 'away' },
    { wait: 800, set: { orientation: 'column' } },
    { wait: 800 },
  ],
  Stage: ({ v, set }) => (
    <div className="sp-fm-choice">
      <RadioGroup
        aria-label="抓取方式"
        value={v.value}
        onValueChange={(value) => set({ value })}
        orientation={v.orientation === 'row' ? 'row' : undefined}
        size={formSize(v.size)}
        disabled={v.disabled}
      >
        <Radio value="article">正文模式</Radio>
        <Radio value="page">整页模式</Radio>
        <Radio value="raw" disabled>
          原始（尚未支持）
        </Radio>
      </RadioGroup>
    </div>
  ),
  imports: () =>
    [
      `import { useState } from 'react';`,
      `import { Radio, RadioGroup } from '@luoli/ui/forms';`,
    ].join('\n'),
  usage: radioUsage,
  tables: [
    named(
      'Radio',
      propsTable<RadioProps>(
        [
          { name: 'value', type: 'string' },
          { name: 'size', type: `'sm' | 'md' | 'lg'`, def: `'lg'` },
          { name: 'disabled', type: 'boolean' },
          { name: 'readOnly', type: 'boolean' },
          { name: 'required', type: 'boolean' },
          { name: 'id', type: 'string' },
          { name: 'aria-label', type: 'string' },
          { name: 'className', type: 'string' },
          { name: 'children', type: 'ReactNode' },
        ],
        `Omit<BaseRadio.Root.Props<string>, 'className' | 'children' | 'render'>`,
      ),
    ),
    named(
      'RadioGroup',
      propsTable<RadioGroupProps>(
        [
          { name: 'value', type: 'string' },
          { name: 'defaultValue', type: 'string' },
          { name: 'onValueChange', type: '(value: string, eventDetails) => void' },
          { name: 'orientation', type: `'column' | 'row'`, def: `'column'` },
          { name: 'size', type: `'sm' | 'md' | 'lg'`, def: `'lg'` },
          { name: 'disabled', type: 'boolean' },
          { name: 'readOnly', type: 'boolean' },
          { name: 'required', type: 'boolean' },
          { name: 'name', type: 'string' },
          { name: 'aria-label', type: 'string' },
          { name: 'className', type: 'string' },
        ],
        `Omit<BaseRadioGroup.Props<string>, 'className'>`,
      ),
    ),
  ],
});
