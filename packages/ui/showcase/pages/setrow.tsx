import { Switch, Tag } from '../../src/controls';
import { Input, NumberInput } from '../../src/forms';
import { SetRow } from '../../src/layout';
import type { SetRowProps } from '../../src/layout';
import { jsxOpen } from './jsx';
import { definePage, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 设置行的页面定义：只是摆着看的，没有指针。左边名称和说明，右边控件；行与行之间一道细线，选中的行是强调色 15% 的实底、上下的线不出；
   名称能点时后面一个最淡的箭头（悬停名称下面出一道线、箭头变亮）；改过的名称后面一个 6 像素的强调色点。
   舞台里是三行，第二行是调节的那一行（前后两行是邻居，看分隔线）。自动演示：改过的点、能点的名称、选中、说明依次出现 */

const controls = [
  { key: 'desc', label: '说明', kind: 'switch', init: true },
  { key: 'clickable', label: '名称能点', kind: 'switch', init: false },
  { key: 'changed', label: '改过的点', kind: 'switch', init: false },
  { key: 'selected', label: '选中', kind: 'switch', init: false },
  {
    key: 'control',
    label: '控件',
    kind: 'seg',
    options: [
      ['number', '数字框'],
      ['switch', '开关'],
      ['input', '输入框'],
    ],
    init: 'number',
  },
] as const satisfies readonly Control[];
export type SetRowValues = ValuesOf<typeof controls>;

/** 用法的几行：说明、能点、改过、选中都是有才写；控件放在里面（用 … 代替） */
export function setRowUsage(v: SetRowValues): string {
  const attrs = [
    'name="重试次数"',
    v.desc ? 'desc="失败后再试几次"' : null,
    v.clickable ? 'onName={openAbout}' : null,
    v.changed ? 'changed' : null,
    v.selected ? 'selected' : null,
  ].filter((a) => a !== null);
  const control = { number: '<NumberInput … />', switch: '<Switch … />', input: '<Input … />' }[
    v.control as 'number' | 'switch' | 'input'
  ];
  return [...jsxOpen('SetRow', attrs), `  ${control}`, '</SetRow>'].join('\n');
}

export const setRowPage = definePage({
  zoom: 1.5,
  blurb: '设置里的一行',
  controls,
  stageHeight: 460,
  related: ['kv', 'window', 'number'],
  glow: () => 'rgba(83, 233, 241, 0.3)',
  script: [
    { wait: 1500, set: { changed: true } },
    { wait: 2000, set: { clickable: true } },
    { wait: 2000, set: { selected: true } },
    { wait: 2000, set: { control: 'input' } },
    { wait: 2000, set: { control: 'number', desc: false } },
    { wait: 1800, set: { desc: true, selected: false, clickable: false, changed: false } },
    { wait: 800 },
  ],
  Stage: ({ v }) => {
    const control =
      v.control === 'switch' ? (
        <Switch checked aria-label="重试次数" onChange={() => {}} />
      ) : v.control === 'input' ? (
        <>
          <Tag tone="accent">未保存</Tag>
          <Input aria-label="重试次数" defaultValue="https://llm.example.invalid/v1" />
        </>
      ) : (
        <NumberInput aria-label="重试次数" defaultValue={2} unit="次" size="lg" />
      );
    return (
      <div className="sp-setrow-box">
        <SetRow name="首段输出超时" desc="等待第一段输出超过此时长，按失败处理。">
          <NumberInput aria-label="首段输出超时" defaultValue={60} unit="秒" size="lg" />
        </SetRow>
        <SetRow
          name="重试次数"
          desc={v.desc ? '失败后再试几次。' : undefined}
          changed={v.changed}
          selected={v.selected}
          onName={v.clickable ? () => {} : undefined}
        >
          {control}
        </SetRow>
        <SetRow name="输出间隔超时" desc="两段输出之间等待的最长时间。">
          <NumberInput aria-label="输出间隔超时" defaultValue={30} unit="秒" size="lg" />
        </SetRow>
      </div>
    );
  },
  imports: () => `import { SetRow } from '@luoli/ui/layout';`,
  usage: setRowUsage,
  tables: [
    propsTable<SetRowProps>(
      [
        { name: 'name', type: 'ReactNode' },
        { name: 'desc', type: 'ReactNode' },
        { name: 'changed', type: 'boolean' },
        { name: 'selected', type: 'boolean' },
        { name: 'onName', type: '() => void' },
        { name: 'wide', type: 'boolean' },
        { name: 'state', type: 'ReactNode' },
        { name: 'foot', type: 'ReactNode' },
        { name: 'children', type: 'ReactNode' },
      ],
      `Omit<HTMLAttributes<HTMLDivElement>, 'title' | 'children'>`,
    ),
  ],
});
