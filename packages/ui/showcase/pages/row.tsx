import { Badge, Row, RowButton } from '../../src/controls';
import type { RowButtonProps, RowProps } from '../../src/controls';
import { definePage, named, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 列表行的页面定义：舞台里是会话列表的三行（字取自「全部状态」里会话的行），第三行的标题很长，看截断和折行。
   整行能点的用 RowButton，点了选中（选中的是各项的值，所以用户点、演示点都会让调节的格子跟着变）；行里另有按钮的用 Row，不能点。
   行自己没有悬停的样子（悬停高亮是「滚动」里的 useGlide），所以演示里指针挪到哪一行，哪一行就是目标，点了才有变化 */

/** [行的值, 图标上的字, 标题, 次要文字, 右边的小字, 数字徽标] */
const CONVS = [
  ['a', '群', '星空观测站', '洛璃：周六八点集合', '11:20', '3'],
  ['b', '私', '小明', '周五提醒我交周报', '昨天', ''],
  [
    'c',
    '网',
    '这是一个特别特别特别长的会话标题用来看超出省略',
    '任务触发 · 提醒小明交周报',
    '周一',
    '',
  ],
] as const;

const controls = [
  {
    key: 'root',
    label: '组件',
    kind: 'seg',
    options: [
      ['button', 'RowButton'],
      ['div', 'Row'],
    ],
    init: 'button',
  },
  { key: 'lead', label: '图标', kind: 'switch', init: true },
  { key: 'sub', label: '副标题', kind: 'switch', init: true },
  { key: 'side', label: '右边内容', kind: 'switch', init: true },
  { key: 'wrap', label: '折行', kind: 'switch', init: false },
  {
    key: 'selected',
    label: '选中',
    kind: 'select',
    options: [
      ['a', '星空观测站'],
      ['b', '小明'],
      ['c', '长标题'],
    ],
    init: 'a',
  },
] as const satisfies readonly Control[];
export type RowValues = ValuesOf<typeof controls>;

/** 用法的几行：一行的写法（列表里用 map 逐行写）；lead、side 是外面准备好的节点，没有的不写；RowButton 才有 onClick */
export function rowUsage(v: RowValues): string {
  const name = v.root === 'button' ? 'RowButton' : 'Row';
  return [
    `<${name}`,
    v.lead ? '  lead={icon}' : null,
    '  title="星空观测站"',
    v.sub ? '  sub="洛璃：周六八点集合"' : null,
    v.side ? '  side={meta}' : null,
    v.wrap ? '  wrap' : null,
    '  selected={id === current}',
    v.root === 'button' ? '  onClick={() => setCurrent(id)}' : null,
    '/>',
  ]
    .filter((line) => line !== null)
    .join('\n');
}

export const rowPage = definePage({
  zoom: 1.5,
  blurb: '会话、任务列表中的一行',
  controls,
  stageHeight: 460,
  related: ['badge', 'button', 'glide'],
  spot: () => 'rgba(138, 156, 240, 0.3)',
  script: [
    { wait: 900, to: { sel: '[data-v="b"]' } },
    { wait: 700, click: true, result: { selected: 'b' } },
    { wait: 1300, to: { sel: '[data-v="c"]' } },
    { wait: 700, click: true, result: { selected: 'c' } },
    { wait: 1300, to: { sel: '[data-v="a"]' } },
    { wait: 700, click: true, result: { selected: 'a' } },
    { wait: 1300, to: 'away' },
    { wait: 900, set: { wrap: true } },
    { wait: 2000, set: { wrap: false, lead: false } },
    { wait: 1700, set: { lead: true, sub: false } },
    { wait: 1700, set: { sub: true, side: false } },
    { wait: 1700, set: { side: true } },
    { wait: 700 },
  ],
  Stage: ({ v, set }) => (
    <div className="sp-row-list" role="list">
      {CONVS.map(([id, ico, title, sub, time, count]) => {
        const content = {
          lead: v.lead ? <span className="sp-row-ico">{ico}</span> : undefined,
          title,
          sub: v.sub ? sub : undefined,
          side: v.side ? (
            <>
              <span className="ll-row-meta">{time}</span>
              {count && <Badge>{count}</Badge>}
            </>
          ) : undefined,
          wrap: v.wrap,
          selected: v.selected === id,
          'data-v': id,
        };
        return (
          <div role="listitem" key={id}>
            {v.root === 'button' ? (
              <RowButton {...content} onClick={() => set({ selected: id })} />
            ) : (
              <Row {...content} />
            )}
          </div>
        );
      })}
    </div>
  ),
  imports: (v) =>
    v.root === 'button'
      ? `import { RowButton } from '@luoli/ui/controls';`
      : `import { Row } from '@luoli/ui/controls';`,
  usage: rowUsage,
  tables: [
    named(
      'Row',
      propsTable<RowProps>(
        [
          { name: 'lead', type: 'ReactNode' },
          { name: 'title', type: 'ReactNode' },
          { name: 'sub', type: 'ReactNode' },
          { name: 'side', type: 'ReactNode' },
          { name: 'wrap', type: 'boolean' },
          { name: 'selected', type: 'boolean' },
          { name: 'children', type: 'ReactNode' },
        ],
        `Omit<HTMLAttributes<HTMLDivElement>, 'title' | 'children'>`,
      ),
    ),
    named(
      'RowButton',
      propsTable<RowButtonProps>(
        [
          { name: 'lead', type: 'ReactNode' },
          { name: 'title', type: 'ReactNode' },
          { name: 'sub', type: 'ReactNode' },
          { name: 'side', type: 'ReactNode' },
          { name: 'wrap', type: 'boolean' },
          { name: 'selected', type: 'boolean' },
          { name: 'type', type: `'button' | 'submit' | 'reset'`, def: `'button'` },
          { name: 'children', type: 'ReactNode' },
        ],
        `Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'title' | 'children'>`,
      ),
    ),
  ],
});
