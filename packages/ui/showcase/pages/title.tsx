import { Title } from '../../src/controls';
import type { TitleLevel, TitleProps } from '../../src/controls';
import { PART_HUES } from '../data/part-hues';
import { jsx } from './jsx';
import { definePage, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 标题的页面定义：只是摆着看的，没有指针。五种标题（页面、栏、小节、导航、卡片）一页换着看，
   小节能带计数和折叠，卡片前面有部件色的点；自动演示依次换这五种，小节再加上计数、折叠 */

const KINDS: readonly (readonly [TitleLevel, string, string])[] = [
  ['page', '页面', '设置'],
  ['col', '栏', '全部会话'],
  ['sec', '小节', '定时任务'],
  ['nav', '导航', '核心服务'],
  ['card', '卡片', '数据统计'],
];

const controls = [
  {
    key: 'level',
    label: '种类',
    kind: 'seg',
    options: KINDS.map(([id, label]) => [id, label] as const),
    init: 'page',
  },
  { key: 'text', label: '文字', kind: 'text', init: '设置' },
  { key: 'count', label: '计数（小节）', kind: 'text', init: '' },
  { key: 'fold', label: '可折叠（小节）', kind: 'switch', init: false },
] as const satisfies readonly Control[];
export type TitleValues = ValuesOf<typeof controls>;

/** 卡片的圆点的颜色（演示用：「数据统计」的部件色） */
export const CARD_HUE = PART_HUES.stats;

/** 用法的几行：只有小节有计数、折叠；只有卡片有部件色 */
function titleUsage(v: TitleValues): string {
  const sec = v.level === 'sec';
  const attrs = [
    `level="${v.level}"`,
    sec && v.count ? `count="${v.count}"` : null,
    sec && v.fold ? 'expanded={open}' : null,
    sec && v.fold ? 'onToggle={toggle}' : null,
    v.level === 'card' ? `hue="${CARD_HUE}"` : null,
  ].filter((a) => a !== null);
  return jsx('Title', attrs, v.text || '标题');
}

export const titlePage = definePage({
  zoom: 2.4,
  controls,
  preset: 'level',
  related: ['tag', 'row', 'chevron'],
  glow: () => 'rgba(83, 233, 241, 0.3)',
  script: [
    { wait: 1400, set: { level: 'col', text: '全部会话' } },
    { wait: 1400, set: { level: 'sec', text: '定时任务' } },
    { wait: 1300, set: { count: '14 个' } },
    { wait: 1300, set: { fold: true } },
    { wait: 1300, set: { fold: false, count: '' } },
    { wait: 1300, set: { level: 'nav', text: '核心服务' } },
    { wait: 1400, set: { level: 'card', text: '数据统计' } },
    { wait: 1400, set: { level: 'page', text: '设置' } },
    { wait: 1000 },
  ],
  Stage: ({ v, set }) => {
    const level = v.level as TitleLevel;
    const sec = level === 'sec';
    return (
      <div className="sp-title-stage">
        <Title
          level={level}
          count={sec && v.count ? v.count : undefined}
          expanded={sec && v.fold ? true : undefined}
          onToggle={() => set({ fold: v.fold })}
          hue={level === 'card' ? CARD_HUE : undefined}
        >
          {v.text || '标题'}
        </Title>
      </div>
    );
  },
  imports: () => `import { Title } from '@luoli/ui/controls';`,
  usage: titleUsage,
  tables: [
    propsTable<TitleProps>(
      [
        { name: 'level', type: `'page' | 'col' | 'sec' | 'nav' | 'card'` },
        { name: 'as', type: 'ElementType' },
        { name: 'count', type: 'ReactNode' },
        { name: 'hue', type: 'string' },
        { name: 'expanded', type: 'boolean' },
        { name: 'onToggle', type: '() => void' },
      ],
      `Omit<HTMLAttributes<HTMLElement>, 'title'>`,
    ),
  ],
});
