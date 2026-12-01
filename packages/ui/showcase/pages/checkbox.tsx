import { Checkbox, CheckboxGroup } from '../../src/forms';
import type { CheckboxGroupProps, CheckboxProps } from '../../src/forms';
import { disabledControl, formSize, sizeAttr, sizeControl } from './form-common';
import { arrayState, jsxOpen } from './jsx';
import { definePage, named, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 复选框的页面定义：舞台里是一个带「全选」的复选组（面板设置里「启用的工具」那样），用户自己也能勾。
   复选组的值是一组选中的项，调节的格子放不下：一项一个开关（「选中 fetch」……），舞台里的选中状态由这四个开关来；
   用户在舞台里勾一下，开关跟着变，用法代码里的初值（选中的那几项）跟着变。「显示全选」是舞台里有没有那一个「全选」
   （它的勾、半选是库按 allValues 算出来的，不是调节的项）。
   自动演示：指针一项一项真的点（对框派发点击，不动键盘焦点；点文字那一行（label）浏览器会把焦点放到框上，所以不点它），「全选」跟着变成半选、全选，再点「全选」全部取消，点回 fetch 回到初始 */

const TOOLS = ['fetch', 'search', 'calc', 'clock'] as const;

const controls = [
  { key: 'fetch', label: '选中 fetch', kind: 'switch', init: true },
  { key: 'search', label: '选中 search', kind: 'switch', init: false },
  { key: 'calc', label: '选中 calc', kind: 'switch', init: false },
  { key: 'clock', label: '选中 clock', kind: 'switch', init: false },
  { key: 'all', label: '显示全选', kind: 'switch', init: true },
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
export type CheckboxValues = ValuesOf<typeof controls>;

/** 选中的几项（按 TOOLS 的次序） */
export const pickedTools = (v: CheckboxValues): string[] => TOOLS.filter((t) => v[t]);

/** 用法的几行：选中的几项是状态里的初值；没有「全选」时不写 allValues 和那个复选框；和默认值一样的属性不写 */
export function checkboxUsage(v: CheckboxValues): string {
  return [
    'const TOOLS = [',
    `  'fetch', 'search',`,
    `  'calc', 'clock',`,
    '];',
    ...arrayState('tools', pickedTools(v)),
    '',
    ...jsxOpen('CheckboxGroup', [
      'aria-label="启用的工具"',
      'value={tools}',
      'onValueChange={setTools}',
      ...(v.all ? ['allValues={TOOLS}'] : []),
      ...(v.orientation === 'row' ? ['orientation="row"'] : []),
      ...(sizeAttr(v.size) ? [sizeAttr(v.size)!] : []),
      ...(v.disabled ? ['disabled'] : []),
    ]),
    ...(v.all ? [...jsxOpen('Checkbox', ['parent'], 2), '    全选', '  </Checkbox>'] : []),
    '  {TOOLS.map((t) => (',
    ...jsxOpen('Checkbox', ['key={t}', 'value={t}'], 4),
    '      {t}',
    '    </Checkbox>',
    '  ))}',
    '</CheckboxGroup>',
  ].join('\n');
}

export const checkboxPage = definePage({
  zoom: 2,
  controls,
  stageHeight: 380,
  preset: 'orientation',
  related: ['radio', 'switch', 'form-field'],
  spot: () => 'rgba(138, 156, 240, 0.3)',
  script: [
    { wait: 900, to: { sel: '.ll-check:nth-of-type(3) .ll-check-box' } },
    { wait: 800, click: true, result: { search: true } },
    { wait: 700, to: { sel: '.ll-check:nth-of-type(4) .ll-check-box' } },
    { wait: 800, click: true, result: { calc: true } },
    { wait: 700, to: { sel: '.ll-check:nth-of-type(5) .ll-check-box' } },
    { wait: 800, click: true, result: { clock: true } },
    { wait: 1300, to: { sel: '.ll-check:nth-of-type(1) .ll-check-box' } },
    {
      wait: 800,
      click: true,
      result: { fetch: false, search: false, calc: false, clock: false },
    },
    { wait: 700, to: { sel: '.ll-check:nth-of-type(2) .ll-check-box' } },
    { wait: 800, click: true, result: { fetch: true } },
    { wait: 900, to: 'away' },
    { wait: 900, set: { orientation: 'row' } },
    { wait: 2000, set: { orientation: 'column' } },
    { wait: 800 },
  ],
  Stage: ({ v, set }) => (
    <div className="sp-fm-choice">
      <CheckboxGroup
        aria-label="启用的工具"
        value={pickedTools(v)}
        onValueChange={(next) =>
          set({
            fetch: next.includes('fetch'),
            search: next.includes('search'),
            calc: next.includes('calc'),
            clock: next.includes('clock'),
          })
        }
        allValues={v.all ? [...TOOLS] : undefined}
        orientation={v.orientation === 'row' ? 'row' : undefined}
        size={formSize(v.size)}
        disabled={v.disabled}
      >
        {v.all && <Checkbox parent>全选</Checkbox>}
        {TOOLS.map((t) => (
          <Checkbox key={t} value={t}>
            {t}
          </Checkbox>
        ))}
      </CheckboxGroup>
    </div>
  ),
  imports: () =>
    [
      `import { useState } from 'react';`,
      `import { Checkbox, CheckboxGroup } from '@luoli/ui/forms';`,
    ].join('\n'),
  usage: checkboxUsage,
  tables: [
    named(
      'Checkbox',
      propsTable<CheckboxProps>(
        [
          { name: 'checked', type: 'boolean' },
          { name: 'defaultChecked', type: 'boolean' },
          { name: 'onCheckedChange', type: '(checked: boolean, eventDetails) => void' },
          { name: 'indeterminate', type: 'boolean', def: 'false' },
          { name: 'value', type: 'string' },
          { name: 'parent', type: 'boolean', def: 'false' },
          { name: 'size', type: `'sm' | 'md' | 'lg'`, def: `'lg'` },
          { name: 'disabled', type: 'boolean' },
          { name: 'readOnly', type: 'boolean' },
          { name: 'required', type: 'boolean' },
          { name: 'name', type: 'string' },
          { name: 'id', type: 'string' },
          { name: 'aria-label', type: 'string' },
          { name: 'className', type: 'string' },
          { name: 'children', type: 'ReactNode' },
        ],
        `Omit<BaseCheckbox.Root.Props, 'className' | 'children' | 'render'>`,
      ),
    ),
    named(
      'CheckboxGroup',
      propsTable<CheckboxGroupProps>(
        [
          { name: 'value', type: 'string[]' },
          { name: 'defaultValue', type: 'string[]' },
          { name: 'onValueChange', type: '(value: string[], eventDetails) => void' },
          { name: 'allValues', type: 'string[]' },
          { name: 'orientation', type: `'column' | 'row'`, def: `'column'` },
          { name: 'size', type: `'sm' | 'md' | 'lg'`, def: `'lg'` },
          { name: 'disabled', type: 'boolean' },
          { name: 'aria-label', type: 'string' },
          { name: 'className', type: 'string' },
        ],
        `Omit<BaseCheckboxGroup.Props, 'className'>`,
      ),
    ),
  ],
});
