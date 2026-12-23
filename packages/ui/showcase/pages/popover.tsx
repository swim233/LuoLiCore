import type { ComponentProps } from 'react';
import { Button } from '../../src/controls';
import {
  Popover,
  PopoverButton,
  PopoverClose,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from '../../src/overlay';
import type { PopoverContentProps, PopoverProps } from '../../src/overlay';
import { OvlBox } from './overlay-common';
import { jsx, jsxOpen } from './jsx';
import { popoverButtonTable } from './overlay-tables';
import { definePage, named, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 弹出框的页面定义：带浮层的组件，舞台里按原大小摆，浮层画在舞台里（container），舞台高一点、钮居中，上下左右都放得下。
   「展开」是受控的 open，是演示和舞台之间传的状态（hidden）；开关由脚本换值，不靠真的点外面。
   「悬停打开」：舞台里的弹出框不再受控（换 key 重新挂一次），由 Base UI 自己按悬停开合；演示的指针挪上去时派发鼠标移动和鼠标进入（脚本里 to 的 hover），
   挪开时派发鼠标离开，弹出框照常出来、收起。悬停打开的和往左右开的弹出框不长开。
   打开会把焦点放进弹出框（点开的），收起以后回到钮：演示照下拉选择页的规矩（popup、restore）。 */

const controls = [
  {
    key: 'trigger',
    label: '触发',
    kind: 'seg',
    options: [
      ['button', '下拉钮'],
      ['trigger', '按钮'],
    ],
    init: 'button',
  },
  {
    key: 'side',
    label: '方向',
    kind: 'select',
    options: [
      ['bottom', 'bottom'],
      ['top', 'top'],
      ['right', 'right'],
      ['left', 'left'],
    ],
    init: 'bottom',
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
    init: 'start',
  },
  { key: 'hover', label: '悬停打开', kind: 'switch', init: false },
  { key: 'wide', label: '头随面变宽', kind: 'switch', init: false },
  {
    key: 'content',
    label: '内容',
    kind: 'seg',
    options: [
      ['short', '仅文字'],
      ['full', '标题与按钮'],
    ],
    init: 'short',
  },
  { key: 'open', label: '展开', kind: 'switch', init: false, hidden: true },
] as const satisfies readonly Control[];
type PopoverValues = ValuesOf<typeof controls>;

/** 会长开：用下拉钮点开、不是悬停打开、往上或往下开 */
const grows = (v: PopoverValues): boolean =>
  v.trigger === 'button' && !v.hover && (v.side === 'top' || v.side === 'bottom');

/** 用法的几行：和默认值一样的属性不写（方向 bottom；对齐长开时是 start、不长开时是 center） */
function popoverUsage(v: PopoverValues): string {
  const hover = v.hover ? ['openOnHover'] : [];
  const trigger =
    v.trigger === 'button'
      ? [...jsxOpen('PopoverButton', hover, 2), '    3 个任务', '  </PopoverButton>']
      : [
          ...jsxOpen('PopoverTrigger', [...hover, 'render={<Button />}'], 2),
          '    3 个任务',
          '  </PopoverTrigger>',
        ];
  const content = [
    v.wide && grows(v) ? 'headWide' : null,
    v.side === 'bottom' ? null : `side="${v.side}"`,
    v.align === (grows(v) ? 'start' : 'center') ? null : `align="${v.align}"`,
  ].filter((a) => a !== null);
  return [
    '<Popover>',
    ...trigger,
    ...jsxOpen('PopoverContent', content, 2),
    ...(v.content === 'full' ? [jsx('PopoverTitle', [], '此会话的任务', 4)] : []),
    jsx('PopoverDescription', [], '每天 08:00 说说天气', 4),
    ...(v.content === 'full'
      ? [
          '    <PopoverClose',
          '      render={<Button />}',
          '    >',
          '      关闭',
          '    </PopoverClose>',
        ]
      : []),
    '  </PopoverContent>',
    '</Popover>',
  ].join('\n');
}

export const popoverPage = definePage({
  zoom: 1,
  controls,
  stageHeight: 440,
  preset: 'side',
  related: ['dropdown', 'menu', 'in-window'],
  script: [
    { wait: 900, to: { sel: '[data-pop="trigger"]' } },
    { wait: 700, press: true, popup: true, set: { open: true } },
    { wait: 2200 },
    { wait: 800, press: true, set: { open: false }, restore: true },
    { wait: 900, set: { side: 'top' } },
    { wait: 700, press: true, popup: true, set: { open: true } },
    { wait: 2000 },
    { wait: 800, press: true, set: { open: false }, restore: true },
    { wait: 1000, set: { side: 'bottom', hover: true } },
    { wait: 900, to: { sel: '[data-pop="trigger"]', hover: true } },
    { wait: 2200, to: 'away' },
    { wait: 700, set: { hover: false } },
  ],
  Stage: ({ v, set }) => (
    <OvlBox w={520} h={380}>
      {(box) => {
        const hover = v.hover ? { openOnHover: true } : {};
        const controlled: Partial<ComponentProps<typeof Popover>> = v.hover
          ? {}
          : { open: v.open, onOpenChange: (open) => set({ open }) };
        return (
          <Popover key={v.hover ? 'hover' : 'click'} {...controlled}>
            {v.trigger === 'button' ? (
              <PopoverButton {...hover} data-pop="trigger">
                3 个任务
              </PopoverButton>
            ) : (
              <PopoverTrigger {...hover} render={<Button data-pop="trigger" />}>
                3 个任务
              </PopoverTrigger>
            )}
            <PopoverContent
              side={v.side as PopoverContentProps['side']}
              align={v.align as PopoverContentProps['align']}
              container={box}
              headWide={v.wide}
            >
              {v.content === 'full' && <PopoverTitle>此会话的任务</PopoverTitle>}
              <PopoverDescription>每天 08:00 说说天气</PopoverDescription>
              {v.content === 'full' && (
                <div className="sc-ov-actions">
                  <PopoverClose render={<Button data-pop="close" />}>关闭</PopoverClose>
                </div>
              )}
            </PopoverContent>
          </Popover>
        );
      }}
    </OvlBox>
  ),
  imports: (v) =>
    [
      v.trigger === 'trigger' || v.content === 'full'
        ? `import { Button } from '@luoli/ui/controls';`
        : null,
      'import {',
      '  Popover,',
      v.trigger === 'button' ? '  PopoverButton,' : null,
      v.content === 'full' ? '  PopoverClose,' : null,
      '  PopoverContent,',
      '  PopoverDescription,',
      v.content === 'full' ? '  PopoverTitle,' : null,
      v.trigger === 'trigger' ? '  PopoverTrigger,' : null,
      `} from '@luoli/ui/overlay';`,
    ]
      .filter((line) => line !== null)
      .join('\n'),
  usage: popoverUsage,
  tables: [
    named(
      'Popover',
      propsTable<PopoverProps>(
        [
          { name: 'open', type: 'boolean' },
          { name: 'defaultOpen', type: 'boolean', def: 'false' },
          { name: 'onOpenChange', type: '(open, details) => void' },
          { name: 'hoverOnly', type: 'boolean', def: 'false' },
          { name: 'handle', type: 'PopoverHandle' },
        ],
        'Popover.Root.Props',
      ),
    ),
    named('PopoverButton', popoverButtonTable),
    named(
      'PopoverTrigger',
      propsTable<ComponentProps<typeof PopoverTrigger>>(
        [
          { name: 'openOnHover', type: 'boolean', def: 'false' },
          { name: 'delay', type: 'number', def: '300' },
          { name: 'closeDelay', type: 'number', def: '0' },
          { name: 'render', type: 'ReactElement | (props, state) => ReactElement' },
          { name: 'handle', type: 'PopoverHandle' },
          { name: 'payload', type: 'unknown' },
        ],
        'Popover.Trigger.Props',
      ),
    ),
    named(
      'PopoverContent',
      propsTable<PopoverContentProps>(
        [
          { name: 'side', type: `'top' | 'right' | 'bottom' | 'left'`, def: `'bottom'` },
          { name: 'align', type: `'start' | 'center' | 'end'`, def: `长开 'start'，否则 'center'` },
          { name: 'sideOffset', type: 'number', def: '8' },
          { name: 'alignOffset', type: 'number' },
          { name: 'collisionPadding', type: 'number | Padding', def: '8' },
          { name: 'collisionAvoidance', type: 'CollisionAvoidance' },
          { name: 'collisionBoundary', type: 'Boundary' },
          { name: 'anchor', type: 'Element | VirtualElement | …' },
          { name: 'sticky', type: 'boolean' },
          { name: 'positionMethod', type: `'absolute' | 'fixed'` },
          { name: 'disableAnchorTracking', type: 'boolean' },
          {
            name: 'container',
            type: 'HTMLElement | null | RefObject<HTMLElement | null>',
            def: '<body>',
          },
          { name: 'passive', type: 'boolean', def: 'false' },
          { name: 'glide', type: 'string' },
          { name: 'head', type: 'ReactNode' },
          { name: 'headWide', type: 'boolean' },
          { name: 'initialFocus', type: 'boolean | RefObject | (type) => …' },
          { name: 'finalFocus', type: 'boolean | RefObject | (type) => …' },
          { name: 'className', type: 'string' },
        ],
        `Omit<Popover.Popup.Props, 'className'>`,
      ),
    ),
  ],
});
