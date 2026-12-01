import { useState } from 'react';
import { ListEdit, cleanList } from '../../src/forms';
import type { ListEditProps, ListRules } from '../../src/forms';
import { disabledControl, formSize, sizeAttr, sizeControl } from './form-common';
import { arrayState, jsx, strAttr } from './jsx';
import { definePage, propsTable } from './types';
import type { Control, Step, ValuesOf } from './types';

/* 列表编辑的页面定义：舞台里是面板设置里「唤醒词」那样的一组文字，用户自己能点「添加」、点删除、在行里打字和按回车。
   列表的值是一组文字，调节的格子放不下：「内容」是一个多行项，一行一项（空列表是空字符串）。
   规则 rules 的三项都能调：项数上限（max）、禁止重复（unique）、区分大小写（caseSensitive，判断重复时用）。
   舞台自己记着编辑中的列表（刚点「添加」还没填的空行也在里面），和「内容」对齐的是去掉空行、去重以后的样子：
   用户在舞台里改了，「内容」和用法代码里的初值跟着变；从外面（调节的格子、演示）换了「内容」，舞台里的列表就按它重来。
   自动演示（都是换值，不真的点「添加」和删除钮：点了会把键盘焦点挪进列表）：加一个空行、一个字一个字填上（先填成重复的，标红）、
   删掉一行、回到初始；输入框的焦点只是显示出来的（强制的类）。
   库的限制：从外面把列表换成长度不同的，ListEdit 整个重来（没有长出、收起的动画；只有用户自己点「添加」、删除钮才播）；
   所以演示里看不到行长出来、收起的动效，长度一样、字换了的变化是直接换字 */

const controls = [
  { key: 'items', label: '内容', kind: 'multiline', init: 'nori\n洛璃' },
  { key: 'placeholder', label: '占位文字', kind: 'text', init: '唤醒词' },
  { key: 'max', label: '项数上限', kind: 'slider', min: 2, max: 8, init: 5 },
  { key: 'unique', label: '禁止重复', kind: 'switch', init: true },
  { key: 'caseSensitive', label: '区分大小写', kind: 'switch', init: false },
  sizeControl,
  disabledControl,
] as const satisfies readonly Control[];
export type ListEditValues = ValuesOf<typeof controls>;

/** 「内容」是一行一项（空的是空列表） */
export const parseItems = (text: string): string[] => (text === '' ? [] : text.split('\n'));
const joinItems = (items: readonly string[]): string => items.join('\n');
const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/** 规则：项数上限一定带；禁止重复是默认，关掉才写；区分大小写默认关，打开才写 */
const rulesOf = (v: ListEditValues): ListRules => ({
  max: v.max,
  ...(v.unique ? {} : { unique: false }),
  ...(v.caseSensitive ? { caseSensitive: true } : {}),
});

/** 用法里的 rules：只有一个规则时一行写得下就一行，几个规则一个一行 */
function rulesAttr(v: ListEditValues): string[] {
  const rules = [
    `max: ${v.max}`,
    ...(v.unique ? [] : ['unique: false']),
    ...(v.caseSensitive ? ['caseSensitive: true'] : []),
  ];
  return rules.length === 1
    ? [`rules={{ ${rules[0]} }}`]
    : ['rules={{', ...rules.map((r) => `  ${r},`), '}}'];
}

/** 用法的几行：初值是去掉空行、去重以后的「内容」；和默认值一样的属性不写 */
export function listEditUsage(v: ListEditValues): string {
  const words = cleanList(parseItems(v.items), rulesOf(v));
  return [
    ...arrayState('words', words),
    '',
    jsx('ListEdit', [
      'aria-label="唤醒词"',
      'value={words}',
      'onChange={setWords}',
      ...(v.placeholder ? [strAttr('placeholder', v.placeholder)] : []),
      ...rulesAttr(v),
      ...(sizeAttr(v.size) ? [sizeAttr(v.size)!] : []),
      ...(v.disabled ? ['disabled'] : []),
    ]),
  ].join('\n');
}

/** 在已有的几行后面一个字一个字填一行：每个字隔 each 毫秒 */
function typeRow(base: string, text: string, each: number): Step<ListEditValues>[] {
  const chars = Array.from(text);
  return chars.map((_, i) => ({
    wait: each,
    set: { items: `${base}\n${chars.slice(0, i + 1).join('')}` },
  }));
}

const ROW3 = '.ll-listedit-item:nth-child(3) .ll-input-el';

function ListStage({
  v,
  set,
}: {
  v: ListEditValues;
  set: (patch: Partial<ListEditValues>) => void;
}) {
  const rules = rulesOf(v);
  const external = parseItems(v.items);
  /* 编辑中的列表：和「内容」对不上（外面换了）就按「内容」重来；对得上就留着（空行也在里面） */
  const [rows, setRows] = useState<string[]>(external);
  const synced = sameList(cleanList(rows, rules), cleanList(external, rules));
  const shown = synced ? rows : external;
  if (!synced) setRows(external);
  return (
    <div className="sp-fm-list">
      <ListEdit
        aria-label="唤醒词"
        value={shown}
        onChange={(next) => {
          setRows(next);
          set({ items: joinItems(cleanList(next, rules)) });
        }}
        placeholder={v.placeholder || undefined}
        rules={rules}
        size={formSize(v.size)}
        disabled={v.disabled}
      />
    </div>
  );
}

export const listEditPage = definePage({
  zoom: 1.5,
  blurb: '一组可增删的文字，如唤醒词、白名单',
  controls,
  stageHeight: 460,
  preset: 'size',
  related: ['input', 'form-field', 'form-sample'],
  spot: () => 'rgba(138, 156, 240, 0.3)',
  script: [
    { wait: 1200, to: { sel: '.ll-listedit-add' } },
    { wait: 800, press: true, set: { items: 'nori\n洛璃\n' }, focus: ROW3 },
    ...typeRow('nori\n洛璃', 'nori', 260),
    { wait: 1500 },
    ...typeRow('nori\n洛璃', 'luoli', 200),
    { wait: 1400, to: { sel: '.ll-listedit-item:nth-child(2) .ll-listedit-del' }, focus: false },
    { wait: 800, press: true, set: { items: 'nori\nluoli' } },
    { wait: 1500, to: 'away' },
    { wait: 800, set: { items: 'nori\n洛璃' } },
    { wait: 800 },
  ],
  Stage: ListStage,
  imports: () =>
    [`import { useState } from 'react';`, `import { ListEdit } from '@luoli/ui/forms';`].join('\n'),
  usage: listEditUsage,
  tables: [
    propsTable<ListEditProps>([
      { name: 'value', type: 'string[]' },
      { name: 'defaultValue', type: 'string[]' },
      { name: 'onChange', type: '(items: string[]) => void' },
      { name: 'rules', type: 'ListRules' },
      { name: 'placeholder', type: 'string' },
      { name: 'size', type: `'sm' | 'md' | 'lg'`, def: `'lg'` },
      { name: 'disabled', type: 'boolean' },
      { name: 'addLabel', type: 'string', def: `'添加'` },
      { name: 'itemLabel', type: '(index: number) => string', def: '第 n 项' },
      { name: 'removeLabel', type: '(item: string) => string', def: '删除 xxx' },
      { name: 'aria-label', type: 'string' },
      { name: 'className', type: 'string' },
    ]),
  ],
});
