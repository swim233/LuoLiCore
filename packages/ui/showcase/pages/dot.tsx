import { Dot } from '../../src/controls';
import type { DotProps, DotTone } from '../../src/controls';
import { jsx } from './jsx';
import { toneDots, toneGlow } from './tones';
import { definePage, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 状态点的页面定义：只是摆着看的，没有指针。库里只认色调；舞台里的状态名是面板里洛璃的八种状态（离线灰点、空闲 ok……），
   意思写在点旁边的字里；强调色的点面板里没有用到，写「强调色」。自动演示照一次回复的顺序一个个换：空闲、等待合并（状态色）、思考中、回复中、调用工具、重试中、出错，最后离线、强调色（有的色调自己会动，库里就是这样） */

/** [色调的选项值, 面板里这个色调对的状态名] */
const STATES = [
  ['default', '离线'],
  ['ok', '空闲'],
  ['state', '等待合并'],
  ['accent', '强调色'],
  ['quote', '思考中'],
  ['star', '回复中'],
  ['tool', '调用工具'],
  ['warning', '重试中'],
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
      ['state', 'state'],
      ['quote', 'quote'],
      ['star', 'star'],
      ['tool', 'tool'],
      ['warning', 'warning'],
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
export function dotUsage(v: DotValues): string {
  const dot = jsx('Dot', v.tone !== 'default' ? [`tone="${v.tone}"`] : []);
  return `${dot} ${stateName(v.tone)}`;
}

export const dotPage = definePage({
  zoom: 3,
  controls,
  preset: 'tone',
  dots: toneDots([
    'default',
    'accent',
    'state',
    'quote',
    'star',
    'tool',
    'warning',
    'danger',
    'ok',
  ]),
  related: ['tag', 'badge', 'spinner'],
  glow: (v) => toneGlow(v.tone),
  script: [
    { wait: 1400, set: { tone: 'state' } },
    { wait: 1400, set: { tone: 'quote' } },
    { wait: 1400, set: { tone: 'star' } },
    { wait: 1400, set: { tone: 'tool' } },
    { wait: 1400, set: { tone: 'warning' } },
    { wait: 1400, set: { tone: 'danger' } },
    { wait: 1600, set: { tone: 'default' } },
    { wait: 1400, set: { tone: 'accent' } },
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
          type: `'accent' | 'state' | 'quote' | 'star' | 'tool' | 'warning' | 'danger' | 'ok'`,
        },
      ],
      'HTMLAttributes<HTMLSpanElement>',
    ),
  ],
});
