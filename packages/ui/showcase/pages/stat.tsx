import { Meter, Roll, Stat } from '../../src/controls';
import type { StatProps } from '../../src/controls';
import { jsx } from './jsx';
import { definePage, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 统计格的页面定义：只是摆着看的，没有指针。数字放在 Roll 里，所以数值一变数字自己滚（统计格自己不滚）；
   下面的能量槽是统计格的 children，数值按 0 到 999 对着 0 到 1 走。
   hero 不显示名称（大数字后面跟单位），row 不显示单位；自动演示依次换数值、加上能量槽、换三种样子 */

const controls = [
  {
    key: 'variant',
    label: '样式',
    kind: 'seg',
    options: [
      ['tile', '默认'],
      ['hero', 'hero'],
      ['row', 'row'],
    ],
    init: 'tile',
  },
  {
    key: 'size',
    label: '方格的大小',
    kind: 'seg',
    options: [
      ['sm', '小 · 圆角 10'],
      ['md', '大 · 圆角 12'],
    ],
    init: 'sm',
  },
  { key: 'label', label: '名称', kind: 'text', init: '今天的回复' },
  { key: 'value', label: '数值', kind: 'slider', min: 0, max: 999, init: 128 },
  { key: 'unit', label: '单位', kind: 'text', init: '次回复' },
  { key: 'meter', label: '能量槽', kind: 'switch', init: false },
] as const satisfies readonly Control[];
export type StatValues = ValuesOf<typeof controls>;

/** 能量槽的值：数值对着 0 到 999 */
const meterValue = (value: number) => Math.round((value / 999) * 100) / 100;

/** 用法的几行：样式是默认（方格）的不写 variant，方格是大的才写 size="md"；hero 不写名称、row 不写单位（它们显示不出来）；没有能量槽时自闭合 */
export function statUsage(v: StatValues): string {
  const attrs = [
    v.variant !== 'tile' ? `variant="${v.variant}"` : null,
    v.variant === 'tile' && v.size === 'md' ? 'size="md"' : null,
    v.variant !== 'hero' ? `label="${v.label}"` : null,
    `value={<Roll value={${v.value}} />}`,
    v.variant === 'hero' && v.unit ? `unit="${v.unit}"` : null,
  ].filter((a) => a !== null);
  if (!v.meter) return jsx('Stat', attrs);
  const meter = jsx(
    'Meter',
    [`value={${meterValue(v.value).toFixed(2)}}`, `label="${v.label}"`],
    undefined,
    2,
  );
  return ['<Stat', ...attrs.map((a) => `  ${a}`), '>', meter, '</Stat>'].join('\n');
}

export const statPage = definePage({
  zoom: 2,
  blurb: '带名称的数字',
  controls,
  preset: 'variant',
  related: ['roll', 'meter', 'badge'],
  script: [
    { wait: 1400, set: { value: 256 } },
    { wait: 1800, set: { meter: true } },
    { wait: 2000, set: { variant: 'row', value: 512 } },
    { wait: 2000, set: { variant: 'hero', meter: false, value: 999 } },
    { wait: 2000, set: { variant: 'tile', value: 128 } },
    { wait: 1200 },
  ],
  Stage: ({ v }) => (
    <div className="sp-stat-box">
      <Stat
        variant={v.variant === 'tile' ? undefined : (v.variant as 'hero' | 'row')}
        size={v.variant === 'tile' && v.size === 'md' ? 'md' : undefined}
        label={v.label}
        value={<Roll value={v.value} />}
        unit={v.unit}
      >
        {v.meter && <Meter value={meterValue(v.value)} label={v.label} />}
      </Stat>
    </div>
  ),
  imports: (v) =>
    v.meter
      ? `import { Meter, Roll, Stat } from '@luoli/ui/controls';`
      : `import { Roll, Stat } from '@luoli/ui/controls';`,
  usage: statUsage,
  tables: [
    propsTable<StatProps>(
      [
        { name: 'variant', type: `'hero' | 'row'` },
        { name: 'size', type: `'sm' | 'md'`, def: `'sm'` },
        { name: 'label', type: 'ReactNode' },
        { name: 'value', type: 'ReactNode' },
        { name: 'unit', type: 'ReactNode' },
        { name: 'children', type: 'ReactNode' },
      ],
      `Omit<HTMLAttributes<HTMLDivElement>, 'children'>`,
    ),
  ],
});
