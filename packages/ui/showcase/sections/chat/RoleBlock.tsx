import { useState } from 'react';
import { Button } from '../../../src/controls';
import { ChatBubble, ChatMentions } from '../../../src/chat';
import type { ChatBubbleProps, ChatQuote, ChatRole, ChatSide } from '../../../src/chat';
import { Stage } from '../../components/Stage';
import { Group } from '../controls/shared';

/* 「角色和靠哪边」一块：角色（别人、自己、助手）决定底色和名字的颜色，靠哪边（start、end）决定靠左靠右和哪个下角收尖，两样互不相干。
   外面的容器须是纵向的 flex（气泡的外框靠 align-self 靠边）；气泡默认实时模糊，后面要有画面才看得出毛玻璃（bubble.css 开头的注释）；
   「新增消息」放出现动画（isNew）。
   引用行（quotes）：转发自哪里、回复了哪一条，在气泡里最上面。库只画写好的字，这里的字是演示用的；
   结束的方式：中止、出错；出错的回复可以多一行原因（failReason，用的项目写好的一句话，库不认识错误从哪来） */
const ROLES: readonly (readonly [ChatRole, string, string])[] = [
  ['other', '别人', '星河'],
  ['self', '自己', '月亮不睡'],
  ['assistant', '助手', '洛璃'],
];
const SIDES: readonly ChatSide[] = ['start', 'end'];
/* 每种角色一句话，各带一个 @ 的小标签：别人的提到洛璃（点睛色的底和字），自己的、助手的提到群友（强调色的底和字） */
const TEXT: Record<ChatRole, string> = {
  other: '@洛璃 周末去植物园扫街，有人一起吗',
  self: '@小明 我可以！几点出发',
  assistant: '@小明 上午九点在门口见～',
};

/* 引用行的各种状态：小标题和这条气泡收的属性（默认是别人的、靠左） */
const REPLY_TO: ChatQuote = {
  kind: 'reply',
  label: '回复',
  name: '月亮不睡',
  colorKey: 'u-1003',
  text: '明天几点开会？',
};
const QUOTE_ITEMS: [string, Partial<ChatBubbleProps> & { text: string }][] = [
  [
    '转发',
    {
      text: '今晚的流星雨时间在这里，大家看看',
      quotes: [{ kind: 'forward', text: '转发自 某频道 · 12-01 10:00' }],
    },
  ],
  ['回复', { text: '十点，会议室 B', quotes: [REPLY_TO] }],
  [
    '回复，没有内容',
    {
      text: '收到',
      quotes: [{ kind: 'reply', label: '回复', name: '月亮不睡', colorKey: 'u-1003' }],
    },
  ],
  [
    '回复助手',
    {
      text: '好的，我准时到',
      quotes: [
        { kind: 'reply', label: '回复', name: '洛璃', assistant: true, text: '上午九点在门口见～' },
      ],
    },
  ],
  [
    '其他聊天',
    {
      text: '周六的聚会我也想去，还有位置吗？',
      quotes: [{ ...REPLY_TO, note: '（其他聊天）', text: '周六下午三点在老地方' }],
    },
  ],
  [
    '转发与回复',
    {
      text: '看这个，回应一下刚才说的',
      quotes: [{ kind: 'forward', text: '转发自 某频道 · 12-01 10:00' }, REPLY_TO],
    },
  ],
  [
    '内容很长',
    {
      text: '同意',
      quotes: [
        {
          ...REPLY_TO,
          text: '我觉得《献给阿尔吉侬的花束》值得一读，但是读完以后会有点难过，所以建议大家读的时候准备一些纸巾，别在地铁上读，不然会很尴尬的……真的…',
        },
      ],
    },
  ],
  ['正文很短', { text: '好', quotes: [REPLY_TO] }],
  [
    '自己',
    {
      role: 'self',
      side: 'end',
      name: '月亮不睡',
      colorKey: 'u-1003',
      text: '我可以！几点出发',
      quotes: [
        { ...REPLY_TO, name: '星河', colorKey: 'u-1001', text: '周末去植物园扫街，有人一起吗' },
      ],
    },
  ],
];

/* 结束的方式：气泡的标记、出错的原因（failReason）：没有原因、有原因、原因很长（放不下截成一行，悬停看全）、没有正文只有原因 */
const ENDED_ITEMS: [string, Partial<ChatBubbleProps> & { text?: string }][] = [
  ['已中止', { aborted: true, text: '好的，周六上午去植物园，下午' }],
  ['出错，没有原因', { failed: true, text: '我看看哦，周六上午' }],
  ['出错，带原因', { failed: true, failReason: '请求失败（429）', text: '我看看哦，周六上午' }],
  [
    '出错，原因很长',
    {
      failed: true,
      failReason: '等待模型输出超时：超过 60 秒没有收到第一段输出，已重试 2 次，仍然没有成功',
      text: '好的',
    },
  ],
  ['出错，没有正文', { failed: true, failReason: '请求失败（400）' }],
];

export function RoleBlock() {
  // 「再来一条」：新出现的消息放出现动画（淡入在气泡自己身上，外框只做位移）
  const [added, setAdded] = useState<number[]>([]);
  return (
    <Group id="chat-role">
      <ChatMentions value={{ name: '洛璃', wakeWords: ['nori'], username: 'luoli_bot' }}>
        <Stage kind="lit">
          <div className="sc-chat-grid" data-demo="chat-roles">
            <span />
            {SIDES.map((s) => (
              <span className="sc-ctl-col" key={s}>
                {s}
              </span>
            ))}
            {ROLES.map(([role, label, name]) => (
              <div className="sc-chat-row" key={role}>
                <span className="sc-ctl-rowlabel">{label}</span>
                {SIDES.map((side) => (
                  <div className="sc-chat-col" key={side} data-cell={`${role}-${side}`}>
                    <ChatBubble
                      role={role}
                      side={side}
                      name={name}
                      colorKey={
                        role === 'other' ? 'u-1001' : role === 'self' ? 'u-1003' : undefined
                      }
                      label="11:20"
                      parts={[{ kind: 'text', text: TEXT[role] }]}
                      abortMark="（已中止）"
                      isNew={false}
                    />
                  </div>
                ))}
              </div>
            ))}
          </div>
        </Stage>
        <Stage kind="lit">
          <div className="sc-chat-list" data-demo="chat-quotes">
            {QUOTE_ITEMS.map(([title, { text, ...p }]) => (
              <div className="sc-chat-item" key={title}>
                <div className="sc-chat-cap">{title}</div>
                <div className="sc-chat-col">
                  <ChatBubble
                    role="other"
                    side="start"
                    name="星河"
                    colorKey="u-1001"
                    label="11:20"
                    parts={[{ kind: 'text', text }]}
                    abortMark="（已中止）"
                    isNew={false}
                    {...p}
                  />
                </div>
              </div>
            ))}
          </div>
        </Stage>
        <Stage kind="lit">
          <div className="sc-chat-list" data-demo="chat-ended">
            {ENDED_ITEMS.map(([title, { text, ...p }]) => (
              <div className="sc-chat-item" key={title}>
                <div className="sc-chat-cap">{title}</div>
                <div className="sc-chat-col">
                  <ChatBubble
                    role="assistant"
                    side="start"
                    name="洛璃"
                    label="11:20"
                    parts={text ? [{ kind: 'text', text }] : []}
                    abortMark="（已中止）"
                    isNew={false}
                    {...p}
                  />
                </div>
              </div>
            ))}
          </div>
        </Stage>
      </ChatMentions>
      <div className="sc-pill-row sc-chat-ctl">
        <Button data-demo="chat-add" onClick={() => setAdded((a) => [...a, a.length])}>
          新增消息
        </Button>
        {added.length > 0 && (
          <Button variant="ghost" onClick={() => setAdded([])}>
            清除
          </Button>
        )}
      </div>
      {added.length > 0 && (
        <Stage kind="lit">
          <div className="sc-chat-col sc-chat-wide" data-demo="chat-added">
            {added.map((n) => (
              <ChatBubble
                key={n}
                role={n % 2 ? 'self' : 'other'}
                side={n % 2 ? 'end' : 'start'}
                name={n % 2 ? '月亮不睡' : '星河'}
                colorKey={n % 2 ? 'u-1003' : 'u-1001'}
                label="刚刚"
                parts={[{ kind: 'text', text: `第 ${n + 1} 条新消息` }]}
                abortMark="（已中止）"
                isNew
              />
            ))}
          </div>
        </Stage>
      )}
    </Group>
  );
}
