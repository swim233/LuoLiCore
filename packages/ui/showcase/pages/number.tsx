import { NumberInput } from '../../src/forms';
import type { NumberInputProps } from '../../src/forms';
import { disabledControl, formSize, invalidControl, sizeAttr, sizeControl } from './form-common';
import { stateDecl, strAttr } from './jsx';
import { definePage, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 数字输入的页面定义：舞台里是「最多步数」那样的数字框（面板设置里的一项），用户自己也能加减、打字、（打开以后）拖动、滚轮。
   「数值」「最小值」「最大值」都是调节的项：数值夹在最小最大之间。
   自动演示：指针到加号上点几下、到减号上点回来（真的点加减钮：派发点击，不动键盘焦点） */

const controls = [
  { key: 'value', label: '数值', kind: 'slider', min: 0, max: 200, init: 50 },
  { key: 'min', label: '最小值', kind: 'slider', min: 0, max: 50, init: 1 },
  { key: 'max', label: '最大值', kind: 'slider', min: 60, max: 200, init: 200 },
  {
    key: 'step',
    label: '步长',
    kind: 'seg',
    options: [
      ['1', '1'],
      ['5', '5'],
      ['10', '10'],
    ],
    init: '1',
  },
  { key: 'unit', label: '单位', kind: 'text', init: '步' },
  { key: 'scrub', label: '拖动改值', kind: 'switch', init: false },
  { key: 'wheel', label: '滚轮改值', kind: 'switch', init: false },
  sizeControl,
  invalidControl,
  disabledControl,
] as const satisfies readonly Control[];
export type NumberValues = ValuesOf<typeof controls>;

/** 数值夹在最小最大之间（最小值调得比数值大、最大值调得比数值小时，舞台和用法里的初值都按夹过的算） */
export function numberValue(v: NumberValues): number {
  return Math.min(Math.max(v.value, v.min), Math.max(v.min, v.max));
}

/** 用法的几行：值是状态里的（空是 null，所以类型要写 number | null）；和默认值一样的属性不写 */
export function numberUsage(v: NumberValues): string {
  return [
    ...stateDecl('steps', String(numberValue(v)), 'number | null'),
    '',
    '<NumberInput',
    '  aria-label="最多步数"',
    '  value={steps}',
    '  onValueChange={setSteps}',
    `  min={${v.min}}`,
    `  max={${v.max}}`,
    v.step !== '1' ? `  step={${v.step}}` : null,
    v.unit ? `  ${strAttr('unit', v.unit)}` : null,
    v.scrub ? '  scrub' : null,
    v.wheel ? '  wheel' : null,
    sizeAttr(v.size) ? `  ${sizeAttr(v.size)}` : null,
    v.invalid ? '  invalid' : null,
    v.disabled ? '  disabled' : null,
    '/>',
  ]
    .filter((line) => line !== null)
    .join('\n');
}

export const numberPage = definePage({
  zoom: 2,
  controls,
  preset: 'size',
  related: ['slider', 'input', 'form-field'],
  glow: (v) => (v.invalid ? 'rgba(230, 120, 120, 0.26)' : 'rgba(138, 156, 240, 0.3)'),
  script: [
    { wait: 900, to: { sel: '[aria-label="增加"]' } },
    { wait: 800, click: true, result: { value: 51 } },
    { wait: 600, click: true, result: { value: 52 } },
    { wait: 600, click: true, result: { value: 53 } },
    { wait: 1000, to: { sel: '[aria-label="减少"]' } },
    { wait: 800, click: true, result: { value: 52 } },
    { wait: 600, click: true, result: { value: 51 } },
    { wait: 600, click: true, result: { value: 50 } },
    { wait: 1000, to: 'away' },
    { wait: 900, set: { step: '10' } },
    { wait: 1000, to: { sel: '[aria-label="增加"]' } },
    { wait: 800, click: true, result: { value: 60 } },
    { wait: 700, click: true, result: { value: 70 } },
    { wait: 1000, to: { sel: '[aria-label="减少"]' } },
    { wait: 800, click: true, result: { value: 60 } },
    { wait: 700, click: true, result: { value: 50 } },
    { wait: 800, to: 'away' },
    { wait: 700, set: { step: '1' } },
  ],
  Stage: ({ v, set }) => (
    <div className="sp-fm-box">
      <NumberInput
        aria-label="最多步数"
        value={numberValue(v)}
        onValueChange={(value) => {
          if (value !== null) set({ value });
        }}
        min={v.min}
        max={Math.max(v.min, v.max)}
        step={Number(v.step)}
        unit={v.unit || undefined}
        scrub={v.scrub}
        wheel={v.wheel}
        size={formSize(v.size)}
        invalid={v.invalid}
        disabled={v.disabled}
      />
    </div>
  ),
  imports: () =>
    [`import { useState } from 'react';`, `import { NumberInput } from '@luoli/ui/forms';`].join(
      '\n',
    ),
  usage: numberUsage,
  tables: [
    propsTable<NumberInputProps>([
      { name: 'value', type: 'number | null' },
      { name: 'defaultValue', type: 'number' },
      { name: 'onValueChange', type: '(value: number | null) => void' },
      { name: 'min', type: 'number' },
      { name: 'max', type: 'number' },
      { name: 'step', type: 'number', def: '1' },
      { name: 'smallStep', type: 'number' },
      { name: 'largeStep', type: 'number' },
      { name: 'format', type: 'Intl.NumberFormatOptions', def: '{ useGrouping: false }' },
      { name: 'locale', type: 'Intl.LocalesArgument' },
      { name: 'unit', type: 'ReactNode' },
      { name: 'scrub', type: 'boolean', def: 'false' },
      { name: 'wheel', type: 'boolean', def: 'false' },
      { name: 'size', type: `'sm' | 'md' | 'lg'`, def: `'lg'` },
      { name: 'placeholder', type: 'string' },
      { name: 'invalid', type: 'boolean' },
      { name: 'disabled', type: 'boolean' },
      { name: 'readOnly', type: 'boolean' },
      { name: 'required', type: 'boolean' },
      { name: 'name', type: 'string' },
      { name: 'id', type: 'string' },
      { name: 'aria-label', type: 'string' },
      { name: 'incrementLabel', type: 'string', def: `'增加'` },
      { name: 'decrementLabel', type: 'string', def: `'减少'` },
      { name: 'className', type: 'string' },
    ]),
  ],
});
