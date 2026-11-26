import { Switch } from '../../src/controls';
import type { SwitchProps } from '../../src/controls';
import { definePage, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 开关的页面定义：舞台里的开关用户自己也能拨（拨了以后调节的格子、用法代码跟着变）。
   自动演示：指针挪到开关上、真的点一下拨开、再点一下拨回，中间换成带底的样子、只有轨道的样子，最后试禁用 */

const controls = [
  { key: 'checked', label: '开启', kind: 'switch', init: false },
  { key: 'text', label: '文字', kind: 'text', init: '动画' },
  {
    key: 'boxed',
    label: '带底',
    kind: 'seg',
    options: [
      ['none', '无'],
      ['md', 'md'],
      ['lg', 'lg'],
    ],
    init: 'none',
  },
  { key: 'disabled', label: '禁用', kind: 'switch', init: false },
] as const satisfies readonly Control[];
export type SwitchValues = ValuesOf<typeof controls>;

/** 用法的几行：开关自己不存状态，开着没有由外面的 motion 管，拨动时调 setMotion；没有文字时要自己给 aria-label */
export function switchUsage(v: SwitchValues): string {
  return [
    '<Switch',
    '  checked={motion}',
    '  onChange={setMotion}',
    v.text ? `  label="${v.text}"` : '  aria-label="动画"',
    v.boxed !== 'none' ? '  boxed' : null,
    v.boxed === 'lg' ? '  size="lg"' : null,
    v.disabled ? '  disabled' : null,
    '/>',
  ]
    .filter((line) => line !== null)
    .join('\n');
}

export const switchPage = definePage({
  zoom: 3,
  controls,
  related: ['seg', 'confirm', 'checkbox'],
  spot: (v) => (v.checked ? 'rgba(138, 156, 240, 0.42)' : 'rgba(200, 210, 255, 0.12)'),
  script: [
    { wait: 900, to: { at: [0.2, 0.5] } },
    { wait: 1000, click: true, result: { checked: true } },
    { wait: 1300, click: true, result: { checked: false } },
    { wait: 1100, set: { boxed: 'md' } },
    { wait: 1200, click: true, result: { checked: true } },
    { wait: 1100, set: { boxed: 'lg' } },
    { wait: 1200, click: true, result: { checked: false } },
    { wait: 1000, set: { boxed: 'none', text: '' } },
    { wait: 1200, click: true, result: { checked: true } },
    { wait: 1100, set: { text: '动画' } },
    { wait: 1100, set: { disabled: true } },
    { wait: 1200, set: { disabled: false } },
    { wait: 900, click: true, result: { checked: false } },
    { wait: 800, to: 'away' },
    { wait: 700 },
  ],
  Stage: ({ v, set }) => (
    <Switch
      checked={v.checked}
      onChange={(checked) => set({ checked })}
      label={v.text || undefined}
      aria-label={v.text ? undefined : '动画'}
      boxed={v.boxed !== 'none'}
      size={v.boxed === 'lg' ? 'lg' : undefined}
      disabled={v.disabled}
    />
  ),
  imports: () => `import { Switch } from '@luoli/ui/controls';`,
  usage: switchUsage,
  tables: [
    propsTable<SwitchProps>(
      [
        { name: 'checked', type: 'boolean' },
        { name: 'onChange', type: '(checked: boolean) => void' },
        { name: 'label', type: 'ReactNode' },
        { name: 'boxed', type: 'boolean' },
        { name: 'size', type: `'md' | 'lg'`, def: `'md'` },
        { name: 'type', type: `'button' | 'submit' | 'reset'`, def: `'button'` },
        { name: 'ref', type: 'Ref<HTMLButtonElement>' },
      ],
      `Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onChange' | 'role' | 'children'>`,
    ),
  ],
});
