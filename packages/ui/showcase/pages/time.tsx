import { Time } from '../../src/controls';
import type { TimeProps } from '../../src/controls';
import { jsx } from './jsx';
import { definePage, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 时间的页面定义：只是摆着看的，没有指针。舞台里「现在」固定在一个时间，调节里选离现在多久：今天写时分、昨天写「昨天」（带钟点的写「昨天 16:48」）、更早写月日（带钟点的加时分）、跨年写年月日（带钟点的加时分） */

/** 演示的「现在」：本地时间 2026-12-09 15:30（固定，页面上看到的不随真实时间变） */
export const DEMO_NOW = new Date(2026, 11, 9, 15, 30);

/** [选项值, 选项上的字, 演示的时间] */
const WHEN = [
  ['today', '今天', new Date(2026, 11, 9, 9, 5)],
  ['yesterday', '昨天', new Date(2026, 11, 8, 16, 48)],
  ['earlier', '更早', new Date(2026, 11, 6, 16, 48)],
  ['year', '跨年', new Date(2025, 11, 31, 23, 59)],
] as const;

const controls = [
  {
    key: 'when',
    label: '离现在',
    kind: 'seg',
    options: WHEN.map(([id, label]) => [id, label] as const),
    init: 'today',
  },
  { key: 'clock', label: '带钟点', kind: 'switch', init: false },
] as const satisfies readonly Control[];
export type TimeValues = ValuesOf<typeof controls>;

const at = (id: string) => (WHEN.find(([k]) => k === id) ?? WHEN[0])[2];

/** 用法的几行：value 是毫秒时间戳或 Date；now 不写取当前时间；clock 是带钟点的（昨天写「昨天 21:05」，时间线里的消息、事件用；列表行右上角用短的） */
export function timeUsage(v: TimeValues): string {
  return jsx(
    'Time',
    v.clock ? ['value={message.createdAt}', 'clock'] : ['value={message.createdAt}'],
  );
}

export const timePage = definePage({
  zoom: 3.2,
  controls,
  preset: 'when',
  related: ['row', 'avatar', 'title'],
  glow: () => 'rgba(141, 148, 163, 0.16)',
  script: [
    { wait: 2200, set: { when: 'yesterday' } },
    { wait: 2200, set: { when: 'earlier' } },
    { wait: 2200, set: { when: 'year' } },
    { wait: 2200, set: { when: 'yesterday', clock: true } },
    { wait: 2200, set: { when: 'today', clock: false } },
    { wait: 1500 },
  ],
  Stage: ({ v }) => <Time value={at(v.when)} now={DEMO_NOW} clock={v.clock} />,
  imports: () => `import { Time } from '@luoli/ui/controls';`,
  usage: (v) => timeUsage(v),
  tables: [
    propsTable<TimeProps>(
      [
        { name: 'value', type: 'number | Date' },
        { name: 'now', type: 'number | Date' },
        { name: 'clock', type: 'boolean' },
      ],
      `Omit<HTMLAttributes<HTMLTimeElement>, 'children'>`,
    ),
  ],
});
