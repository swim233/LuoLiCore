import { Meter, Roll } from '../../src/controls';
import type { MeterProps } from '../../src/controls';
import { definePage, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 能量槽的页面定义：数值一变自己就动（每次变大扫一道光），所以舞台里放一个滚动的数字加能量槽；
   脚本让数值一跳一跳地涨，涨满以后落回去 */

const controls = [
  { key: 'value', label: '数值', kind: 'slider', min: 0, max: 100, unit: '%', init: 32 },
  {
    key: 'tone',
    label: '色调',
    kind: 'seg',
    options: [
      ['normal', '默认'],
      ['danger', '危险'],
    ],
    init: 'normal',
  },
] as const satisfies readonly Control[];
export type MeterValues = ValuesOf<typeof controls>;

/** 用法的几行：色调是默认的不写 */
export function meterUsage(v: MeterValues): string {
  return [
    '<Meter',
    `  value={${(v.value / 100).toFixed(2)}}`,
    v.tone === 'danger' ? '  tone="danger"' : null,
    '  label="今日额度"',
    '/>',
  ]
    .filter((line) => line !== null)
    .join('\n');
}

export const meterPage = definePage({
  zoom: 2.2,
  controls,
  spot: (v) => (v.tone === 'danger' ? 'rgba(229, 138, 138, 0.3)' : 'rgba(233, 201, 135, 0.22)'),
  related: ['roll', 'stat', 'slider'],
  script: [
    { wait: 900, set: { value: 58 } },
    { wait: 1600, set: { value: 81 } },
    { wait: 1600, set: { value: 96 } },
    { wait: 1700, set: { tone: 'danger' } },
    { wait: 1500, set: { tone: 'normal', value: 14 } },
    { wait: 1600, set: { value: 32 } },
    { wait: 1200 },
  ],
  Stage: ({ v }) => (
    <div className="sp-meter">
      <span className="sp-meter-num">
        <Roll value={v.value} />
        <i>%</i>
      </span>
      <Meter
        value={v.value / 100}
        tone={v.tone === 'danger' ? 'danger' : undefined}
        label="今日额度"
      />
    </div>
  ),
  imports: () => `import { Meter } from '@luoli/ui/controls';`,
  usage: meterUsage,
  tables: [
    propsTable<MeterProps>(
      [
        { name: 'value', type: 'number' },
        { name: 'tone', type: `'danger'` },
        { name: 'label', type: 'string', def: `''` },
      ],
      `Omit<HTMLAttributes<HTMLDivElement>, 'children'>`,
    ),
  ],
});
