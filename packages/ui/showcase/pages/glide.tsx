import { RowButton } from '../../src/controls';
import { hideGlides, useGlide } from '../../src/scroll';
import { jsxOpen } from './jsx';
import { definePage, named, methodsTable, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 悬停高亮的页面定义：useGlide 不是组件，是一个钩子：一个列表一块高亮，鼠标进到一行时滑过去。
   舞台里一个列表（库的列表行，或者菜单里那种按钮），假的指针在几行之间走（对那一行派发带位移的鼠标移动，库的高亮只认鼠标移动），高亮跟着滑。
   能调：行数、行的样子（列表行、菜单项）。脚本：先在列表行上走一圈，再换成菜单项走一圈，一轮走完回到列表行。
   不放大（zoom 1）：库的高亮用元素的屏幕坐标定位，放在 CSS zoom 里会偏大，所以这一页不用舞台的放大；列表自己宽一些。
   库不认识外壳：窗口开始形变这类「该淡掉了」的时刻由用的地方调 hideGlides()，用法里写了。 */

const controls = [
  { key: 'rows', label: '行数', kind: 'slider', min: 3, max: 5, init: 5 },
  {
    key: 'kind',
    label: '行样式',
    kind: 'seg',
    options: [
      ['row', '列表行'],
      ['menu', '菜单项'],
    ],
    init: 'row',
  },
] as const satisfies readonly Control[];
export type GlideValues = ValuesOf<typeof controls>;

const ROWS: readonly (readonly [string, string])[] = [
  ['星空观测站', '洛璃：好的，周六早上八点北门集合'],
  ['周末打球', '群友：那就先按下午三点来'],
  ['读书会', '有人在吗，这周读到哪一章了'],
  ['CLI 会话', '星星落进口袋里，口袋里装着一整个夏天'],
  ['推荐几部科幻小说', '任务到点 · 提醒我看科幻小说的书评'],
];
const MENU = ['星空观测站', '周末打球', '读书会', '推荐几部科幻小说', '＋ 新对话'];

/** 用法的几行：行是库的列表行时选择器是 .ll-row；菜单里的按钮自己加 ll-glide-item。列表的 ref 写成回调（div 的 ref 收不了 RefObject<HTMLElement>），和面板里一样 */
export function glideUsage(v: GlideValues): string {
  const menu = v.kind === 'menu';
  return [
    ...(menu
      ? ['const g = useGlide(', "  '.ll-glide-item',", ');']
      : ["const g = useGlide('.ll-row');"]),
    '',
    '<div',
    '  ref={(el) => {',
    '    g.list.current = el;',
    '  }}',
    '>',
    '  <i',
    '    className="ll-glide"',
    '    ref={g.glide}',
    '  />',
    ...(menu
      ? [...jsxOpen('button', ['className="ll-glide-item"'], 2), '    …', '  </button>']
      : ['  <RowButton title="…" />']),
    '</div>',
    '',
    '// 窗口形变前',
    'hideGlides();',
  ].join('\n');
}

/** 列表：每一种行各挂一份（行的样子换了，useGlide 的选择器也换，所以按行的样子重新挂） */
function GlideList({ n, menu }: { n: number; menu: boolean }) {
  const g = useGlide(menu ? '.ll-glide-item' : '.ll-row');
  return (
    <div
      className={menu ? 'sc-scr-menu' : 'sc-scr-rows'}
      role={menu ? 'menu' : undefined}
      data-demo="glide-list"
      ref={(el) => {
        g.list.current = el;
      }}
    >
      <i
        className="ll-glide"
        ref={(el) => {
          g.glide.current = el;
        }}
        aria-hidden="true"
      />
      {menu
        ? MENU.slice(0, n).map((t, i) => (
            <button key={t} type="button" role="menuitem" className="ll-glide-item" data-i={i + 1}>
              {t}
            </button>
          ))
        : ROWS.slice(0, n).map(([title, sub], i) => (
            <RowButton key={title} title={title} sub={sub} data-i={i + 1} />
          ))}
    </div>
  );
}

const at = (i: number) => ({ sel: `[data-i="${i}"]`, move: true }) as const;

export const glidePage = definePage({
  zoom: 1,
  controls,
  stageHeight: 400,
  blurb: '高亮随鼠标在行间滑动',
  related: ['row', 'menu', 'bubble'],
  script: [
    { wait: 900, to: at(1) },
    { wait: 1300, to: at(3) },
    { wait: 1300, to: at(2) },
    { wait: 1300, to: at(5) },
    { wait: 1300, to: at(4) },
    { wait: 1200, to: 'away' },
    { wait: 900, set: { kind: 'menu' } },
    { wait: 900, to: at(1) },
    { wait: 1200, to: at(4) },
    { wait: 1200, to: at(2) },
    { wait: 1200, to: at(5) },
    { wait: 1200, to: 'away' },
    { wait: 800, set: { kind: 'row' } },
  ],
  Stage: ({ v }) => <GlideList key={v.kind} n={v.rows} menu={v.kind === 'menu'} />,
  imports: (v) =>
    [
      "import { hideGlides, useGlide } from '@luoli/ui/scroll';",
      ...(v.kind === 'menu' ? [] : ["import { RowButton } from '@luoli/ui/controls';"]),
    ].join('\n'),
  usage: glideUsage,
  tables: [
    named(
      'useGlide',
      methodsTable<typeof useGlide, 'useGlide'>([
        { name: 'useGlide', sig: 'useGlide(itemSel)', type: 'string' },
      ]),
    ),
    named(
      'useGlide()',
      propsTable<ReturnType<typeof useGlide>>([
        { name: 'list', type: 'RefObject<HTMLElement | null>' },
        { name: 'glide', type: 'RefObject<HTMLElement | null>' },
      ]),
    ),
    named(
      'hideGlides',
      methodsTable<typeof hideGlides, 'hideGlides'>([
        { name: 'hideGlides', sig: 'hideGlides()', type: '' },
      ]),
    ),
  ],
});
