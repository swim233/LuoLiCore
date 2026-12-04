import { Slider } from '../../src/forms';
import type { SliderProps } from '../../src/forms';
import { disabledControl, formSize, sizeAttr, sizeControl } from './form-common';
import { stateDecl, strAttr } from './jsx';
import { definePage, propsTable } from './types';
import type { Control, Step, ValuesOf } from './types';

/* 滑块的页面定义：舞台里是面板设置里「保留天数」那样的滑块（0 到 90，单位天），用户自己能拖、点轨道、用键盘走。
   「数值」夹在最小值、最大值之间；「自定义文字」是 renderValue：0 写成「永久」，别的写「n 天」。
   自动演示：指针跟着把手走，数值一格一格变（像拖过去）；再打开自定义文字、拖到 0，显示「永久」；最后回到初始。
   指针跟着把手：同一步里既换值又挪指针，要等值换完、把手挪过去以后再量位置（useAutoDemo 里先换值、稍等一下再挪）；
   每一格只挪几个像素、指针挪得快（Aim 的 fast，过渡约 0.06 秒），指针才贴着把手 */

const controls = [
  { key: 'value', label: '数值', kind: 'slider', min: 0, max: 90, init: 30 },
  { key: 'min', label: '最小值', kind: 'slider', min: 0, max: 30, init: 0 },
  { key: 'max', label: '最大值', kind: 'slider', min: 60, max: 200, init: 90 },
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
  { key: 'unit', label: '单位', kind: 'text', init: '天' },
  { key: 'showValue', label: '显示数值', kind: 'switch', init: true },
  { key: 'custom', label: '自定义文字', kind: 'switch', init: false },
  sizeControl,
  disabledControl,
] as const satisfies readonly Control[];
export type SliderValues = ValuesOf<typeof controls>;

/** 数值夹在最小最大之间 */
export function sliderValue(v: SliderValues): number {
  return Math.min(Math.max(v.value, v.min), Math.max(v.min, v.max));
}

/** 自定义文字：0 是永久，别的是「n 天」（舞台里和用法里是同一个写法） */
export const renderDays = (n: number): string => (n === 0 ? '永久' : `${n} 天`);

/** 用法的几行：值是状态里的；和默认值（0、100、1、显示数值）一样的属性不写。自定义文字时不写单位（显示的字由它决定） */
export function sliderUsage(v: SliderValues): string {
  return [
    ...stateDecl('days', String(sliderValue(v))),
    '',
    '<Slider',
    '  aria-label="保留天数"',
    '  value={days}',
    '  onValueChange={setDays}',
    v.min !== 0 ? `  min={${v.min}}` : null,
    v.max !== 100 ? `  max={${v.max}}` : null,
    v.step !== '1' ? `  step={${v.step}}` : null,
    v.unit && !v.custom ? `  ${strAttr('unit', v.unit)}` : null,
    !v.showValue ? '  showValue={false}' : null,
    v.custom ? '  renderValue={(n) =>' : null,
    v.custom ? `    n === 0 ? '永久' : \`\${n} 天\`}` : null,
    sizeAttr(v.size) ? `  ${sizeAttr(v.size)}` : null,
    v.disabled ? '  disabled' : null,
    '/>',
  ]
    .filter((line) => line !== null)
    .join('\n');
}

/** 拖过去：数值从 from 一格一格走到 to，每格隔 each 毫秒；指针挪得快（fast），跟着把手走（把手每格只挪几个像素，指针才不落后） */
function drag(from: number, to: number, each: number): Step<SliderValues>[] {
  const dir = Math.sign(to - from);
  return Array.from({ length: Math.abs(to - from) }, (_, i) => ({
    wait: each,
    to: { sel: '.ll-slider-thumb', fast: true },
    set: { value: from + dir * (i + 1) },
  }));
}

export const sliderPage = definePage({
  zoom: 2,
  controls,
  preset: 'size',
  related: ['number', 'meter', 'form-field'],
  glow: () => 'rgba(138, 156, 240, 0.3)',
  script: [
    { wait: 1000, to: { sel: '.ll-slider-thumb' } },
    { wait: 700, press: true },
    ...drag(30, 70, 70),
    { wait: 1000 },
    ...drag(70, 28, 70),
    { wait: 900, set: { custom: true } },
    ...drag(28, 0, 70),
    { wait: 1600 },
    { wait: 900, to: 'away' },
    { wait: 600, set: { custom: false, value: 30 } },
  ],
  Stage: ({ v, set }) => (
    <div className="sp-fm-box">
      <Slider
        aria-label="保留天数"
        value={sliderValue(v)}
        onValueChange={(value) => set({ value })}
        min={v.min}
        max={Math.max(v.min, v.max)}
        step={Number(v.step)}
        unit={v.unit || undefined}
        showValue={v.showValue}
        renderValue={v.custom ? renderDays : undefined}
        size={formSize(v.size)}
        disabled={v.disabled}
      />
    </div>
  ),
  imports: () =>
    [`import { useState } from 'react';`, `import { Slider } from '@luoli/ui/forms';`].join('\n'),
  usage: sliderUsage,
  tables: [
    propsTable<SliderProps>([
      { name: 'value', type: 'number' },
      { name: 'defaultValue', type: 'number', def: 'min' },
      { name: 'onValueChange', type: '(value: number) => void' },
      { name: 'onValueCommitted', type: '(value: number) => void' },
      { name: 'min', type: 'number', def: '0' },
      { name: 'max', type: 'number', def: '100' },
      { name: 'step', type: 'number', def: '1' },
      { name: 'largeStep', type: 'number', def: '10' },
      { name: 'format', type: 'Intl.NumberFormatOptions', def: '{ useGrouping: false }' },
      { name: 'unit', type: 'string' },
      { name: 'showValue', type: 'boolean', def: 'true' },
      { name: 'renderValue', type: '(value: number) => ReactNode' },
      { name: 'size', type: `'sm' | 'md' | 'lg'`, def: `'lg'` },
      { name: 'disabled', type: 'boolean' },
      { name: 'name', type: 'string' },
      { name: 'aria-label', type: 'string' },
      { name: 'className', type: 'string' },
    ]),
  ],
});
