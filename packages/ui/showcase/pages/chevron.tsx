import { useState } from 'react';
import { Chevron } from '../../src/controls';
import type { ChevronProps } from '../../src/controls';
import { definePage, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 小箭头的页面定义：方向的变化有过渡。「自动」是不写 dir：朝右，父元素 aria-expanded 为 true 时转向下，
   舞台里的箭头套在一个按钮里，点一下展开、再点一下收起（用户自己也能点）。
   自动演示：指针挪到按钮上点两下（展开、收起），再依次换四个方向，最后回到自动 */

const controls = [
  {
    key: 'dir',
    label: '方向',
    kind: 'seg',
    options: [
      ['auto', '自动'],
      ['right', 'right'],
      ['down', 'down'],
      ['left', 'left'],
      ['up', 'up'],
    ],
    init: 'auto',
  },
] as const satisfies readonly Control[];
export type ChevronValues = ValuesOf<typeof controls>;

/** 用法的几行：自动是放在带 aria-expanded 的按钮里（展开时箭头转向下）；指定方向就直接写 dir */
export function chevronUsage(v: ChevronValues): string {
  return v.dir === 'auto'
    ? [
        '<button',
        '  aria-expanded={open}',
        '  onClick={toggle}',
        '>',
        '  摘要',
        '  <Chevron />',
        '</button>',
      ].join('\n')
    : `<Chevron dir="${v.dir}" />`;
}

function ChevronStage({ v }: { v: ChevronValues }) {
  const [open, setOpen] = useState(false);
  const auto = v.dir === 'auto';
  return (
    <button
      type="button"
      className="sp-chev-line"
      aria-expanded={auto ? open : undefined}
      onClick={() => setOpen(!open)}
    >
      摘要
      <Chevron dir={auto ? undefined : (v.dir as NonNullable<ChevronProps['dir']>)} />
    </button>
  );
}

export const chevronPage = definePage({
  zoom: 2.4,
  controls,
  preset: 'dir',
  related: ['fold', 'button', 'icons'],
  glow: () => 'rgba(83, 233, 241, 0.32)',
  script: [
    { wait: 900, to: { sel: 'button' } },
    { wait: 1000, click: true },
    { wait: 1700, click: true },
    { wait: 1200, set: { dir: 'down' } },
    { wait: 1400, set: { dir: 'left' } },
    { wait: 1400, set: { dir: 'up' } },
    { wait: 1400, set: { dir: 'right' } },
    { wait: 1400, set: { dir: 'auto' } },
    { wait: 1000, to: 'away' },
    { wait: 900 },
  ],
  Stage: ChevronStage,
  imports: () => `import { Chevron } from '@luoli/ui/controls';`,
  usage: chevronUsage,
  tables: [
    propsTable<ChevronProps>(
      [
        { name: 'dir', type: `'right' | 'down' | 'left' | 'up'`, def: `'right'` },
        { name: 'edge', type: `'start' | 'end'` },
      ],
      'HTMLAttributes<HTMLSpanElement>',
    ),
  ],
});
