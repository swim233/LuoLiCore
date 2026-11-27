import { Roll } from '../../src/controls';
import type { RollProps } from '../../src/controls';
import { jsx } from './jsx';
import { definePage, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 数字滚动的页面定义：数值一变就从旧值滚到新值（0.9 秒），所以舞台里放一个大数字，脚本让数值一跳一跳地变、中间换一次格式。
   格式（fmt）收的是滚动途中的小数，所以几种现成写法都先取整或定小数位数 */

/* code 是用法里 fmt 的写法；percent 的函数放不进右边那一栏的一行，写成 pct 放在前面（decl） */
const FORMATS = {
  /* 千分位是组件自己的默认，不传 fmt */
  thousands: { text: undefined, code: null, decl: null },
  integer: { text: (n: number) => n.toFixed(0), code: 'fmt={(n) => n.toFixed(0)}', decl: null },
  decimal: { text: (n: number) => n.toFixed(1), code: 'fmt={(n) => n.toFixed(1)}', decl: null },
  percent: {
    text: (n: number) => `${n.toFixed(1)}%`,
    code: 'fmt={pct}',
    decl: ['const pct = (n: number) =>', '  `${n.toFixed(1)}%`;', ''],
  },
} as const;
type FormatId = keyof typeof FORMATS;

const controls = [
  { key: 'value', label: '数值', kind: 'slider', min: 0, max: 1000000, step: 1, init: 1280 },
  {
    key: 'format',
    label: '格式',
    kind: 'select',
    options: [
      ['thousands', '千分位'],
      ['integer', '整数'],
      ['decimal', '一位小数'],
      ['percent', '百分比'],
    ],
    init: 'thousands',
  },
] as const satisfies readonly Control[];
export type RollValues = ValuesOf<typeof controls>;

/** 用法的几行：格式是千分位（默认）的不写 fmt；percent 在前面多一个 pct 函数 */
export function rollUsage(v: RollValues): string {
  const format = FORMATS[v.format as FormatId] ?? FORMATS.thousands;
  return [
    ...(format.decl ?? []),
    jsx('Roll', format.code ? [`value={${v.value}}`, format.code] : [`value={${v.value}}`]),
  ].join('\n');
}

export const rollPage = definePage({
  zoom: 2.4,
  controls,
  spot: () => 'rgba(233, 201, 135, 0.2)',
  related: ['stat', 'meter', 'slider'],
  script: [
    { wait: 1300, set: { value: 4820 } },
    { wait: 1700, set: { value: 62500 } },
    { wait: 1900, set: { value: 987654 } },
    { wait: 1900, set: { format: 'percent', value: 62 } },
    { wait: 1900, set: { value: 87 } },
    { wait: 1900, set: { format: 'thousands', value: 1280 } },
    { wait: 1200 },
  ],
  Stage: ({ v }) => (
    <span className="sp-roll-num">
      {/* Roll 只在数值变时重写文字，换格式不会自己重排，所以换格式时重新挂一个 */}
      <Roll key={v.format} value={v.value} fmt={FORMATS[v.format as FormatId]?.text} />
    </span>
  ),
  imports: () => `import { Roll } from '@luoli/ui/controls';`,
  usage: rollUsage,
  tables: [
    propsTable<RollProps>(
      [
        { name: 'value', type: 'number' },
        { name: 'fmt', type: '(n: number) => string', def: '千分位' },
      ],
      `Omit<HTMLAttributes<HTMLSpanElement>, 'children'>`,
    ),
  ],
});
