import { Term, TermDay, TermResult, TermRow, TermSum, TermTool } from '../../src/chat';
import type { TermDayProps, TermProps, TermRowProps } from '../../src/chat';
import { definePage, named, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 终端的页面定义：「此刻」里一行一行的记录。舞台里是一小段真实的样子：群友的话、洛璃的回复、两次工具调用、状态行，最后一行是调节的那一行。
   洛璃的行和工具的行带抬起的面（圆角 4）；工具名用工具色、加粗；正在出字的那一行后面一个闪的光标（关了动画时不闪）。
   能调：最后一行的种类、正在出字、出错。自动演示：依次换最后一行的种类，出字时光标在闪 */

const controls = [
  {
    key: 'kind',
    label: '最后一行',
    kind: 'seg',
    options: [
      ['luoli', '洛璃'],
      ['user', '群友'],
      ['tool', '工具'],
      ['dim', '状态'],
    ],
    init: 'luoli',
  },
  { key: 'live', label: '正在出字', kind: 'switch', init: true },
  { key: 'error', label: '出错（状态行）', kind: 'switch', init: false },
] as const satisfies readonly Control[];
export type TermValues = ValuesOf<typeof controls>;

/** 舞台里换日的两条分隔用的时间：昨天、今天（按展示页打开的那一刻算，所以分隔上写的永远是「昨天」「今天」） */
const DAY_MS = 864e5;

/** 用法的几行：最后一行的写法；时间、名字、记号、正文由用的地方给 */
export function termUsage(v: TermValues): string {
  const attrs = [
    `kind="${v.kind}"`,
    v.live && v.kind === 'luoli' ? 'live' : null,
    v.error && v.kind === 'dim' ? 'tone="danger"' : null,
  ].filter((a) => a !== null);
  return [
    '<Term>',
    '  <TermDay value={t} />',
    '  <TermRow',
    ...attrs.map((a) => `    ${a}`),
    '    time="18:58"',
    '    who={name}',
    '  >',
    '    …',
    '  </TermRow>',
    '</Term>',
  ].join('\n');
}

export const termPage = definePage({
  zoom: 1.5,
  blurb: '「此刻」里一行一行的记录',
  controls,
  preset: 'kind',
  stageHeight: 480,
  related: ['bubble', 'typed', 'row'],
  glow: () => 'rgba(116, 236, 243, 0.3)',
  script: [
    { wait: 2200, set: { kind: 'user', live: false } },
    { wait: 2200, set: { kind: 'tool' } },
    { wait: 2200, set: { kind: 'dim', error: true } },
    { wait: 2200, set: { kind: 'luoli', live: true, error: false } },
    { wait: 1500 },
  ],
  Stage: ({ v }) => (
    <div className="sp-term-box">
      <Term>
        <TermDay value={Date.now() - DAY_MS} />
        <TermRow kind="luoli" time="23:41" who="洛璃">
          晚安～ 明天见
        </TermRow>
        <TermDay value={Date.now()} />
        <TermRow kind="user" time="18:58" who="小明" whoColor="var(--ll-who-0)">
          @洛璃 下周读书会读什么好呀？
        </TermRow>
        <TermRow kind="user" time="18:58" who="阿澈" whoColor="var(--ll-who-1)">
          我投“小王子”一票
        </TermRow>
        <TermRow kind="user" time="18:58" who="フィリア クロイツ" whoColor="var(--ll-who-2)">
          我选《沙丘》
        </TermRow>
        <TermRow kind="dim" time="18:58">
          等待合并
        </TermRow>
        <TermRow kind="tool" time="18:58" who="洛璃">
          调用了 <TermTool>抓取网页</TermTool> <TermSum>cafe.example.com/hours</TermSum>{' '}
          <TermResult>✓ 0.6s</TermResult>
        </TermRow>
        <TermRow kind="luoli" time="18:58" who="洛璃">
          我也投《小王子》！一百来页，一个周末就能读完～
        </TermRow>
        {v.kind === 'luoli' && (
          <TermRow kind="luoli" time="18:59" who="洛璃" live={v.live}>
            周六下午 3 点见，别熬夜哦
          </TermRow>
        )}
        {v.kind === 'user' && (
          <TermRow kind="user" time="18:59" who="书虫" whoColor="var(--ll-who-4)">
            好，周六见
          </TermRow>
        )}
        {v.kind === 'tool' && (
          <TermRow kind="tool" time="18:59" who="洛璃">
            {v.error ? '调用出错 ' : '调用了 '}
            <TermTool>新增记忆</TermTool> <TermSum>读书会下次聚会定在周六下午 3 点</TermSum>{' '}
            <TermResult bad={v.error}>{v.error ? '× 出错' : '✓ 0.0s'}</TermResult>
          </TermRow>
        )}
        {v.kind === 'dim' && (
          <TermRow kind="dim" time="18:59" tone={v.error ? 'danger' : undefined}>
            {v.error ? '出错：回复中断' : '用时 3.2s · 输入 2,310 · 输出 86'}
          </TermRow>
        )}
      </Term>
    </div>
  ),
  imports: () => `import { Term, TermDay, TermRow } from '@luoli/ui/chat';`,
  usage: termUsage,
  tables: [
    named(
      'Term',
      propsTable<TermProps>(
        [{ name: 'whoWidth', type: 'string', def: `'3.4em'` }],
        'HTMLAttributes<HTMLDivElement>',
      ),
    ),
    named(
      'TermDay',
      propsTable<TermDayProps>(
        [
          { name: 'value', type: 'number | Date' },
          { name: 'now', type: 'number | Date', def: 'Date.now()' },
        ],
        `Omit<HTMLAttributes<HTMLDivElement>, 'children'>`,
      ),
    ),
    named(
      'TermRow',
      propsTable<TermRowProps>(
        [
          { name: 'kind', type: `'user' | 'luoli' | 'tool' | 'dim'` },
          { name: 'time', type: 'ReactNode' },
          { name: 'who', type: 'ReactNode' },
          { name: 'whoColor', type: 'string' },
          { name: 'mark', type: 'ReactNode' },
          { name: 'live', type: 'boolean' },
          { name: 'tone', type: `'danger'` },
        ],
        `Omit<HTMLAttributes<HTMLDivElement>, 'children'>`,
      ),
    ),
  ],
});
