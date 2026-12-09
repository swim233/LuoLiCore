import { ChatBubble, ChatMentions } from '../../src/chat';
import type { ChatBubbleProps } from '../../src/chat';
import { jsx, strAttr } from './jsx';
import { definePage, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 气泡的页面定义：摆在大舞台上（舞台是光面，气泡的毛玻璃糊开的是光），放大 2 倍；只摆着看，没有指针，隔一会儿换一个值。
   能调：角色、靠边、名字、时间（label 写一句话，如「正在回复」；at 写时间戳，用库的 Time，悬停看完整的时间；都在名字旁边的一行）、结束的方式（正常、已中止、出错）、出错的原因（出错时写在标记下面，不写就没有那一行）、毛玻璃开不开。预设取角色。
   气泡里的块（图片、思考、工具）是「气泡里的块」页的事，逐字输出（live）是「逐字输出」页的事；这里文字就是一句话。
   脚本：换角色、靠边、名字（别人在左、自己在右，助手靠右再靠左），再换一遍「结束的方式」，一轮走完回到初始值。 */

const controls = [
  {
    key: 'role',
    label: '角色',
    kind: 'seg',
    options: [
      ['other', 'other'],
      ['self', 'self'],
      ['assistant', 'assistant'],
    ],
    init: 'assistant',
  },
  {
    key: 'side',
    label: '位置',
    kind: 'seg',
    options: [
      ['start', 'start'],
      ['end', 'end'],
    ],
    init: 'start',
  },
  { key: 'name', label: '名字', kind: 'text', init: '洛璃' },
  { key: 'time', label: '时间', kind: 'text', init: '11:20' },
  {
    key: 'ended',
    label: '结束方式',
    kind: 'seg',
    options: [
      ['ok', '正常'],
      ['aborted', '已中止'],
      ['failed', '出错'],
    ],
    init: 'ok',
  },
  { key: 'reason', label: '出错原因', kind: 'text', init: '请求失败（429）' },
  { key: 'blur', label: '毛玻璃', kind: 'switch', init: true },
] as const satisfies readonly Control[];
export type BubbleValues = ValuesOf<typeof controls>;

/** 每种角色一句话，各带一个 @ 的小标签（取自「全部状态」里「角色和靠边」那一块） */
const TEXT = {
  other: '@洛璃 周末去植物园扫街，有人一起吗',
  self: '@小明 我可以！几点出发',
  assistant: '@小明 上午九点在门口见～',
} as const;
const roleOf = (role: string): 'other' | 'self' | 'assistant' =>
  role === 'other' || role === 'self' ? role : 'assistant';

/** 用法的几行：live 是输出中的状态（逐字输出页）；和默认值一样的不写（不是中止、出错就没有 aborted、failed、failReason；毛玻璃开着就没有 glass） */
export function bubbleUsage(v: BubbleValues): string {
  return [
    '// 外层须为纵向 flex',
    jsx('ChatBubble', [
      `role="${v.role}"`,
      `side="${v.side}"`,
      strAttr('name', v.name),
      strAttr('label', v.time),
      'parts={[',
      "  { kind: 'text', text },",
      ']}',
      'live={live}',
      'abortMark="（已中止）"',
      'isNew={false}',
      ...(v.ended === 'aborted'
        ? ['aborted']
        : v.ended === 'failed'
          ? ['failed', ...(v.reason.trim() ? [strAttr('failReason', v.reason.trim())] : [])]
          : []),
      ...(v.blur ? [] : ['glass={{ blur: false }}']),
    ]),
  ].join('\n');
}

export const bubblePage = definePage({
  zoom: 2,
  controls,
  preset: 'role',
  related: ['bubble-parts', 'typed', 'typing', 'markdown'],
  script: [
    { wait: 1400, set: { role: 'other', side: 'start', name: '星河' } },
    { wait: 1800, set: { role: 'self', side: 'end', name: '月亮不睡' } },
    { wait: 1800, set: { role: 'assistant', side: 'end', name: '洛璃' } },
    { wait: 1800, set: { side: 'start', ended: 'aborted' } },
    { wait: 1800, set: { ended: 'failed' } },
    { wait: 1800, set: { ended: 'ok' } },
    { wait: 800 },
  ],
  Stage: ({ v }) => {
    const role = roleOf(v.role);
    return (
      <ChatMentions value={{ name: '洛璃', wakeWords: ['nori'], username: 'luoli_bot' }}>
        <div className="sc-chat-col sp-bubble" data-demo="bubble-stage">
          <ChatBubble
            role={role}
            side={v.side === 'end' ? 'end' : 'start'}
            name={v.name}
            colorKey={role === 'other' ? 'u-1001' : role === 'self' ? 'u-1003' : undefined}
            label={v.time}
            parts={[{ kind: 'text', text: TEXT[role] }]}
            abortMark="（已中止）"
            isNew={false}
            aborted={v.ended === 'aborted'}
            failed={v.ended === 'failed'}
            failReason={v.reason}
            glass={{ blur: v.blur }}
          />
        </div>
      </ChatMentions>
    );
  },
  imports: () => `import { ChatBubble } from '@luoli/ui/chat';`,
  usage: bubbleUsage,
  styles: ['@luoli/ui/styles.css', '@luoli/ui/chat.css'],
  tables: [
    propsTable<ChatBubbleProps>([
      { name: 'role', type: 'ChatRole' },
      { name: 'side', type: 'ChatSide' },
      { name: 'name', type: 'string' },
      { name: 'colorKey', type: 'string' },
      { name: 'label', type: 'string' },
      { name: 'at', type: 'number | Date' },
      { name: 'queued', type: 'boolean' },
      { name: 'parts', type: 'ChatPart[]' },
      { name: 'quotes', type: 'ChatQuote[]' },
      { name: 'live', type: 'ChatLive' },
      { name: 'aborted', type: 'boolean' },
      { name: 'failed', type: 'boolean' },
      { name: 'failReason', type: 'string' },
      { name: 'abortMark', type: 'string' },
      { name: 'isNew', type: 'boolean' },
      { name: 'below', type: 'ReactNode' },
      { name: 'glass', type: 'ChatGlass', def: '{ blur: true }' },
      { name: 'labels', type: 'Partial<ChatLabels>' },
    ]),
  ],
});
