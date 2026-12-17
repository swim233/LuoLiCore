import { useEffect } from 'react';
import { Seg } from '../../src/controls';
import type { SegProps } from '../../src/controls';
import { LINE_MAX, lineWidth } from './jsx';
import { definePage, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 分段选择的页面定义：舞台里的分段用户自己也能点（点了以后调节的格子、用法代码跟着变）。
   自动演示：指针依次挪到某一段上、真的点一下，再换成两项的样子 */

const controls = [
  {
    key: 'value',
    label: '当前项',
    kind: 'seg',
    options: [
      ['system', '跟随系统'],
      ['on', '开'],
      ['off', '关'],
    ],
    init: 'on',
  },
  {
    key: 'count',
    label: '项数',
    kind: 'seg',
    options: [
      ['2', '两项'],
      ['3', '三项'],
    ],
    init: '3',
  },
] as const satisfies readonly Control[];
export type SegValues = ValuesOf<typeof controls>;

const ALL = [
  ['system', '跟随系统'],
  ['on', '开'],
  ['off', '关'],
] as const;

/** 现在有哪几项：三项是跟随系统、开、关，两项是开、关 */
export function segItems(count: string): readonly (readonly [string, string])[] {
  return count === '2' ? ALL.slice(1) : ALL;
}
/** 当前项：两项的样子里没有「跟随系统」，选着它的话算「开」 */
export function segValue(v: SegValues): string {
  return segItems(v.count).some(([id]) => id === v.value) ? v.value : 'on';
}

/** 引入的几行：用法里有 useState，要引 */
export function segImports(): string {
  return [`import { useState } from 'react';`, `import { Seg } from '@luoli/ui/controls';`].join(
    '\n',
  );
}

/** 用法的几行：当前项是状态里的值（初值写出来），项数照当前的 */
export function segUsage(v: SegValues): string {
  const decl = `const [v, setV] = useState('${segValue(v)}');`;
  return [
    /* 当前项是 off、system 时一行放不下右边那一栏，在等号后面断开 */
    ...(lineWidth(decl) > LINE_MAX
      ? [`const [v, setV] =`, `  useState('${segValue(v)}');`]
      : [decl]),
    '',
    '<Seg',
    '  label="动画"',
    '  value={v}',
    '  onPick={setV}',
    '  items={[',
    ...segItems(v.count).map(([id, text]) => `    ['${id}', '${text}'],`),
    '  ]}',
    '/>',
  ].join('\n');
}

export const segPage = definePage({
  zoom: 2.6,
  controls,
  related: ['switch', 'tabs', 'radio'],
  glow: () => 'rgba(83, 233, 241, 0.36)',
  script: [
    { wait: 800, to: { sel: '[data-v="off"]' } },
    { wait: 800, click: true, result: { value: 'off' } },
    { wait: 1500, to: { sel: '[data-v="system"]' } },
    { wait: 800, click: true, result: { value: 'system' } },
    { wait: 1500, to: { sel: '[data-v="on"]' } },
    { wait: 800, click: true, result: { value: 'on' } },
    { wait: 1400, to: 'away' },
    { wait: 900, set: { count: '2' } },
    { wait: 1400, to: { sel: '[data-v="off"]' } },
    { wait: 800, click: true, result: { value: 'off' } },
    { wait: 1500, to: { sel: '[data-v="on"]' } },
    { wait: 800, click: true, result: { value: 'on' } },
    { wait: 1200, to: 'away' },
    { wait: 800, set: { count: '3' } },
    { wait: 800 },
  ],
  Stage: ({ v, set }) => {
    const value = segValue(v);
    /* 项数从三项改成两项时，当前项正好是「跟随系统」：把当前项也改过来，调节的格子才和舞台一致 */
    useEffect(() => {
      if (value !== v.value) set({ value });
    }, [value, v.value, set]);
    return (
      <Seg
        label="动画"
        value={value}
        onPick={(next) => set({ value: next })}
        items={segItems(v.count)}
      />
    );
  },
  imports: segImports,
  usage: segUsage,
  tables: [
    propsTable<SegProps<string>>(
      [
        { name: 'value', type: 'T' },
        { name: 'items', type: 'readonly (readonly [T, ReactNode, string?])[]' },
        { name: 'onPick', type: '(value: T) => void' },
        { name: 'disabled', type: 'boolean' },
        { name: 'label', type: 'string' },
        { name: 'labelledBy', type: 'string' },
        { name: 'ref', type: 'Ref<HTMLDivElement>' },
      ],
      `Omit<HTMLAttributes<HTMLDivElement>, 'onChange' | 'role'>`,
    ),
  ],
});
