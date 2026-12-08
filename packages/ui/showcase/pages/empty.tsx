import { Button, Empty } from '../../src/controls';
import type { EmptyProps } from '../../src/controls';
import { jsx, jsxOpen } from './jsx';
import { definePage, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 空状态和读取失败的页面定义：只是摆着看的，没有指针；舞台里是一个有虚线框的小窗，里面居中（flat 时没有外边距，贴到框的左上）。
   两种用法，库里和面板里各只有这一种样子：读取失败是一句话加 22 高的「重试」；空的是现状一句（13 第二档）加下一步一句（12 第三档）。
   自动演示依次换成读取失败、只有一句话、没有标题、flat 的样子 */

const controls = [
  { key: 'title', label: '一句话', kind: 'text', init: '这个会话还没有任务。' },
  { key: 'text', label: '下一步', kind: 'text', init: '对洛璃说「提醒我……」即可创建。' },
  { key: 'flat', label: 'flat', kind: 'switch', init: false },
  { key: 'action', label: '按钮', kind: 'switch', init: false },
] as const satisfies readonly Control[];
export type EmptyValues = ValuesOf<typeof controls>;

/** 用法里的 action：按钮（sm）写在一行放不进右边那一栏，拆成几行（第一行的缩进由 jsx 帮手加，后面几行自己带） */
const ACTION = ['action={', '    <Button size="sm">', '      重试', '    </Button>', '  }'].join(
  '\n',
);

/** 用法的几行：一句话、按钮没有时不写；下一步是里面的文字，没有时写成自闭合（两样都空时写「暂无内容」） */
export function emptyUsage(v: EmptyValues): string {
  const attrs = [
    v.title ? `title="${v.title}"` : null,
    v.flat ? 'flat' : null,
    v.action ? ACTION : null,
  ].filter((a) => a !== null);
  const text = v.text || (v.title ? '' : '暂无内容');
  if (!text) return jsx('Empty', attrs);
  return [...jsxOpen('Empty', attrs), `  ${text}`, '</Empty>'].join('\n');
}

export const emptyPage = definePage({
  zoom: 1.8,
  controls,
  related: ['notice', 'skeleton', 'button'],
  script: [
    { wait: 1700, set: { title: '读取记忆失败，请重试。', text: '', action: true } },
    { wait: 2100, set: { title: '加载中…', action: false } },
    { wait: 1900, set: { title: '', text: '尚无会话' } },
    {
      wait: 1900,
      set: {
        title: '这个会话还没有任务。',
        text: '对洛璃说「提醒我……」即可创建。',
        flat: true,
      },
    },
    { wait: 1900, set: { flat: false } },
    { wait: 1200 },
  ],
  Stage: ({ v }) => (
    <div className="sp-empty-box">
      <Empty
        title={v.title || undefined}
        flat={v.flat}
        action={v.action ? <Button size="sm">重试</Button> : undefined}
      >
        {v.text || (v.title ? null : '暂无内容')}
      </Empty>
    </div>
  ),
  imports: (v) =>
    v.action
      ? `import { Button, Empty } from '@luoli/ui/controls';`
      : `import { Empty } from '@luoli/ui/controls';`,
  usage: emptyUsage,
  tables: [
    propsTable<EmptyProps>(
      [
        { name: 'title', type: 'ReactNode' },
        { name: 'flat', type: 'boolean' },
        { name: 'action', type: 'ReactNode' },
      ],
      `Omit<HTMLAttributes<HTMLDivElement>, 'title'>`,
    ),
  ],
});
