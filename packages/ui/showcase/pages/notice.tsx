import { Button, Notice } from '../../src/controls';
import type { NoticeProps } from '../../src/controls';
import { jsxOpen } from './jsx';
import { toneDots, toneSpot } from './tones';
import { definePage, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 提示条的页面定义：只是摆着看的，没有指针；自动演示依次换上按钮、危险色、大尺寸，再换回来。
   里面的按钮尺寸跟着提示条的尺寸（sm 的配 xs，lg 的配 md，照面板的用法） */

const controls = [
  {
    key: 'tone',
    label: '色调',
    kind: 'seg',
    options: [
      ['normal', '默认'],
      ['danger', 'danger'],
    ],
    init: 'normal',
  },
  {
    key: 'size',
    label: '尺寸',
    kind: 'seg',
    options: [
      ['sm', 'sm'],
      ['lg', 'lg'],
    ],
    init: 'sm',
  },
  { key: 'text', label: '文字', kind: 'text', init: '与核心服务的连接中断' },
  { key: 'button', label: '按钮', kind: 'switch', init: false },
] as const satisfies readonly Control[];
export type NoticeValues = ValuesOf<typeof controls>;

/** 用法的几行：和默认值一样的属性不写（色调默认、尺寸 sm）；role="status" 总是写，念出来的提示要有它 */
export function noticeUsage(v: NoticeValues): string {
  const attrs = [
    v.tone === 'danger' ? 'tone="danger"' : null,
    v.size === 'lg' ? 'size="lg"' : null,
    'role="status"',
  ].filter((a) => a !== null);
  return [
    ...jsxOpen('Notice', attrs),
    `  ${v.text || '提示'}`,
    v.button ? `  <Button size="${v.size === 'lg' ? 'md' : 'xs'}">重试</Button>` : null,
    '</Notice>',
  ]
    .filter((line) => line !== null)
    .join('\n');
}

export const noticePage = definePage({
  zoom: 2.6,
  controls,
  preset: 'tone',
  dots: toneDots(['normal', 'danger'], { normal: 'var(--ll-fg-2)' }),
  related: ['button', 'empty', 'dialog'],
  spot: (v) => toneSpot(v.tone === 'danger' ? 'danger' : 'neutral'),
  script: [
    { wait: 1400, set: { button: true } },
    { wait: 1900, set: { tone: 'danger', text: '读取失败' } },
    { wait: 1900, set: { size: 'lg' } },
    { wait: 1900, set: { tone: 'normal', text: '与核心服务的连接中断' } },
    { wait: 1900, set: { size: 'sm', button: false } },
    { wait: 1500 },
  ],
  Stage: ({ v }) => (
    <Notice
      tone={v.tone === 'danger' ? 'danger' : undefined}
      size={v.size === 'lg' ? 'lg' : undefined}
      role="status"
    >
      {v.text || '提示'}
      {v.button && <Button size={v.size === 'lg' ? 'md' : 'xs'}>重试</Button>}
    </Notice>
  ),
  imports: (v) =>
    v.button
      ? `import { Button, Notice } from '@luoli/ui/controls';`
      : `import { Notice } from '@luoli/ui/controls';`,
  usage: noticeUsage,
  tables: [
    propsTable<NoticeProps>(
      [
        { name: 'tone', type: `'danger'` },
        { name: 'size', type: `'sm' | 'lg'`, def: `'sm'` },
        { name: 'ref', type: 'Ref<HTMLSpanElement>' },
      ],
      'HTMLAttributes<HTMLSpanElement>',
    ),
  ],
});
