import { useEffect, useRef } from 'react';
import type { ComponentProps } from 'react';
import { Pane } from '../../src/scroll';
import { maxScrollTop, sliderOf } from '../../src/slide';
import { LitWin } from '../components/LitWin';
import { CATEGORY_HUE } from '../lib/stage-lit';
import { jsxOpen } from './jsx';
import { definePage, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 窗格的页面定义：窗格要放在窗口里才看得出来，所以舞台里是一扇光面的窗口（舞台只留暗底，plain），窗口里是窗格：
   窗口标题、选会话的那一行、输入框浮在内容上面，内容滚进它们下面由浅到深地糊；只在那一边还有内容时才有（内容不够一屏时两边都没有）。
   能调：顶部放什么、有没有输入框、内容的多少。
   演示要让内容滚：不用真的滚轮、不动焦点。滚到哪里放在一个不出现在调节格子里的项上（scroll，0 到 100，是占可滚范围的百分之几），
   舞台里的窗格看到它变了就用库的平滑滚动（@luoli/ui/slide）滚过去；用户自己动手（滚轮、按下、按键）时库的滑动自己放手。
   窗口的大小、标题、浮着的行的样式取自「全部状态」里窗格那一块（showcase.css 的 .sc-scr-*）。 */

const controls = [
  {
    key: 'top',
    label: '顶部',
    kind: 'seg',
    options: [
      ['none', '无'],
      ['title', '标题'],
      ['bar', '标题与浮动栏'],
    ],
    init: 'bar',
  },
  { key: 'bottom', label: '输入框', kind: 'switch', init: true },
  {
    key: 'amount',
    label: '内容',
    kind: 'seg',
    options: [
      ['few', '少'],
      ['many', '多'],
    ],
    init: 'many',
  },
  { key: 'scroll', label: '滚动位置', kind: 'slider', min: 0, max: 100, init: 0, hidden: true },
] as const satisfies readonly Control[];
export type PaneValues = ValuesOf<typeof controls>;

/** 内容的行数：多的要滚好几屏，少的一屏之内放得下（没有滚动范围，两边的渐变都没有） */
const LINES = { many: 28, few: 3 } as const;
/** 标题栏的高度（窗格上面空出这么多，窗口标题画在那里） */
const HEAD = 44;
/** 演示滑一段要多久（毫秒） */
const SLIDE_MS = 1200;

/** 用法的几行：顶部有标题时外层须设置标题栏的高度；有浮动栏时传 top；有输入框时传 bottom */
export function paneUsage(v: PaneValues): string {
  const attrs = [
    ...(v.top === 'bar' ? ['top={<SessionBar />}'] : []),
    ...(v.bottom ? ['bottom={<Composer />}'] : []),
  ];
  return [
    ...(v.top === 'none' ? [] : ['// 外层须设置 --ll-pane-head', '// （标题栏高度）', '']),
    ...(attrs.length > 0 ? jsxOpen('Pane', attrs) : ['<Pane>']),
    '  <div className="ll-pane-sc">',
    '    {rows}',
    '  </div>',
    '</Pane>',
  ].join('\n');
}

function PaneStage({ v }: { v: PaneValues }) {
  const sc = useRef<HTMLDivElement>(null);
  /* 滚动位置变了（脚本改的）：平滑滚过去。目标每帧重新取：内容变多变少以后可滚的范围跟着变 */
  useEffect(() => {
    const el = sc.current;
    if (!el) return;
    const slider = sliderOf(el);
    slider.to(() => (v.scroll / 100) * maxScrollTop(el), { kind: 'ease', ms: SLIDE_MS });
    return () => slider.cancel();
  }, [v.scroll, v.amount]);
  return (
    <LitWin
      hue={CATEGORY_HUE.scroll}
      scale={1.1}
      className="sc-scr-win"
      style={{ '--ll-pane-head': `${v.top === 'none' ? 0 : HEAD}px` }}
      data-demo="pane-window"
    >
      {v.top !== 'none' && <div className="sc-scr-title">窗口标题</div>}
      <Pane
        top={v.top === 'bar' ? <div className="sc-scr-bar">星空观测站</div> : undefined}
        bottom={v.bottom ? <div className="sc-scr-composer">输入框</div> : undefined}
      >
        <div ref={sc} className="ll-pane-sc sc-scr-body">
          {Array.from({ length: LINES[v.amount === 'few' ? 'few' : 'many'] }, (_, i) => (
            <p key={i}>窗口里的内容：第 {i + 1} 行</p>
          ))}
        </div>
      </Pane>
    </LitWin>
  );
}

export const panePage = definePage({
  zoom: 1.1,
  controls,
  stageHeight: 460,
  plain: true,
  blurb: '标题与输入框浮于内容之上',
  related: ['vlog', 'glide', 'wheel'],
  script: [
    { wait: 1100, set: { scroll: 45 } },
    { wait: 2500, set: { scroll: 100 } },
    { wait: 2500, set: { scroll: 0 } },
    { wait: 2300, set: { amount: 'few' } },
    { wait: 1700, set: { amount: 'many' } },
    { wait: 1700, set: { bottom: false } },
    { wait: 1500, set: { bottom: true, top: 'title' } },
    { wait: 1500, set: { top: 'bar' } },
    { wait: 800 },
  ],
  Stage: PaneStage,
  imports: () => `import { Pane } from '@luoli/ui/scroll';`,
  usage: paneUsage,
  tables: [
    propsTable<ComponentProps<typeof Pane>>([
      { name: 'top', type: 'ReactNode' },
      { name: 'bottom', type: 'ReactNode' },
      { name: 'children', type: 'ReactNode' },
      { name: 'className', type: 'string' },
    ]),
  ],
});
