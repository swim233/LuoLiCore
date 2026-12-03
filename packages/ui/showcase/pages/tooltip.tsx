import { IconButton } from '../../src/controls';
import { IconMax, IconMin, IconRestore } from '../../src/icons';
import { Tooltip } from '../../src/overlay';
import type { TooltipProps, TooltipProviderProps } from '../../src/overlay';
import { OvlBox } from './overlay-common';
import { jsxOpen, strAttr } from './jsx';
import { definePage, named, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 提示气泡的页面定义：带浮层的组件，舞台里按原大小摆，气泡画在舞台里（container）。
   气泡靠悬停、键盘聚焦出来，库的 Tooltip 没有 open；自动演示的指针不是真的鼠标，所以挪到按钮上时往按钮上派发鼠标移动和鼠标进入（脚本里 to 的 hover），
   挪开时派发鼠标离开：Base UI 听的是按钮上原生的 mouseenter、mouseleave，气泡照常出来、收起，不动键盘焦点；
   派发的事件是不可信的，不当成用户的鼠标，用户的鼠标进舞台照旧让演示停下。连着扫过三个按钮时上一个的离开和下一个的进入同一刻派发，第二个起立即出现。 */

const controls = [
  { key: 'text', label: '文字', kind: 'text', init: '缩小到缩略' },
  {
    key: 'side',
    label: '方向',
    kind: 'select',
    options: [
      ['top', 'top'],
      ['right', 'right'],
      ['bottom', 'bottom'],
      ['left', 'left'],
    ],
    init: 'top',
  },
  {
    key: 'align',
    label: '对齐',
    kind: 'seg',
    options: [
      ['start', 'start'],
      ['center', 'center'],
      ['end', 'end'],
    ],
    init: 'center',
  },
  {
    key: 'delay',
    label: '延迟',
    kind: 'slider',
    min: 0,
    max: 1000,
    step: 50,
    unit: '毫秒',
    init: 500,
  },
  { key: 'disabled', label: '禁用', kind: 'switch', init: false },
] as const satisfies readonly Control[];
export type TooltipValues = ValuesOf<typeof controls>;

/** 用法的几行：触发的元素就是 Tooltip 的子元素；方向 top、对齐 center、延迟 500（Provider 的默认）是默认值，不写 */
export function tooltipUsage(v: TooltipValues): string {
  const attrs = [
    strAttr('content', v.text),
    v.side === 'top' ? null : `side="${v.side}"`,
    v.align === 'center' ? null : `align="${v.align}"`,
    v.delay === 500 ? null : `delay={${v.delay}}`,
    v.disabled ? 'disabled' : null,
  ].filter((a) => a !== null);
  return [
    ...jsxOpen('Tooltip', attrs),
    ...jsxOpen('IconButton', [strAttr('aria-label', v.text)], 2),
    '    <IconMin />',
    '  </IconButton>',
    '</Tooltip>',
  ].join('\n');
}

export const tooltipPage = definePage({
  zoom: 1,
  controls,
  stageHeight: 300,
  preset: 'side',
  related: ['icon-button', 'popover', 'menu'],
  script: [
    { wait: 900, to: { sel: '[data-tip="a"]', hover: true } },
    { wait: 2200, to: { sel: '[data-tip="b"]', hover: true } },
    { wait: 1800, to: { sel: '[data-tip="c"]', hover: true } },
    { wait: 1800, to: 'away' },
    { wait: 900, set: { side: 'bottom' } },
    { wait: 700, to: { sel: '[data-tip="a"]', hover: true } },
    { wait: 2300, to: { sel: '[data-tip="b"]', hover: true } },
    { wait: 1700, to: 'away', set: { side: 'top' } },
  ],
  Stage: ({ v }) => (
    <OvlBox w={460} h={220}>
      {(box) => {
        const common = {
          side: v.side as TooltipProps['side'],
          align: v.align as TooltipProps['align'],
          delay: v.delay,
          disabled: v.disabled,
          container: box,
        };
        return (
          <div className="sp-tip-row">
            <Tooltip content={v.text} {...common}>
              <IconButton aria-label={v.text} data-tip="a">
                <IconMin />
              </IconButton>
            </Tooltip>
            <Tooltip content="放大到全屏" {...common}>
              <IconButton aria-label="放大到全屏" data-tip="b">
                <IconMax />
              </IconButton>
            </Tooltip>
            <Tooltip content="还原" {...common}>
              <IconButton aria-label="还原" data-tip="c">
                <IconRestore />
              </IconButton>
            </Tooltip>
          </div>
        );
      }}
    </OvlBox>
  ),
  imports: () =>
    [
      `import { IconButton } from '@luoli/ui/controls';`,
      `import { IconMin } from '@luoli/ui/icons';`,
      `import { Tooltip } from '@luoli/ui/overlay';`,
    ].join('\n'),
  usage: tooltipUsage,
  tables: [
    named(
      'Tooltip',
      propsTable<TooltipProps>([
        { name: 'content', type: 'ReactNode' },
        { name: 'children', type: 'ReactElement' },
        { name: 'side', type: `'top' | 'right' | 'bottom' | 'left'`, def: `'top'` },
        { name: 'align', type: `'start' | 'center' | 'end'`, def: `'center'` },
        { name: 'sideOffset', type: 'number', def: '6' },
        { name: 'alignOffset', type: 'number' },
        { name: 'collisionPadding', type: 'number | Padding', def: '8' },
        { name: 'collisionAvoidance', type: 'CollisionAvoidance' },
        { name: 'anchor', type: 'Element | VirtualElement | …' },
        {
          name: 'container',
          type: 'HTMLElement | null | RefObject<HTMLElement | null>',
          def: '<body>',
        },
        { name: 'disabled', type: 'boolean', def: 'false' },
        { name: 'delay', type: 'number', def: '<TooltipProvider delay>' },
        { name: 'closeDelay', type: 'number' },
        { name: 'className', type: 'string' },
      ]),
    ),
    named(
      'TooltipProvider',
      propsTable<TooltipProviderProps>([
        { name: 'delay', type: 'number', def: '500' },
        { name: 'closeDelay', type: 'number' },
        { name: 'timeout', type: 'number', def: '400' },
        { name: 'children', type: 'ReactNode' },
      ]),
    ),
  ],
});
