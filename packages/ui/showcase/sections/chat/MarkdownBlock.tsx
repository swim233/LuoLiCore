import { ChatBubble, ChatMentions } from '../../../src/chat';
import { Stage } from '../../components/Stage';
import { Group } from '../controls/shared';
import { MD_SAMPLE } from './samples';

/* 「Markdown 和高亮」一块：助手的回复按 Markdown 画（不用 marked 的 HTML 输出）；别人、自己发的消息不按 Markdown，原样文字，只高亮数字、网址和提到助手 */
export function MarkdownBlock() {
  return (
    <Group id="chat-md">
      <ChatMentions value={{ name: '洛璃', wakeWords: ['nori'], username: 'luoli_bot' }}>
        <Stage kind="lit">
          <div className="sc-chat-list" data-demo="chat-md">
            <div className="sc-chat-col">
              <ChatBubble
                role="assistant"
                side="start"
                name="洛璃"
                label="11:20"
                parts={[{ kind: 'text', text: MD_SAMPLE }]}
                abortMark="（已中止）"
                isNew={false}
              />
            </div>
            <div className="sc-chat-col">
              <ChatBubble
                role="other"
                side="start"
                name="星河"
                colorKey="u-1001"
                label="11:21"
                parts={[
                  {
                    kind: 'text',
                    text: '@小明 @洛璃 帮我看看 https://example.com/m42 周六 3 点 2000 元 **不加粗**，nori 你觉得呢 @luoli_bot',
                  },
                ]}
                abortMark="（已中止）"
                isNew={false}
              />
            </div>
          </div>
        </Stage>
      </ChatMentions>
    </Group>
  );
}
