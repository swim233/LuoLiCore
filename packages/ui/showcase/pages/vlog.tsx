import { useEffect, useMemo, useRef } from 'react';
import type { ComponentProps } from 'react';
import { Tag } from '../../src/controls';
import { Pane, VirtualLog } from '../../src/scroll';
import type { LogItem, ScrollState } from '../../src/scroll';
import { maxScrollTop, sliderOf } from '../../src/slide';
import { LitWin } from '../components/LitWin';
import { logRow } from '../components/LogRows';
import { CATEGORY_HUE } from '../lib/stage-lit';
import { jsx } from './jsx';
import { definePage, named, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 长列表的页面定义：长列表要放在窗格里、窗口里才成立，所以和窗格一样：舞台里一扇光面的窗口（舞台只留暗底，plain），窗口里是窗格加长列表。
   能调：行数（最少 1 条，调少了才看得出不满一屏）、读屏播报（live，加在滚动区上的 aria-live）、顶部提示（topNotice）、不满一屏时贴底（bottomAlign）。
   演示靠几项不出现在调节格子里的状态（hidden）推着走：added（新来了几条）、up（往上翻了几屏）、jump（jumpKey，回到最新）、conv（会话，换了就是 resetKey 变）。
   一轮：贴底时来新条目（内容平滑上推）、往上翻一屏、翻着时又来新条目（不被拉回）、jumpKey 加一（滑回最新）、
   换到会话 B（resetKey 变，anchorKey 停在第 20 条）、换回会话 A（到底）、开着贴底排只剩 1 行（空在上面，贴着输入框）、来一条（内容往上推）、再来一条（这一条长，排满，和平常一样贴底）、回到 200 行。一轮走完各项回到初始值。
   往上翻是库的平滑滚动（@luoli/ui/slide）；不用真的滚轮、不动焦点。行的内容是「全部状态」里长列表那一块现成的（components/LogRows.tsx）。 */

const controls = [
  { key: 'rows', label: '行数', kind: 'slider', min: 1, max: 1000, step: 1, init: 200 },
  { key: 'live', label: '读屏播报', kind: 'switch', init: false },
  { key: 'notice', label: '顶部提示', kind: 'switch', init: false },
  { key: 'align', label: '不满一屏时贴底', kind: 'switch', init: false },
  {
    key: 'conv',
    label: '会话',
    kind: 'seg',
    options: [
      ['a', 'A'],
      ['b', 'B'],
    ],
    init: 'a',
    hidden: true,
  },
  { key: 'added', label: '新增', kind: 'slider', min: 0, max: 12, init: 0, hidden: true },
  { key: 'up', label: '上翻', kind: 'slider', min: 0, max: 3, init: 0, hidden: true },
  { key: 'jump', label: '回到最新', kind: 'slider', min: 0, max: 1, init: 0, hidden: true },
] as const satisfies readonly Control[];
export type VlogValues = ValuesOf<typeof controls>;

/** 会话 B 切过去时停在这一条（第 20 条） */
const ANCHOR = 'b20';
/** 往上翻一屏占窗口可视高度的几成、滑多久（毫秒） */
const UP_SCREEN = 0.9;
const SLIDE_MS = 1000;

/** 用法的几行：行数写在注释里；读屏播报、顶部提示开了才传 */
export function vlogUsage(v: VlogValues): string {
  return [
    `// items 共 ${v.rows} 条`,
    '<Pane>',
    jsx(
      'VirtualLog',
      [
        'items={items}',
        'resetKey={id}',
        'label="时间线"',
        ...(v.live ? ['live'] : []),
        ...(v.notice ? ['topNotice={<Loading />}'] : []),
        ...(v.align ? ['bottomAlign'] : []),
        'jumpKey={jump}',
      ],
      undefined,
      2,
    ),
    '</Pane>',
  ].join('\n');
}

function VlogStage({ v }: { v: VlogValues }) {
  const win = useRef<HTMLDivElement>(null);
  const conv = v.conv === 'b' ? 'b' : 'a';
  /* 行：这个会话的 rows 条，再加演示新来的 added 条；会话、行数变了整个重排（resetKey 也跟着变） */
  const items = useMemo<LogItem[]>(
    () => [
      ...Array.from({ length: v.rows }, (_, i) => logRow(`${conv}${i + 1}`, i + 1)),
      ...Array.from({ length: v.added }, (_, i) => logRow(`${conv}new${i + 1}`, v.rows + i + 1)),
    ],
    [conv, v.rows, v.added],
  );
  /* 往上翻几屏：库的平滑滚动，滑到「最底下往上 up 屏」的地方；up 回到 0 什么也不做（回到最新是 jumpKey 的事） */
  useEffect(() => {
    const el = win.current?.querySelector<HTMLElement>('.ll-vlog');
    if (!el || v.up === 0) return;
    sliderOf(el).to(() => maxScrollTop(el) - v.up * el.clientHeight * UP_SCREEN, {
      kind: 'ease',
      ms: SLIDE_MS,
    });
  }, [v.up]);
  return (
    <LitWin
      ref={win}
      hue={CATEGORY_HUE.scroll}
      scale={1.1}
      className="sc-scr-win"
      data-demo="vlog-window"
    >
      <div className="sc-scr-title">时间线</div>
      <Pane
        top={<div className="sc-scr-bar">星空观测站</div>}
        bottom={<div className="sc-scr-composer">输入框</div>}
      >
        <VirtualLog
          className="sc-scr-log"
          items={items}
          resetKey={`${conv}:${v.rows}`}
          label="时间线"
          live={v.live}
          bottomAlign={v.align}
          anchorKey={conv === 'b' ? ANCHOR : null}
          jumpKey={v.jump}
          topNotice={v.notice ? <Tag>加载中…</Tag> : undefined}
        />
      </Pane>
    </LitWin>
  );
}

export const vlogPage = definePage({
  zoom: 1.1,
  controls,
  stageHeight: 460,
  plain: true,
  blurb: '虚拟滚动，动态行高，新内容贴底',
  related: ['pane', 'wheel', 'bubble'],
  script: [
    { wait: 1000, set: { added: 1 } },
    { wait: 1200, set: { added: 3 } },
    { wait: 1400, set: { up: 1 } },
    { wait: 1500, set: { added: 6 } },
    { wait: 1500, set: { jump: 1 } },
    { wait: 1700, set: { conv: 'b', added: 0, up: 0 } },
    { wait: 1700, set: { conv: 'a', jump: 0 } },
    { wait: 1200, set: { rows: 1, align: true } },
    { wait: 1100, set: { added: 1 } },
    { wait: 1100, set: { added: 2 } },
    { wait: 1400, set: { rows: 200, added: 0, align: false } },
    { wait: 800 },
  ],
  Stage: VlogStage,
  imports: () => `import { Pane, VirtualLog } from '@luoli/ui/scroll';`,
  usage: vlogUsage,
  tables: [
    named(
      'VirtualLog',
      propsTable<ComponentProps<typeof VirtualLog>>([
        { name: 'items', type: 'LogItem[]' },
        { name: 'resetKey', type: 'string | null' },
        { name: 'label', type: 'string' },
        { name: 'live', type: 'boolean' },
        { name: 'children', type: 'ReactNode' },
        { name: 'anchorKey', type: 'string | null' },
        { name: 'anchorTop', type: 'number' },
        { name: 'topNotice', type: 'ReactNode' },
        { name: 'onScrollState', type: '(state: ScrollState) => void' },
        { name: 'jumpKey', type: 'number' },
        { name: 'className', type: 'string' },
        { name: 'underHead', type: 'boolean' },
        { name: 'gap', type: 'number' },
        { name: 'bottomAlign', type: 'boolean' },
        { name: 'keepPush', type: 'boolean' },
        { name: 'onRowsMoved', type: '() => void' },
        { name: 'onPositioned', type: '() => void' },
      ]),
    ),
    named(
      'LogItem',
      propsTable<LogItem>([
        { name: 'key', type: 'string' },
        { name: 'node', type: 'ReactNode' },
        { name: 'est', type: 'number' },
      ]),
    ),
    named(
      'ScrollState',
      propsTable<ScrollState>([
        { name: 'atBottom', type: 'boolean' },
        { name: 'nearTop', type: 'boolean' },
        { name: 'fromBottom', type: 'number' },
        { name: 'viewH', type: 'number' },
        { name: 'view', type: '{ key: string; top: number }' },
      ]),
    ),
  ],
});
