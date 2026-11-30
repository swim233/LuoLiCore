import { Button, Empty } from '../../src/controls';
import type { EmptyProps } from '../../src/controls';
import { jsx, jsxOpen } from './jsx';
import { definePage, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 空状态的页面定义：只是摆着看的，没有指针；舞台里是一个有虚线框的小窗，空状态在里面居中（flat 时没有外边距，贴到框的左上）。
   自动演示依次换成带按钮、只有说明、只有标题、flat 的样子 */

const controls = [
  { key: 'title', label: '标题', kind: 'text', init: '与核心服务的连接中断' },
  { key: 'text', label: '说明', kind: 'text', init: '自动重连中' },
  { key: 'flat', label: 'flat', kind: 'switch', init: false },
  { key: 'action', label: '按钮', kind: 'switch', init: false },
] as const satisfies readonly Control[];
export type EmptyValues = ValuesOf<typeof controls>;

/** 用法里的 action：按钮（sm）写在一行放不进右边那一栏，拆成几行（第一行的缩进由 jsx 帮手加，后面几行自己带） */
const ACTION = ['action={', '    <Button size="sm">', '      重试', '    </Button>', '  }'].join(
  '\n',
);

/** 用法的几行：标题、按钮没有时不写；说明是里面的文字，没有时写成自闭合（说明和标题都空时写「暂无内容」） */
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
    { wait: 1500, set: { action: true } },
    {
      wait: 1900,
      set: { title: '', text: '尚无会话', action: false },
    },
    { wait: 1900, set: { title: '加载中…', text: '' } },
    { wait: 1900, set: { title: '与核心服务的连接中断', text: '自动重连中', flat: true } },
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
