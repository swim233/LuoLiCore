import { useRef } from 'react';
import {
  Menu,
  MenuButton,
  MenuContent,
  MenuItem,
  Popover,
  PopoverButton,
  PopoverContent,
  PopoverDescription,
} from '../../src/overlay';
import { LitDot, LitWin } from '../components/LitWin';
import { CATEGORY_HUE } from '../lib/stage-lit';
import { jsx, jsxOpen } from './jsx';
import { definePage } from './types';
import type { Control, ValuesOf } from './types';

/* 「在窗口里」的页面定义：没有单个组件，没有属性表。浮层（菜单、弹出框）默认挂在 <body> 上，给 container 一个元素就留在那里面：被窗口裁掉、糊开的是窗口里面的东西、
   窗口被复制或挪动时跟着走。舞台里是一个光面的窗口（overflow: hidden；舞台自己只留暗的底，plain），标题栏里一个下拉钮，浮层的 container 指到这个窗口；窗口矮了，浮层限高、里面滚、不伸出窗口。
   舞台里按原大小摆，窗口的高度能调。「展开」是受控的 open，是演示和舞台之间传的状态（hidden）。
   自动演示：轮着打开菜单、弹出框，再把窗口压矮打开菜单；规矩照下拉选择页（popup、restore）。 */

const controls = [
  {
    key: 'which',
    label: '浮层',
    kind: 'seg',
    options: [
      ['menu', '菜单'],
      ['popover', '弹出框'],
    ],
    init: 'menu',
  },
  {
    key: 'height',
    label: '窗口高度',
    kind: 'slider',
    min: 130,
    max: 300,
    step: 10,
    unit: '像素',
    init: 260,
  },
  { key: 'open', label: '展开', kind: 'switch', init: false, hidden: true },
] as const satisfies readonly Control[];
export type InWindowValues = ValuesOf<typeof controls>;

/** 用法的几行：窗口的元素用 ref 接住，传给浮层的 container；窗口是光面（ll-lit，里面放光和细线） */
export function inWindowUsage(v: InWindowValues): string {
  const menu = v.which === 'menu';
  return [
    'const win =',
    '  useRef<HTMLDivElement>(null);',
    '',
    ...jsxOpen('div', ['className="ll-lit"', 'ref={win}']),
    '  <LitLayers />',
    menu ? '  <Menu>' : '  <Popover>',
    ...jsxOpen(menu ? 'MenuButton' : 'PopoverButton', menu ? ['kind="slot"'] : [], 4),
    menu ? '      星空观测站' : '      3 个任务',
    menu ? '    </MenuButton>' : '    </PopoverButton>',
    ...jsxOpen(menu ? 'MenuContent' : 'PopoverContent', ['container={win}', 'align="end"'], 4),
    ...(menu
      ? [jsx('MenuItem', [], '新建对话', 6), jsx('MenuItem', [], '搜索', 6)]
      : [
          '      <PopoverDescription>',
          '        每天 08:00 说说天气',
          '      </PopoverDescription>',
        ]),
    menu ? '    </MenuContent>' : '    </PopoverContent>',
    menu ? '  </Menu>' : '  </Popover>',
    '  <i className="ll-lit-line" />',
    '</div>',
  ].join('\n');
}

export const inWindowPage = definePage({
  zoom: 1,
  controls,
  plain: true,
  stageHeight: 420,
  blurb: '浮层留在所在的窗口内',
  preset: 'which',
  related: ['menu', 'popover', 'surfaces'],
  script: [
    { wait: 900, to: { sel: '.ll-dd' } },
    { wait: 700, press: true, popup: true, set: { open: true } },
    { wait: 2200 },
    { wait: 800, press: true, set: { open: false }, restore: true },
    { wait: 1000, to: { sel: '.ll-dd' }, set: { which: 'popover' } },
    { wait: 700, press: true, popup: true, set: { open: true } },
    { wait: 2200 },
    { wait: 800, press: true, set: { open: false }, restore: true },
    { wait: 1000, to: { sel: '.ll-dd' }, set: { which: 'menu', height: 150 } },
    { wait: 700, press: true, popup: true, set: { open: true } },
    { wait: 1800 },
    { wait: 800, press: true, set: { open: false }, restore: true },
    { wait: 800, to: 'away', set: { height: 260 } },
  ],
  Stage: ({ v, set }) => {
    /* 浮层画在窗口里面（container）：窗口是光面的窗口，overflow: hidden，浮层被它裁掉 */
    const win = useRef<HTMLDivElement>(null);
    return (
      <div className="sp-ovl-win">
        <LitWin
          ref={win}
          hue={CATEGORY_HUE.overlay}
          y="100%"
          scale={1.1}
          className="sc-ov-win"
          style={{ height: v.height }}
        >
          <div className="sc-ov-win-bar">
            <b>
              <LitDot />
              窗口标题
            </b>
            {v.which === 'menu' ? (
              <Menu open={v.open} onOpenChange={(open) => set({ open })}>
                <MenuButton kind="slot">星空观测站</MenuButton>
                <MenuContent container={win} align="end">
                  <MenuItem>新建对话</MenuItem>
                  <MenuItem>搜索</MenuItem>
                </MenuContent>
              </Menu>
            ) : (
              <Popover open={v.open} onOpenChange={(open) => set({ open })}>
                <PopoverButton>3 个任务</PopoverButton>
                <PopoverContent container={win} align="end">
                  <PopoverDescription>每天 08:00 说说天气</PopoverDescription>
                </PopoverContent>
              </Popover>
            )}
          </div>
          <div className="sc-ov-win-body">
            {Array.from({ length: 12 }, (_, i) => (
              <p key={i}>窗口里的内容：第 {i + 1} 行</p>
            ))}
          </div>
        </LitWin>
      </div>
    );
  },
  imports: (v) =>
    [
      `import { useRef } from 'react';`,
      'import {',
      v.which === 'menu' ? '  Menu,' : '  Popover,',
      v.which === 'menu' ? '  MenuButton,' : '  PopoverButton,',
      v.which === 'menu' ? '  MenuContent,' : '  PopoverContent,',
      v.which === 'menu' ? '  MenuItem,' : '  PopoverDescription,',
      `} from '@luoli/ui/overlay';`,
      `import { LitLayers } from '@luoli/ui/lit';`,
    ].join('\n'),
  usage: inWindowUsage,
});
