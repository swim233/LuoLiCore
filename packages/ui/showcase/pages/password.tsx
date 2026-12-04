import { PasswordInput } from '../../src/forms';
import type { PasswordInputProps } from '../../src/forms';
import { disabledControl, formSize, invalidControl, sizeAttr, sizeControl } from './form-common';
import { lit, stateDecl, strAttr } from './jsx';
import { definePage, propsTable, typing } from './types';
import type { Control, ValuesOf } from './types';

/* 密码输入的页面定义：舞台里是一个密码框，示例的字是假的（demo-key-0000）；用户自己也能打字。
   自动演示：指针挪到输入框上、显示成有焦点、一个字一个字打出来（圆点）、指针到眼睛钮上真的点一下显示出字、再点一下藏回去。
   眼睛钮真的点不动输入框的焦点（它按下时不抢焦点），所以可以真的点；显示还是藏着是组件自己的状态，不在「各项的值」里 */

const controls = [
  { key: 'value', label: '文字', kind: 'text', init: '' },
  { key: 'placeholder', label: '占位文字', kind: 'text', init: '粘贴 API key' },
  sizeControl,
  invalidControl,
  disabledControl,
] as const satisfies readonly Control[];
export type PasswordValues = ValuesOf<typeof controls>;

/** 用法的几行：值是状态里的（初值是现在的字）；和默认值一样的属性不写 */
export function passwordUsage(v: PasswordValues): string {
  return [
    ...stateDecl('key', lit(v.value)),
    '',
    '<PasswordInput',
    '  aria-label="API key"',
    '  value={key}',
    '  onValueChange={setKey}',
    v.placeholder ? `  ${strAttr('placeholder', v.placeholder)}` : null,
    sizeAttr(v.size) ? `  ${sizeAttr(v.size)}` : null,
    v.invalid ? '  invalid' : null,
    v.disabled ? '  disabled' : null,
    '/>',
  ]
    .filter((line) => line !== null)
    .join('\n');
}

export const passwordPage = definePage({
  zoom: 2,
  controls,
  preset: 'size',
  related: ['input', 'form-field', 'select'],
  glow: (v) => (v.invalid ? 'rgba(230, 120, 120, 0.26)' : 'rgba(138, 156, 240, 0.3)'),
  script: [
    { wait: 900, to: { sel: '.ll-input', at: [0.3, 0.55] } },
    { wait: 700, press: true, focus: '.ll-input-el' },
    ...typing('value', 'demo-key-0000', 130),
    { wait: 1000, to: { sel: '.ll-input-btn' } },
    { wait: 800, click: true },
    { wait: 1700, click: true },
    { wait: 1000, to: 'away', focus: false },
    { wait: 1000, set: { invalid: true } },
    { wait: 1400, set: { invalid: false } },
    { wait: 900, set: { value: '' } },
  ],
  Stage: ({ v, set }) => (
    <div className="sp-fm-box">
      <PasswordInput
        aria-label="API key"
        value={v.value}
        onValueChange={(value) => set({ value })}
        placeholder={v.placeholder || undefined}
        size={formSize(v.size)}
        invalid={v.invalid}
        disabled={v.disabled}
      />
    </div>
  ),
  imports: () =>
    [`import { useState } from 'react';`, `import { PasswordInput } from '@luoli/ui/forms';`].join(
      '\n',
    ),
  usage: passwordUsage,
  tables: [
    propsTable<PasswordInputProps>(
      [
        { name: 'showLabel', type: 'string', def: `'显示密码'` },
        { name: 'hideLabel', type: 'string', def: `'隐藏密码'` },
      ],
      `Omit<InputProps, 'type'>`,
    ),
  ],
});
