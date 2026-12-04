import { Tag } from '../../src/controls';
import type { TagProps } from '../../src/controls';
import { jsx } from './jsx';
import { toneDots, toneGlow } from './tones';
import { definePage, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 标签的页面定义：只是摆着看的，没有指针；自动演示隔一会儿换一个色调、样式、尺寸、字 */

const controls = [
  {
    key: 'variant',
    label: '样式',
    kind: 'seg',
    options: [
      ['outline', 'outline'],
      ['soft', 'soft'],
    ],
    init: 'outline',
  },
  {
    key: 'tone',
    label: '色调',
    kind: 'seg',
    options: [
      ['default', '默认'],
      ['accent', 'accent'],
      ['star', 'star'],
    ],
    init: 'default',
  },
  {
    key: 'size',
    label: '尺寸',
    kind: 'seg',
    options: [
      ['sm', 'sm'],
      ['md', 'md'],
    ],
    init: 'sm',
  },
  { key: 'text', label: '文字', kind: 'text', init: '未设置' },
] as const satisfies readonly Control[];
export type TagValues = ValuesOf<typeof controls>;

/** 用法的几行：和默认值一样的属性不写（样式 outline、色调默认、尺寸 sm） */
export function tagUsage(v: TagValues): string {
  const attrs = [
    v.variant !== 'outline' ? `variant="${v.variant}"` : null,
    v.tone !== 'default' ? `tone="${v.tone}"` : null,
    v.size !== 'sm' ? `size="${v.size}"` : null,
  ].filter((a) => a !== null);
  return jsx('Tag', attrs, v.text || '标签');
}

export const tagPage = definePage({
  zoom: 3.2,
  controls,
  preset: 'tone',
  dots: toneDots(['default', 'accent', 'star'], { default: 'var(--ll-fg-2)' }),
  related: ['badge', 'dot', 'button'],
  glow: (v) => toneGlow(v.tone),
  script: [
    { wait: 1200, set: { tone: 'accent' } },
    { wait: 1500, set: { variant: 'soft', text: '已设置' } },
    { wait: 1500, set: { tone: 'star' } },
    { wait: 1500, set: { size: 'md' } },
    { wait: 1500, set: { tone: 'default', text: '只读' } },
    { wait: 1500, set: { variant: 'outline' } },
    { wait: 1500, set: { tone: 'accent', text: '未保存', size: 'sm' } },
    { wait: 1500, set: { variant: 'soft' } },
    { wait: 1500, set: { variant: 'outline', tone: 'default', text: '未设置' } },
    { wait: 1000 },
  ],
  Stage: ({ v }) => (
    <Tag
      variant={v.variant === 'soft' ? 'soft' : undefined}
      tone={v.tone === 'default' ? undefined : (v.tone as 'accent' | 'star')}
      size={v.size === 'md' ? 'md' : undefined}
    >
      {v.text || '标签'}
    </Tag>
  ),
  imports: () => `import { Tag } from '@luoli/ui/controls';`,
  usage: tagUsage,
  tables: [
    propsTable<TagProps>(
      [
        { name: 'variant', type: `'outline' | 'soft'`, def: `'outline'` },
        { name: 'tone', type: `'accent' | 'star'` },
        { name: 'size', type: `'sm' | 'md'`, def: `'sm'` },
      ],
      'HTMLAttributes<HTMLSpanElement>',
    ),
  ],
});
