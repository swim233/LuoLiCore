import { Code, Tag } from '../../src/controls';
import type { CodeProps, TagProps } from '../../src/controls';
import { PART_HUES } from '../data/part-hues';
import { jsx } from './jsx';
import { toneDots, toneGlow } from './tones';
import { definePage, named, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 标签的页面定义（含代码标签）：只是摆着看的，没有指针；自动演示隔一会儿换一个色调、尺寸、字，最后换成代码标签 */

const controls = [
  {
    key: 'kind',
    label: '种类',
    kind: 'seg',
    options: [
      ['tag', '标签'],
      ['code', '代码标签'],
    ],
    init: 'tag',
  },
  {
    key: 'tone',
    label: '色调',
    kind: 'seg',
    options: [
      ['default', '默认'],
      ['accent', 'accent'],
      ['state', 'state'],
      ['star', 'star'],
      ['ok', 'ok'],
      ['danger', 'danger'],
      ['part', '部件色'],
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

/** 部件色演示用的颜色（「数据统计」的部件色） */
export const PART_HUE = PART_HUES.today;

/** 用法的几行：和默认值一样的属性不写（色调默认、尺寸 sm）；部件色写 hue；代码标签只有文字 */
export function tagUsage(v: TagValues): string {
  if (v.kind === 'code') return jsx('Code', [], v.text || 'fetch');
  const attrs = [
    v.tone === 'part' ? `hue="${PART_HUE}"` : v.tone !== 'default' ? `tone="${v.tone}"` : null,
    v.size !== 'sm' ? `size="${v.size}"` : null,
  ].filter((a) => a !== null);
  return jsx('Tag', attrs, v.text || '标签');
}

export const tagPage = definePage({
  zoom: 3.2,
  controls,
  preset: 'tone',
  dots: toneDots(['default', 'accent', 'state', 'star', 'ok', 'danger', 'part'], {
    default: 'var(--ll-fg-2)',
    part: PART_HUE,
  }),
  related: ['badge', 'dot', 'button'],
  glow: (v) => toneGlow(v.kind === 'code' ? 'accent' : v.tone === 'part' ? 'ok' : v.tone),
  script: [
    { wait: 1200, set: { tone: 'accent' } },
    { wait: 1500, set: { tone: 'state', text: '条件成立' } },
    { wait: 1500, set: { tone: 'star', text: '6 条未读' } },
    { wait: 1500, set: { size: 'md' } },
    { wait: 1500, set: { tone: 'ok', text: '成功' } },
    { wait: 1500, set: { tone: 'danger', text: '执行失败' } },
    { wait: 1500, set: { tone: 'part', text: '数据统计' } },
    { wait: 1500, set: { tone: 'default', text: '只读', size: 'sm' } },
    { wait: 1500, set: { kind: 'code', text: 'web_search' } },
    { wait: 1500, set: { kind: 'tag', tone: 'state', text: '未保存' } },
    { wait: 1000, set: { tone: 'default', text: '未设置' } },
  ],
  Stage: ({ v }) =>
    v.kind === 'code' ? (
      <Code>{v.text || 'fetch'}</Code>
    ) : (
      <Tag
        tone={v.tone === 'default' || v.tone === 'part' ? undefined : (v.tone as TagProps['tone'])}
        hue={v.tone === 'part' ? PART_HUE : undefined}
        size={v.size === 'md' ? 'md' : undefined}
      >
        {v.text || '标签'}
      </Tag>
    ),
  imports: (v) => `import { ${v.kind === 'code' ? 'Code' : 'Tag'} } from '@luoli/ui/controls';`,
  usage: tagUsage,
  tables: [
    named(
      'Tag',
      propsTable<TagProps>(
        [
          { name: 'tone', type: `'accent' | 'state' | 'star' | 'ok' | 'danger' | 'part'` },
          { name: 'hue', type: 'string' },
          { name: 'size', type: `'sm' | 'md'`, def: `'sm'` },
        ],
        'HTMLAttributes<HTMLSpanElement>',
      ),
    ),
    named('Code', propsTable<CodeProps>([], 'HTMLAttributes<HTMLSpanElement>')),
  ],
});
