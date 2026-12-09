import type { ComponentProps } from 'react';
import { Cursor, Typed } from '../../src/chat';
import { useMotionOn } from '../../src/motion';
import { REPLIES } from '../home/data';
import { useFeed } from '../lib/useFeed';
import { STREAM_TEXT } from '../sections/chat/samples';
import { definePage, named, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 逐字输出的页面定义：它是一个过程，不是一个能点的组件，所以没有脚本、没有假指针：
   舞台里直接摆 Typed（不套气泡：「此刻」终端里正在说的那一行就是这样用它的），往里一批批喂字（和首页活的演示共用 lib/useFeed.ts）：
   每 190 毫秒到几个字，字一个一个落下，光标贴着最后一个字，输出完光标停一会儿淡出，再停一会儿换成下一轮，循环。
   每一轮开头 Typed 重新挂上，不留上一轮的字。改了文字、速度，从头来；「重播」也从头来；动画关着时不喂字，直接显示全文。
   输出完不放星尘（星尘是首页和「星尘」页的事）。文字、速度是喂字的演示参数，不是 Typed 的属性，所以用法代码不跟着它们变。 */

/** 几段文字：短的、带列表的、带代码的（取自首页的回复和「全部状态」里的流） */
const TEXTS = {
  short: REPLIES[2]!,
  list: REPLIES[0]!,
  code: STREAM_TEXT,
} as const;

const controls = [
  {
    key: 'text',
    label: '文字',
    kind: 'seg',
    options: [
      ['short', '短句'],
      ['list', '带列表'],
      ['code', '带代码'],
    ],
    init: 'list',
  },
  { key: 'speed', label: '速度', kind: 'slider', min: 1, max: 8, init: 3 },
] as const satisfies readonly Control[];
export type TypedValues = ValuesOf<typeof controls>;

/** 框的高度（像素，放大之前）：照最后的全文量的，框固定、字在里面靠上往下长，居中的位置不跟着跳；短的框矮，所以各段都在舞台的正中 */
const BOX_HEIGHT = { short: 45, list: 77, code: 250 } as const;
/** 每一下隔多久（毫秒）、光标停多久、一轮播完以后停多久 */
const TICK_MS = 190;
const LINGER_MS = 1800;
const HOLD_MS = 3200;

/** 用法的几行：text 是不断变长的全文，streaming 为假以后光标再停到 lingerUntil 才淡出 */
export function typedUsage(): string {
  return [
    '<Typed',
    '  streamId={id}',
    '  text={text}',
    '  streaming={streaming}',
    '  lingerUntil={lingerUntil}',
    '/>',
  ].join('\n');
}

function TypedStage({ v }: { v: TypedValues }) {
  const motion = useMotionOn();
  const which = v.text === 'short' || v.text === 'code' ? v.text : 'list';
  const { round, full, text, streaming, linger } = useFeed({
    texts: [TEXTS[which]],
    speed: v.speed,
    motion,
    tickMs: TICK_MS,
    lingerMs: LINGER_MS,
    holdMs: HOLD_MS,
    restartKey: `${which}:${v.speed}`,
  });
  /* 直接摆 Typed，不套气泡（「此刻」终端里正在说的那一行就是这样用它的）；动画关着时 Typed 自己把到了的字直接显示出来 */
  return (
    <div className="sp-typed" data-demo="typed-stage" style={{ height: BOX_HEIGHT[which] }}>
      <Typed
        key={`${round}:${which}:${v.speed}:${motion}`}
        streamId={`sp-typed-${round}`}
        text={motion ? text : full}
        streaming={motion && streaming}
        lingerUntil={motion ? linger : 0}
      />
    </div>
  );
}

export const typedPage = definePage({
  zoom: 1.8,
  controls,
  stageHeight: 520,
  related: ['bubble', 'markdown', 'typing'],
  Stage: TypedStage,
  imports: () => `import { Typed } from '@luoli/ui/chat';`,
  usage: typedUsage,
  styles: ['@luoli/ui/styles.css', '@luoli/ui/chat.css'],
  tables: [
    named(
      'Typed',
      propsTable<ComponentProps<typeof Typed>>([
        { name: 'streamId', type: 'string' },
        { name: 'text', type: 'string' },
        { name: 'streaming', type: 'boolean' },
        { name: 'lingerUntil', type: 'number' },
        { name: 'onSettled', type: '() => void' },
        { name: 'onRevealed', type: '(cursor: CursorRef) => void' },
        { name: 'labels', type: 'Partial<ChatLabels>' },
        { name: 'cursor', type: "'star' | 'block'", def: "'star'" },
      ]),
    ),
    named(
      'Cursor',
      propsTable<ComponentProps<typeof Cursor>>([
        { name: 'streamId', type: 'string' },
        { name: 'gone', type: 'boolean' },
        { name: 'elRef', type: 'Ref<HTMLSpanElement>' },
        { name: 'shape', type: "'star' | 'block'", def: "'star'" },
      ]),
    ),
  ],
});
