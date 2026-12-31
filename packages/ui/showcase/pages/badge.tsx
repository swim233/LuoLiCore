import { Badge } from '../../src/controls';
import type { BadgeProps } from '../../src/controls';
import { jsx } from './jsx';
import { toneDots, toneGlow } from './tones';
import { definePage, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 数字徽标的页面定义：只是摆着看的，没有指针；自动演示换色调、让数字从一位涨到两位、三位，最后清空（没有内容时留着位置、不显示） */

const controls = [
  {
    key: 'tone',
    label: '色调',
    kind: 'seg',
    options: [
      ['accent', '默认'],
      ['neutral', 'neutral'],
    ],
    init: 'accent',
  },
  { key: 'n', label: '数字', kind: 'slider', min: 0, max: 120, init: 3 },
] as const satisfies readonly Control[];
type BadgeValues = ValuesOf<typeof controls>;

/** 徽标里的字：0 是没有内容，超过 99 写「99+」（上限由用它的地方定，库不管） */
export function badgeText(n: number): string {
  return n <= 0 ? '' : n > 99 ? '99+' : String(n);
}

/** 用法的几行：默认的色调不写；没有数时是一个空的徽标 */
function badgeUsage(v: BadgeValues): string {
  const attrs = v.tone !== 'accent' ? [`tone="${v.tone}"`] : [];
  return jsx('Badge', attrs, badgeText(v.n) || undefined);
}

export const badgePage = definePage({
  zoom: 4.4,
  controls,
  preset: 'tone',
  dots: toneDots(['accent', 'neutral']),
  related: ['tag', 'dot', 'stat'],
  glow: (v) => toneGlow(v.tone),
  script: [
    { wait: 1200, set: { n: 12 } },
    { wait: 1500, set: { n: 99 } },
    { wait: 1500, set: { n: 120 } },
    { wait: 1500, set: { tone: 'neutral', n: 7 } },
    { wait: 1500, set: { n: 0 } },
    { wait: 1500, set: { tone: 'accent', n: 24 } },
    { wait: 1500, set: { n: 3 } },
    { wait: 1200 },
  ],
  Stage: ({ v }) => (
    <Badge tone={v.tone === 'neutral' ? 'neutral' : undefined}>{badgeText(v.n)}</Badge>
  ),
  imports: () => `import { Badge } from '@luoli/ui/controls';`,
  usage: badgeUsage,
  tables: [
    propsTable<BadgeProps>(
      [{ name: 'tone', type: `'neutral'` }],
      'HTMLAttributes<HTMLSpanElement>',
    ),
  ],
});
