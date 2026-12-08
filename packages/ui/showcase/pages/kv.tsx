import { Kv, KvItem } from '../../src/layout';
import type { KvItemProps, KvProps } from '../../src/layout';
import { jsx, jsxOpen } from './jsx';
import { definePage, named, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 名称和值的页面定义：只是摆着看的，没有指针。名称一列定宽（值的左边缘对齐），值能换行，名称和值对基线；等宽的值一种。
   能调：名称一列的宽、值是不是很长（看换行）、其中一项用等宽。自动演示：加宽名称一列、换成长值、再用等宽 */

const controls = [
  {
    key: 'width',
    label: '名称一列的宽',
    kind: 'slider',
    min: 64,
    max: 160,
    step: 8,
    unit: 'px',
    init: 88,
  },
  { key: 'long', label: '值很长', kind: 'switch', init: false },
  { key: 'mono', label: '一项等宽', kind: 'switch', init: false },
] as const satisfies readonly Control[];
export type KvValues = ValuesOf<typeof controls>;

const LONG = '这是一段很长很长的值，窄的时候会在这一列里换行，名称不动。';

/** 用法的几行：名称的宽是 88（默认）时不写；等宽的值写 mono */
export function kvUsage(v: KvValues): string {
  return [
    ...jsxOpen('Kv', v.width !== 88 ? [`labelWidth={${v.width}}`] : []),
    ...jsx('KvItem', ['label="周期"'], '每周日 20:00', 2).split('\n'),
    ...jsx(
      'KvItem',
      ['label="编号"', v.mono ? 'mono' : null].filter((a) => a !== null),
      'a3f9',
      2,
    ).split('\n'),
    '</Kv>',
  ].join('\n');
}

export const kvPage = definePage({
  zoom: 2,
  blurb: '详情里成组出现的名称和值',
  controls,
  related: ['setrow', 'window', 'title'],
  glow: () => 'rgba(83, 233, 241, 0.3)',
  script: [
    { wait: 2000, set: { width: 120 } },
    { wait: 2500, set: { long: true } },
    { wait: 2500, set: { mono: true } },
    { wait: 2500, set: { width: 88, long: false, mono: false } },
    { wait: 1000 },
  ],
  Stage: ({ v }) => (
    <div className="sp-kv-box">
      <Kv labelWidth={v.width}>
        <KvItem label="周期">每周日 20:00</KvItem>
        <KvItem label="下次触发">{v.long ? LONG : '12-13 20:00'}</KvItem>
        <KvItem label="由谁创建">小明</KvItem>
        <KvItem label="编号" mono={v.mono}>
          a3f9
        </KvItem>
      </Kv>
    </div>
  ),
  imports: () => `import { Kv, KvItem } from '@luoli/ui/layout';`,
  usage: kvUsage,
  tables: [
    named(
      'Kv',
      propsTable<KvProps>(
        [{ name: 'labelWidth', type: 'string | number', def: '88' }],
        'HTMLAttributes<HTMLDListElement>',
      ),
    ),
    named(
      'KvItem',
      propsTable<KvItemProps>([
        { name: 'label', type: 'ReactNode' },
        { name: 'mono', type: 'boolean' },
        { name: 'children', type: 'ReactNode' },
      ]),
    ),
  ],
});
