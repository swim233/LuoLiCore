import { useState } from 'react';
import { Field, Seg } from '../../src/controls';
import type { FieldProps } from '../../src/controls';
import { jsx, jsxOpen } from './jsx';
import { definePage, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 表单项（@luoli/ui/controls 里只管摆放的那个，不是表单里带校验的 FormField）的页面定义：只是摆着看的，没有指针；
   舞台里它包着一个真的分段选择（用户自己也能点）：横排时标签在左、控件在右。输入框的外壳占满一行，横排时放不进标签的右边、
   会折到下一行，看不出横排的样子，所以这里用分段选择，和面板里表单项的用法一样。
   自动演示依次换成横排、长一点的名称、去掉提示 */

const controls = [
  { key: 'label', label: '名称', kind: 'text', init: '动画' },
  { key: 'hint', label: '提示', kind: 'text', init: '跟随系统，或固定为开、关' },
  {
    key: 'layout',
    label: '排法',
    kind: 'seg',
    options: [
      ['column', '竖排'],
      ['row', 'row'],
    ],
    init: 'column',
  },
] as const satisfies readonly Control[];
export type FieldValues = ValuesOf<typeof controls>;

const ITEMS = [
  ['system', '跟随系统'],
  ['on', '开'],
  ['off', '关'],
] as const;

/** 用法的几行：排法是竖排的不写 layout，提示没有时不写 hint；里面的分段选择的值和选项由外面的 v、items 管 */
export function fieldUsage(v: FieldValues): string {
  const label = v.label || '名称';
  const attrs = [
    `label="${label}"`,
    v.hint ? `hint="${v.hint}"` : null,
    v.layout === 'row' ? 'layout="row"' : null,
  ].filter((a) => a !== null);
  return [
    ...jsxOpen('Field', attrs),
    jsx('Seg', [`label="${label}"`, 'value={v}', 'items={items}', 'onPick={setV}'], undefined, 2),
    '</Field>',
  ].join('\n');
}

function FieldStage({ v }: { v: FieldValues }) {
  const [motion, setMotion] = useState('system');
  const label = v.label || '名称';
  return (
    <div className="sp-field-box">
      <Field
        label={label}
        hint={v.hint || undefined}
        layout={v.layout === 'row' ? 'row' : undefined}
      >
        <Seg label={label} value={motion} items={ITEMS} onPick={setMotion} />
      </Field>
    </div>
  );
}

export const fieldPage = definePage({
  zoom: 2.2,
  blurb: '名称、控件和提示的摆放',
  controls,
  preset: 'layout',
  related: ['form-field', 'seg', 'switch'],
  script: [
    { wait: 1500, set: { layout: 'row' } },
    { wait: 1900, set: { label: '网页会话的发言人名称' } },
    { wait: 1900, set: { layout: 'column' } },
    { wait: 1900, set: { label: '动画', hint: '' } },
    { wait: 1900, set: { hint: '跟随系统，或固定为开、关' } },
    { wait: 1200 },
  ],
  Stage: FieldStage,
  imports: () => `import { Field, Seg } from '@luoli/ui/controls';`,
  usage: fieldUsage,
  tables: [
    propsTable<FieldProps>(
      [
        { name: 'label', type: 'ReactNode' },
        { name: 'hint', type: 'string' },
        { name: 'layout', type: `'row'` },
        { name: 'htmlFor', type: 'string' },
      ],
      `Omit<HTMLAttributes<HTMLDivElement>, 'title'>`,
    ),
  ],
});
