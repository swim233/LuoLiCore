import { Count, Tab, TabList, TabPanel, Tabs } from '../../src/controls';
import type { TabListProps, TabPanelProps, TabProps, TabsProps } from '../../src/controls';
import { jsx, jsxOpen } from './jsx';
import { definePage, named, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 标签页的页面定义：四个组件一页，所以属性表有四张。舞台里是设置那样的三个标签加各自的面板，用户自己点、用方向键走都行
   （方向键在标签之间走，Home、End 到两头，回车或空格选中；演示停下以后同样可以）。
   三种样子：药丸（顶栏中间的标签条，默认）、row（右栏里的标签页，一行 56 高、带计数）、side（侧栏）。
   面板（TabPanel）：里面有按钮、输入框这样能用 Tab 键走到的东西时，面板自己不进 Tab 的顺序；里面没有（空的状态、只有文字，舞台里的面板就是）时面板自己能聚焦，走到它时画库统一的焦点框（在面板里面）。
   自动演示：指针依次挪到各个标签上、真的点一下（点的是标签自己的按钮，不移键盘焦点），再换成 row、side、紧凑的药丸 */

/** [标签的值, 标签上的字, 面板里的字] */
const TABS = [
  ['base', '通用', '助手名称 · 记录请求'],
  ['model', '模型', '接口地址 · API key · 模型'],
  ['reply', '回复', '最多步数 · 回复时间限制'],
] as const;

const controls = [
  {
    key: 'tab',
    label: '当前标签',
    kind: 'seg',
    options: [
      ['base', '通用'],
      ['model', '模型'],
      ['reply', '回复'],
    ],
    init: 'base',
  },
  {
    key: 'variant',
    label: '样式',
    kind: 'seg',
    options: [
      ['pill', '药丸'],
      ['row', 'row'],
      ['side', 'side'],
    ],
    init: 'pill',
  },
  {
    key: 'size',
    label: '尺寸',
    kind: 'seg',
    options: [
      ['md', '默认 · 32'],
      ['sm', 'sm · 26'],
    ],
    init: 'md',
  },
] as const satisfies readonly Control[];
export type TabsValues = ValuesOf<typeof controls>;

/** 引入的几行：用法里有 useState，要引 */
export function tabsImports(): string {
  return [
    `import { useState } from 'react';`,
    `import { Tab, TabList, TabPanel, Tabs } from '@luoli/ui/controls';`,
  ].join('\n');
}

/** 用法的几行：样式是药丸、尺寸是默认的不写；row 给 TabList 写 variant；side 还要给 Tabs 写 orientation（方向键改成上下走）；当前标签是状态里的值。
    面板里的内容用 … 代替，一个面板三行 */
export function tabsUsage(v: TabsValues): string {
  const side = v.variant === 'side';
  const attrs = ['value={tab}', 'onValueChange={setTab}', side ? 'orientation="vertical"' : null];
  return [
    'const [tab, setTab] =',
    `  useState('${v.tab}');`,
    '',
    ...jsxOpen(
      'Tabs',
      attrs.filter((a) => a !== null),
    ),
    ...jsxOpen('TabList', v.variant !== 'pill' ? [`variant="${v.variant}"`] : [], 2),
    ...TABS.flatMap(([id, text]) =>
      jsx(
        'Tab',
        [`value="${id}"`, v.size === 'sm' ? 'size="sm"' : null].filter((a) => a !== null),
        text,
        4,
      ).split('\n'),
    ),
    '  </TabList>',
    ...TABS.flatMap(([id]) => [`  <TabPanel value="${id}">`, '    …', '  </TabPanel>']),
    '</Tabs>',
  ].join('\n');
}

export const tabsPage = definePage({
  zoom: 2,
  controls,
  stageHeight: 420,
  preset: 'variant',
  related: ['seg', 'fold', 'row'],
  glow: () => 'rgba(83, 233, 241, 0.34)',
  script: [
    { wait: 900, to: { sel: '[data-v="model"]' } },
    { wait: 800, click: true, result: { tab: 'model' } },
    { wait: 1300, to: { sel: '[data-v="reply"]' } },
    { wait: 800, click: true, result: { tab: 'reply' } },
    { wait: 1300, to: { sel: '[data-v="base"]' } },
    { wait: 800, click: true, result: { tab: 'base' } },
    { wait: 1000, to: 'away' },
    { wait: 800, set: { variant: 'side' } },
    { wait: 1000, to: { sel: '[data-v="model"]' } },
    { wait: 800, click: true, result: { tab: 'model' } },
    { wait: 1300, to: { sel: '[data-v="base"]' } },
    { wait: 800, click: true, result: { tab: 'base' } },
    { wait: 1000, to: 'away' },
    { wait: 600, set: { variant: 'row' } },
    { wait: 1300, set: { variant: 'pill', size: 'sm' } },
    { wait: 900, set: { size: 'md' } },
    { wait: 500 },
  ],
  Stage: ({ v, set }) => {
    const side = v.variant === 'side';
    return (
      <div className="sp-tabs-box" data-side={side ? '' : undefined}>
        <Tabs
          value={v.tab}
          onValueChange={(tab) => set({ tab: String(tab) })}
          orientation={side ? 'vertical' : 'horizontal'}
        >
          <TabList variant={v.variant === 'pill' ? undefined : (v.variant as 'row' | 'side')}>
            {TABS.map(([id, text]) => (
              <Tab key={id} value={id} size={v.size === 'sm' ? 'sm' : undefined} data-v={id}>
                {text}
                {v.variant === 'row' && <Count>{TABS.findIndex(([k]) => k === id) + 1}</Count>}
              </Tab>
            ))}
          </TabList>
          {TABS.map(([id, , body]) => (
            <TabPanel key={id} value={id} className="ll-inset sp-tabs-panel" data-size="sm">
              {body}
            </TabPanel>
          ))}
        </Tabs>
      </div>
    );
  },
  imports: tabsImports,
  usage: tabsUsage,
  tables: [
    named(
      'Tabs',
      propsTable<TabsProps>(
        [
          { name: 'value', type: 'any | null' },
          { name: 'defaultValue', type: 'any | null', def: '0' },
          { name: 'onValueChange', type: '(value, eventDetails) => void' },
          { name: 'orientation', type: `'horizontal' | 'vertical'`, def: `'horizontal'` },
        ],
        `Omit<Tabs.Root.Props, 'className'>`,
      ),
    ),
    named(
      'TabList',
      propsTable<TabListProps>(
        [
          { name: 'variant', type: `'row' | 'side'` },
          { name: 'activateOnFocus', type: 'boolean', def: 'false' },
          { name: 'loopFocus', type: 'boolean', def: 'true' },
        ],
        `Omit<Tabs.List.Props, 'className'>`,
      ),
    ),
    named(
      'Tab',
      propsTable<TabProps>(
        [
          { name: 'value', type: 'any | null' },
          { name: 'size', type: `'sm'` },
          { name: 'disabled', type: 'boolean', def: 'false' },
        ],
        `Omit<Tabs.Tab.Props, 'className'>`,
      ),
    ),
    named(
      'TabPanel',
      propsTable<TabPanelProps>(
        [
          { name: 'value', type: 'any | null' },
          { name: 'keepMounted', type: 'boolean', def: 'false' },
        ],
        `Omit<Tabs.Panel.Props, 'className'>`,
      ),
    ),
  ],
});
