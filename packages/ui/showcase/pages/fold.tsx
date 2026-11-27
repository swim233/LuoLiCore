import { Chevron, Fold } from '../../src/controls';
import type { FoldProps } from '../../src/controls';
import { definePage, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 折叠的页面定义：舞台里的折叠是受控的（开着没有存在各项的值里），用户自己点头、演示点头都经 onOpenChange 把新状态写回去。
   默认是展开着的（收着时舞台里只有一行头，看不出是什么）。自动演示：指针挪到头上、真的点一下收起、再点一下展开，中间换一次标题，最后回到展开着；
   舞台里的折叠贴着舞台框的上沿，展开收起时头不动，内容往下长 */

const controls = [
  { key: 'title', label: '标题', kind: 'text', init: '已结束（3）' },
  { key: 'open', label: '展开', kind: 'switch', init: true },
] as const satisfies readonly Control[];
export type FoldValues = ValuesOf<typeof controls>;

const ROWS = ['每天 08:00 说说天气', '周五提醒小明交周报', '下周一 09:00 开会前提醒'];

/** 引入的几行：用法里有 useState，要引 */
export function foldImports(): string {
  return [
    `import { useState } from 'react';`,
    `import { Chevron, Fold } from '@luoli/ui/controls';`,
  ].join('\n');
}

/** 用法的几行：展开着没有是状态里的值（初值写出来），头里文字后面跟库的小箭头，展开时它自己转向下 */
export function foldUsage(v: FoldValues): string {
  return [
    'const [open, setOpen] =',
    `  useState(${v.open});`,
    '',
    '<Fold',
    '  open={open}',
    '  onOpenChange={setOpen}',
    '  head={',
    '    <>',
    `      ${v.title || '标题'}`,
    '      <Chevron />',
    '    </>',
    '  }',
    '>',
    '  {rows}',
    '</Fold>',
  ].join('\n');
}

export const foldPage = definePage({
  zoom: 2.4,
  controls,
  stageHeight: 460,
  related: ['chevron', 'tabs', 'row'],
  spot: () => 'rgba(138, 156, 240, 0.3)',
  script: [
    { wait: 1000, to: { sel: 'summary', at: [0.3, 0.5] } },
    { wait: 900, click: true, result: { open: false } },
    { wait: 2300, click: true, result: { open: true } },
    { wait: 1700, set: { title: '更早的任务（12）' } },
    { wait: 1200, click: true, result: { open: false } },
    { wait: 2000, click: true, result: { open: true } },
    { wait: 1600, to: 'away', set: { title: '已结束（3）' } },
    { wait: 800 },
  ],
  Stage: ({ v, set }) => (
    <div className="sp-fold-box">
      <Fold
        open={v.open}
        onOpenChange={(open) => set({ open })}
        head={
          <>
            {v.title || '标题'}
            <Chevron />
          </>
        }
      >
        <div className="ll-inset sp-fold-body" data-size="sm">
          {ROWS.map((row) => (
            <span key={row}>{row}</span>
          ))}
        </div>
      </Fold>
    </div>
  ),
  imports: foldImports,
  usage: foldUsage,
  tables: [
    propsTable<FoldProps>(
      [
        { name: 'head', type: 'ReactNode' },
        { name: 'headClassName', type: 'string' },
        { name: 'open', type: 'boolean' },
        { name: 'defaultOpen', type: 'boolean', def: 'false' },
        { name: 'onOpenChange', type: '(open: boolean) => void' },
        { name: 'children', type: 'ReactNode' },
      ],
      `Omit<DetailsHTMLAttributes<HTMLDetailsElement>, 'open' | 'children'>`,
    ),
  ],
});
