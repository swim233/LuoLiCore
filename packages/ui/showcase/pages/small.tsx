import { Badge, Button, Chevron, Tag } from '../../src/controls';
import { IconSearch } from '../../src/icons';
import { definePage } from './types';
import type { Control, ValuesOf } from './types';

/* 小件的页面定义：面板里几样用库里已有的基础控件拼出来的小东西，没有自己的组件，所以没有属性表。
   能调的只有「哪一样」（下拉，也是舞台下沿的预设）；用法代码是这一样用库的控件怎么写。自动演示隔一会儿换下一样 */

/** [值, 名称, 引入的几行] */
const ITEMS = [
  ['pick', '选会话的按钮', [`import { Button, Chevron } from '@luoli/ui/controls';`]],
  ['new', '新对话', [`import { Button } from '@luoli/ui/controls';`]],
  ['summary', '摘要', [`import { Button, Chevron } from '@luoli/ui/controls';`]],
  ['fresh', '新', [`import { Badge } from '@luoli/ui/controls';`]],
  ['queued', '排队中', [`import { Tag } from '@luoli/ui/controls';`]],
  [
    'tray',
    '部件按钮',
    [
      `import { Button } from '@luoli/ui/controls';`,
      `import { IconSearch } from '@luoli/ui/icons';`,
    ],
  ],
] as const;

const controls = [
  {
    key: 'which',
    label: '小件',
    kind: 'select',
    options: ITEMS.map(([id, name]) => [id, name] as const),
    init: 'pick',
  },
] as const satisfies readonly Control[];
export type SmallValues = ValuesOf<typeof controls>;

const USAGE: Readonly<Record<string, string>> = {
  pick: [
    '<Button',
    '  aria-haspopup="true"',
    '  aria-expanded={open}',
    '>',
    '  星空观测站',
    '  <Chevron dir="down" />',
    '</Button>',
  ].join('\n'),
  new: '<Button>＋ 新对话</Button>',
  summary: [
    '<Button',
    '  size="xs"',
    '  aria-expanded={open}',
    '>',
    '  摘要',
    '  <Chevron />',
    '</Button>',
  ].join('\n'),
  fresh: '<Badge tone="accent">新</Badge>',
  queued: '<Tag variant="soft">排队中</Tag>',
  tray: ['<Button size="lg">', '  <IconSearch />', '  会话', '</Button>'].join('\n'),
};

/** 这一样用的引入（按选项里写的，没有的值当第一样） */
export function smallImports(v: SmallValues): string {
  return (ITEMS.find(([id]) => id === v.which) ?? ITEMS[0])[2].join('\n');
}
/** 用法的几行：这一样用库的控件怎么写 */
export function smallUsage(v: SmallValues): string {
  return USAGE[v.which] ?? USAGE.pick!;
}

function SmallStage({ v }: { v: SmallValues }) {
  switch (v.which) {
    case 'new':
      return <Button>＋ 新对话</Button>;
    case 'summary':
      return (
        <div className="sp-small-line">
          <span>新的一段 · 11-12</span>
          <Button size="xs" aria-expanded="false">
            摘要
            <Chevron />
          </Button>
        </div>
      );
    case 'fresh':
      return (
        <div className="sp-small-line">
          <b className="sp-small-title">会话</b>
          <Badge tone="accent">新</Badge>
        </div>
      );
    case 'queued':
      return (
        <div className="sp-small-line">
          <b className="sp-small-title">小明</b>
          <time>11:20</time>
          <Tag variant="soft">排队中</Tag>
        </div>
      );
    case 'tray':
      return (
        <Button size="lg">
          <IconSearch />
          会话
        </Button>
      );
    default:
      return (
        <Button aria-haspopup="true" aria-expanded="false">
          星空观测站
          <Chevron dir="down" />
        </Button>
      );
  }
}

export const smallPage = definePage({
  zoom: 2.4,
  controls,
  preset: 'which',
  blurb: '面板里由基础控件拼成的小元素',
  related: ['button', 'badge', 'tag'],
  script: [
    { wait: 1800, set: { which: 'new' } },
    { wait: 1800, set: { which: 'summary' } },
    { wait: 1800, set: { which: 'fresh' } },
    { wait: 1800, set: { which: 'queued' } },
    { wait: 1800, set: { which: 'tray' } },
    { wait: 1800, set: { which: 'pick' } },
    { wait: 800 },
  ],
  Stage: SmallStage,
  imports: smallImports,
  usage: smallUsage,
});
