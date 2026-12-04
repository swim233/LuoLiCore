import { ChatMentions, ChatTyping } from '../../src/chat';
import type { ComponentProps } from 'react';
import { jsx, strAttr } from './jsx';
import { definePage, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 打字的三个点的页面定义：三个点自己一直在动，不写脚本。助手的气泡里三个点（和有内容的气泡一样是毛玻璃，糊开的是舞台的光）。
   能调：角色、靠边、名字、文字（名字旁边的一行，默认「正在回复」）。预设取角色。 */

const controls = [
  {
    key: 'role',
    label: '角色',
    kind: 'seg',
    options: [
      ['assistant', 'assistant'],
      ['other', 'other'],
      ['self', 'self'],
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
  { key: 'label', label: '文字', kind: 'text', init: '正在回复' },
] as const satisfies readonly Control[];
export type TypingValues = ValuesOf<typeof controls>;

const roleOf = (role: string): 'other' | 'self' | 'assistant' =>
  role === 'other' || role === 'self' ? role : 'assistant';

/** 用法的几行：角色是助手、文字是「正在回复」时不写 */
export function typingUsage(v: TypingValues): string {
  return [
    '// 外层须为纵向 flex',
    jsx('ChatTyping', [
      ...(v.role === 'assistant' ? [] : [`role="${v.role}"`]),
      `side="${v.side}"`,
      strAttr('name', v.name),
      ...(v.label === '正在回复' ? [] : [strAttr('label', v.label)]),
    ]),
  ].join('\n');
}

export const typingPage = definePage({
  zoom: 2.6,
  controls,
  preset: 'role',
  related: ['bubble', 'typed', 'bubble-parts'],
  Stage: ({ v }) => (
    <ChatMentions value={{ name: '洛璃', wakeWords: ['nori'] }}>
      <div className="sc-chat-col sp-bubble" data-demo="typing-stage">
        <ChatTyping
          role={roleOf(v.role)}
          side={v.side === 'end' ? 'end' : 'start'}
          name={v.name}
          label={v.label}
        />
      </div>
    </ChatMentions>
  ),
  imports: () => `import { ChatTyping } from '@luoli/ui/chat';`,
  usage: typingUsage,
  styles: ['@luoli/ui/styles.css', '@luoli/ui/chat.css'],
  tables: [
    propsTable<ComponentProps<typeof ChatTyping>>([
      { name: 'role', type: 'ChatRole', def: `'assistant'` },
      { name: 'side', type: 'ChatSide' },
      { name: 'name', type: 'string' },
      { name: 'label', type: 'string', def: '正在回复' },
      { name: 'glass', type: 'ChatGlass', def: '{ blur: true }' },
      { name: 'labels', type: 'Partial<ChatLabels>' },
    ]),
  ],
});
