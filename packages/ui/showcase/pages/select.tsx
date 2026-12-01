import { useRef } from 'react';
import { Select } from '../../src/forms';
import type { SelectItems, SelectProps } from '../../src/forms';
import { disabledControl, formSize, invalidControl, sizeAttr, sizeControl } from './form-common';
import { lit, stateBlock, strAttr } from './jsx';
import { definePage, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 下拉选择的页面定义：带浮层的第一页。舞台里的下拉选择按原大小摆（zoom 1，浮层画在舞台里面，不跟着放大），
   下面留出地方给展开的浮层；「展开」是受控的 open，是演示和舞台之间传的状态（hidden：不画调节的格子，不算改过），用户自己点开、收起会写回它。
   自动演示：指针挪到钮上、展开（长开）、挪到某一项上、选中（钮上的字换掉、浮层收起），选三次，最后回到初始的当前项。
   Base UI 在浮层打开时把键盘焦点放进浮层、收起时放回钮上：用户的焦点在舞台外面的输入框里、或者开着一个浮层（调节格子里的下拉选择）里时，演示不展开（只换值）；
   演示展开又收起以后，焦点回到展开之前的地方（见 useAutoDemo 里的 popup、restore） */

const controls = [
  {
    key: 'value',
    label: '当前项',
    kind: 'select',
    options: [
      ['demo-chat', 'demo-chat'],
      ['demo-chat-fast', 'demo-chat-fast'],
      ['demo-vision', 'demo-vision'],
      ['', '未选'],
    ],
    init: 'demo-chat',
  },
  {
    key: 'items',
    label: '选项',
    kind: 'seg',
    options: [
      ['plain', '平常'],
      ['groups', '分组'],
      ['many', '很多项'],
    ],
    init: 'plain',
  },
  { key: 'placeholder', label: '占位文字', kind: 'text', init: '选择模型' },
  sizeControl,
  invalidControl,
  disabledControl,
  { key: 'open', label: '展开', kind: 'switch', init: false, hidden: true },
] as const satisfies readonly Control[];
export type SelectValues = ValuesOf<typeof controls>;

/** 三种选项：平常的（带右边的小字、最后一项停用）、分组的、很多项的（三个模型加 33 个，里面滚）。
   前三项在三种里都是 demo-chat、demo-chat-fast、demo-vision，演示的脚本按「第几项」找，三种都用得上 */
const PLAIN: SelectItems = [
  { value: 'demo-chat', label: 'demo-chat' },
  { value: 'demo-chat-fast', label: 'demo-chat-fast', hint: '快' },
  { value: 'demo-vision', label: 'demo-vision' },
  { value: 'demo-old', label: 'demo-old', disabled: true },
];
const GROUPS: SelectItems = [
  {
    label: '常用',
    options: [
      { value: 'demo-chat', label: 'demo-chat' },
      { value: 'demo-chat-fast', label: 'demo-chat-fast' },
      { value: 'demo-vision', label: 'demo-vision' },
    ],
  },
  { label: '旧版', options: [{ value: 'demo-old', label: 'demo-old', disabled: true }] },
];
const MANY: SelectItems = [
  ...['demo-chat', 'demo-chat-fast', 'demo-vision'],
  ...Array.from({ length: 33 }, (_, i) => `demo-${i + 4}`),
].map((id) => ({ value: id, label: id }));
/** 浮层里第 n 项（从 1 数）的选择器：平常和很多项的直接排在列表里，分组的在组里、前面多一个组名 */
export const itemSel = (n: number): string =>
  `.ll-select-item:nth-of-type(${n}):not(.ll-menu-group > *), .ll-menu-group > .ll-select-item:nth-of-type(${n + 1})`;
export const selectItems = (kind: string): SelectItems =>
  kind === 'groups' ? GROUPS : kind === 'many' ? MANY : PLAIN;

/** 用法里的选项（MODELS）怎么写：和舞台里的三种一一对上 */
function modelsDecl(kind: string): string[] {
  if (kind === 'groups')
    return [
      'const MODELS = [',
      `  { label: '常用',`,
      '    options: [',
      `      { value: 'demo-chat',`,
      `        label: 'demo-chat' },`,
      `      { value: 'demo-chat-fast',`,
      `        label: 'demo-chat-fast' },`,
      `      { value: 'demo-vision',`,
      `        label: 'demo-vision' },`,
      '    ] },',
      `  { label: '旧版',`,
      '    options: [',
      `      { value: 'demo-old',`,
      `        label: 'demo-old',`,
      '        disabled: true },',
      '    ] },',
      '];',
    ];
  if (kind === 'many')
    return [
      'const MODELS = [',
      `  'demo-chat',`,
      `  'demo-chat-fast',`,
      `  'demo-vision',`,
      '  ...Array.from(',
      '    { length: 33 },',
      '    (_, i) => `demo-${i + 4}`,',
      '  ),',
      '].map((id) => ({',
      '  value: id,',
      '  label: id,',
      '}));',
    ];
  return [
    'const MODELS = [',
    `  { value: 'demo-chat',`,
    `    label: 'demo-chat' },`,
    `  { value: 'demo-chat-fast',`,
    `    label: 'demo-chat-fast',`,
    `    hint: '快' },`,
    `  { value: 'demo-vision',`,
    `    label: 'demo-vision' },`,
    `  { value: 'demo-old',`,
    `    label: 'demo-old',`,
    '    disabled: true },',
    '];',
  ];
}

/** 用法的几行：当前项是状态里的值（没选是 null）；展开是浮层自己的事，不写。和默认值一样的属性不写 */
export function selectUsage(v: SelectValues): string {
  return [
    ...modelsDecl(v.items),
    '',
    ...stateBlock('model', [v.value ? lit(v.value) : 'null'], '<string | null>(', ')'),
    '',
    '<Select',
    '  aria-label="模型"',
    '  options={MODELS}',
    '  value={model}',
    '  onValueChange={setModel}',
    v.placeholder ? `  ${strAttr('placeholder', v.placeholder)}` : null,
    sizeAttr(v.size) ? `  ${sizeAttr(v.size)}` : null,
    v.invalid ? '  invalid' : null,
    v.disabled ? '  disabled' : null,
    '/>',
  ]
    .filter((line) => line !== null)
    .join('\n');
}

export const selectPage = definePage({
  zoom: 1,
  controls,
  stageHeight: 440,
  preset: 'items',
  related: ['form-field', 'dropdown', 'radio'],
  spot: (v) => (v.invalid ? 'rgba(230, 120, 120, 0.26)' : 'rgba(138, 156, 240, 0.3)'),
  script: [
    { wait: 900, to: { sel: '.ll-dd' } },
    { wait: 700, press: true, popup: true, set: { open: true } },
    { wait: 1300, to: { sel: itemSel(2), move: true } },
    { wait: 800, press: true, set: { value: 'demo-chat-fast', open: false }, restore: true },
    { wait: 1300, to: { sel: '.ll-dd' } },
    { wait: 700, press: true, popup: true, set: { open: true } },
    { wait: 1300, to: { sel: itemSel(3), move: true } },
    { wait: 800, press: true, set: { value: 'demo-vision', open: false }, restore: true },
    { wait: 1300, to: { sel: '.ll-dd' } },
    { wait: 700, press: true, popup: true, set: { open: true } },
    { wait: 1300, to: { sel: itemSel(1), move: true } },
    { wait: 800, press: true, set: { value: 'demo-chat', open: false }, restore: true },
    { wait: 1000, to: 'away' },
  ],
  Stage: ({ v, set }) => {
    /* 浮层画在这一块里面（container）：不被舞台的放大带歪，鼠标移到浮层上也算在舞台里 */
    const box = useRef<HTMLDivElement>(null);
    return (
      <div className="sp-select-box" ref={box}>
        <div className="sp-fm-box">
          <Select
            aria-label="模型"
            options={selectItems(v.items)}
            value={v.value || null}
            onValueChange={(value) => set({ value: value ?? '' })}
            placeholder={v.placeholder || undefined}
            size={formSize(v.size)}
            invalid={v.invalid}
            disabled={v.disabled}
            open={v.open}
            onOpenChange={(open) => set({ open })}
            container={box}
          />
        </div>
      </div>
    );
  },
  imports: () =>
    [`import { useState } from 'react';`, `import { Select } from '@luoli/ui/forms';`].join('\n'),
  usage: selectUsage,
  tables: [
    propsTable<SelectProps>([
      { name: 'options', type: 'SelectItems' },
      { name: 'value', type: 'string | null' },
      { name: 'defaultValue', type: 'string | null' },
      { name: 'onValueChange', type: '(value: string | null) => void' },
      { name: 'placeholder', type: 'string' },
      { name: 'size', type: `'sm' | 'md' | 'lg'`, def: `'lg'` },
      { name: 'invalid', type: 'boolean' },
      { name: 'disabled', type: 'boolean' },
      { name: 'readOnly', type: 'boolean' },
      { name: 'required', type: 'boolean' },
      { name: 'name', type: 'string' },
      { name: 'id', type: 'string' },
      { name: 'aria-label', type: 'string' },
      { name: 'open', type: 'boolean' },
      { name: 'defaultOpen', type: 'boolean' },
      { name: 'onOpenChange', type: '(open: boolean) => void' },
      {
        name: 'container',
        type: 'HTMLElement | null | RefObject<HTMLElement | null>',
        def: '<body>',
      },
      { name: 'className', type: 'string' },
      { name: 'ref', type: 'Ref<HTMLButtonElement>' },
    ]),
  ],
});
