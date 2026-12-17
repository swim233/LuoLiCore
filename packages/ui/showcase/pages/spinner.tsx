import { Spinner } from '../../src/controls';
import type { SpinnerProps } from '../../src/controls';
import { jsx } from './jsx';
import { toneDots, toneGlow } from './tones';
import { definePage, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 转圈的页面定义：自己一直在转，没有脚本、没有「演示中」的标记，交给用户调。
   转圈的大小跟着字号走：舞台里套一层写了 font-size 的元素，用法里写在 style 上 */

const controls = [
  {
    key: 'tone',
    label: '色调',
    kind: 'seg',
    options: [
      ['default', '默认'],
      ['accent', 'accent'],
      ['state', 'state'],
      ['tool', 'tool'],
      ['dim', 'dim'],
    ],
    init: 'default',
  },
  { key: 'size', label: '字号', kind: 'slider', min: 12, max: 32, unit: ' px', init: 14 },
] as const satisfies readonly Control[];
export type SpinnerValues = ValuesOf<typeof controls>;

/** 用法的几行：色调默认的不写；字号和外面的字一样大，要换就写在 style 上（默认 14 是舞台里的起点） */
export function spinnerUsage(v: SpinnerValues): string {
  const attrs = [
    v.tone !== 'default' ? `tone="${v.tone}"` : null,
    v.size !== 14 ? `style={{ fontSize: ${v.size} }}` : null,
  ].filter((a) => a !== null);
  return `${jsx('Spinner', attrs)} 正在请求…`;
}

export const spinnerPage = definePage({
  zoom: 3,
  controls,
  preset: 'tone',
  dots: toneDots(['default', 'accent', 'state', 'tool', 'dim'], { default: 'var(--ll-star)' }),
  related: ['dot', 'skeleton', 'button'],
  glow: (v) => (v.tone === 'default' ? toneGlow('star') : toneGlow(v.tone)),
  Stage: ({ v }) => (
    <span className="sp-spin-line" style={{ fontSize: v.size }}>
      <Spinner
        tone={v.tone === 'default' ? undefined : (v.tone as 'accent' | 'state' | 'tool' | 'dim')}
      />
      正在请求…
    </span>
  ),
  imports: () => `import { Spinner } from '@luoli/ui/controls';`,
  usage: spinnerUsage,
  tables: [
    propsTable<SpinnerProps>(
      [{ name: 'tone', type: `'accent' | 'state' | 'tool' | 'dim'` }],
      'HTMLAttributes<HTMLSpanElement>',
    ),
  ],
});
