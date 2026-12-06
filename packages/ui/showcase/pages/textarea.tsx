import { Textarea } from '../../src/forms';
import type { TextareaProps } from '../../src/forms';
import { disabledControl, formSize, invalidControl, sizeAttr, sizeControl } from './form-common';
import { multilineLit, stateBlock, stateDecl, lit } from './jsx';
import { definePage, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 多行输入的页面定义：舞台里是「人设」那样的多行框（面板设置里提示词的编辑框是它的近亲），用户自己也能打字。
   「文字」是带换行的多行项（调节的格子里是一个小的多行框）。
   自动演示：指针挪到框上、显示成有焦点、一行一行地多起来，框跟着长高，到最多行数以后里面滚，再清掉（都是换值，不真的聚焦） */

const controls = [
  { key: 'value', label: '文字', kind: 'multiline', init: '' },
  { key: 'minRows', label: '最少行数', kind: 'slider', min: 1, max: 6, init: 3 },
  { key: 'maxRows', label: '最多行数', kind: 'slider', min: 3, max: 10, init: 6 },
  { key: 'autosize', label: '随内容增高', kind: 'switch', init: true },
  { key: 'count', label: '显示字数', kind: 'switch', init: true },
  {
    key: 'maxLength',
    label: '字数上限',
    kind: 'seg',
    options: [
      ['none', '不限'],
      ['120', '120'],
      ['240', '240'],
    ],
    init: 'none',
  },
  sizeControl,
  invalidControl,
  disabledControl,
] as const satisfies readonly Control[];
export type TextareaValues = ValuesOf<typeof controls>;

/** 演示里一行一行加上去的字：虚构的人设，每行不长（用法里的初值一行一段，放得进右边那一栏） */
const LINES = [
  '你是洛璃，一个群聊助手。',
  '说话温和，偶尔开玩笑。',
  '回复简短，一般不超过三句。',
  '不确定的事直接说不知道。',
  '不编造链接和数据。',
  '看到图片时先描述再回答。',
  '群里的玩笑话不必当真。',
  '遇到敏感话题先问对方的意思。',
];
/** 前 n 行 */
const lines = (n: number) => LINES.slice(0, n).join('\n');

/** 用法的几行：值是状态里的（初值是现在的字，多行时一行一段）；和默认值一样的属性不写（最少 3 行、最多 8 行、随内容增高是库的默认） */
export function textareaUsage(v: TextareaValues): string {
  return [
    ...(v.value.includes('\n')
      ? stateBlock('text', multilineLit(v.value))
      : stateDecl('text', lit(v.value))),
    '',
    '<Textarea',
    '  aria-label="人设"',
    '  value={text}',
    '  onChange={(e) =>',
    '    setText(e.target.value)',
    '  }',
    '  placeholder="人设"',
    v.minRows !== 3 ? `  minRows={${v.minRows}}` : null,
    v.maxRows !== 8 ? `  maxRows={${v.maxRows}}` : null,
    v.autosize ? null : '  autosize={false}',
    v.count ? '  count' : null,
    v.maxLength !== 'none' ? `  maxLength={${v.maxLength}}` : null,
    sizeAttr(v.size) ? `  ${sizeAttr(v.size)}` : null,
    v.invalid ? '  invalid' : null,
    v.disabled ? '  disabled' : null,
    '/>',
  ]
    .filter((line) => line !== null)
    .join('\n');
}

export const textareaPage = definePage({
  zoom: 1.8,
  controls,
  stageHeight: 460,
  preset: 'size',
  related: ['input', 'form-field', 'list-edit'],
  glow: (v) => (v.invalid ? 'rgba(230, 120, 120, 0.26)' : 'rgba(138, 156, 240, 0.3)'),
  script: [
    { wait: 900, to: { sel: '.ll-input', at: [0.3, 0.3] } },
    { wait: 700, press: true, focus: '.ll-input-el' },
    ...LINES.map((_, i) => ({ wait: 650, set: { value: lines(i + 1) } })),
    { wait: 1400 },
    { wait: 800, to: 'away', focus: false },
    { wait: 900, set: { value: '' } },
    { wait: 1000, set: { invalid: true } },
    { wait: 1400, set: { invalid: false } },
  ],
  Stage: ({ v, set }) => (
    <div className="sp-fm-box-wide">
      <Textarea
        aria-label="人设"
        value={v.value}
        onChange={(e) => set({ value: e.target.value })}
        placeholder="人设"
        minRows={v.minRows}
        maxRows={Math.max(v.minRows, v.maxRows)}
        autosize={v.autosize}
        count={v.count}
        maxLength={v.maxLength === 'none' ? undefined : Number(v.maxLength)}
        size={formSize(v.size)}
        invalid={v.invalid}
        disabled={v.disabled}
      />
    </div>
  ),
  imports: () =>
    [`import { useState } from 'react';`, `import { Textarea } from '@luoli/ui/forms';`].join('\n'),
  usage: textareaUsage,
  tables: [
    propsTable<TextareaProps>(
      [
        { name: 'minRows', type: 'number', def: '3' },
        { name: 'maxRows', type: 'number', def: '8' },
        { name: 'autosize', type: 'boolean', def: 'true' },
        { name: 'fill', type: 'boolean' },
        { name: 'count', type: 'boolean' },
        { name: 'maxLength', type: 'number' },
        { name: 'size', type: `'sm' | 'md' | 'lg'`, def: `'lg'` },
        { name: 'invalid', type: 'boolean' },
        { name: 'className', type: 'string' },
        { name: 'ref', type: 'Ref<HTMLTextAreaElement>' },
      ],
      `Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'size' | 'rows'>`,
    ),
  ],
});
