import { Dot } from '../../src/controls';
import type { DotProps, DotTone } from '../../src/controls';
import { jsx } from './jsx';
import { toneDots } from './tones';
import { definePage, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 状态点的页面定义：只是摆着看的，没有指针。库里只认色调；舞台里写的状态名是面板里这个色调对的洛璃的状态，意思写在点旁边的字里 */

/** [色调的选项值, 面板里这个色调对的状态名] */
const STATES = [
  ['default', '离线'],
  ['ok', '空闲'],
  ['accent', '回复中'],
  ['warn', '重试中'],
  ['danger', '出错'],
] as const;

const controls = [
  {
    key: 'tone',
    label: '色调',
    kind: 'select',
    options: [
      ['default', '默认'],
      ['accent', 'accent'],
      ['warn', 'warn'],
      ['danger', 'danger'],
      ['ok', 'ok'],
    ],
    init: 'ok',
  },
] as const satisfies readonly Control[];
export type DotValues = ValuesOf<typeof controls>;

/** 色调对的状态名（舞台里写在点旁边） */
export function stateName(tone: string): string {
  return STATES.find(([id]) => id === tone)?.[1] ?? '离线';
}

/** 用法的几行：点只是装饰，意思写在旁边的字里；默认色调（灰）不写 tone */
function dotUsage(v: DotValues): string {
  const dot = jsx('Dot', v.tone !== 'default' ? [`tone="${v.tone}"`] : []);
  return `${dot} ${stateName(v.tone)}`;
}

export const dotPage = definePage({
  zoom: 3,
  controls,
  preset: 'tone',
  dots: toneDots(['default', 'accent', 'warn', 'danger', 'ok']),
  related: ['tag', 'badge', 'spinner'],
  script: [
    { wait: 1400, set: { tone: 'accent' } },
    { wait: 1400, set: { tone: 'warn' } },
    { wait: 1400, set: { tone: 'danger' } },
    { wait: 1600, set: { tone: 'default' } },
    { wait: 1600, set: { tone: 'ok' } },
    { wait: 1000 },
  ],
  Stage: ({ v }) => (
    <span className="sp-dot-line">
      <Dot tone={v.tone === 'default' ? undefined : (v.tone as DotTone)} />
      {stateName(v.tone)}
    </span>
  ),
  imports: () => `import { Dot } from '@luoli/ui/controls';`,
  usage: dotUsage,
  tables: [
    propsTable<DotProps>(
      [
        {
          name: 'tone',
          type: `'accent' | 'warn' | 'danger' | 'ok'`,
        },
      ],
      'HTMLAttributes<HTMLSpanElement>',
    ),
  ],
});
