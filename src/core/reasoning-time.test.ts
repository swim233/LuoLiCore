import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  createConversation,
  createMemoryFileStore,
  defineTool,
  installTools,
  type Conversation,
  type Message,
} from './index.js';
import { testPrompts } from './test-prompts.js';
import {
  advance,
  fixedSettings,
  finish,
  textParts,
  toolCall,
  until,
  type StreamPart,
} from './test-kit.js';

/** 模型吐出的、从回复里读到的思考各有几段增量 */
const thoughts = { sent: 0, heard: 0 };
// Date 是假的，只有模型想的时候往后拨，量出来的就是拨过去的数
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  Object.assign(thoughts, { sent: 0, heard: 0 });
});

/** 模型输出的一段；pause 是过了这么久（毫秒）再接着 */
type Item = StreamPart | { pause: number };

/** 一段思考，想 ms 毫秒 */
function thinking(id: string, ms: number): Item[] {
  return [
    { type: 'reasoning-start', id },
    { type: 'reasoning-delta', id, delta: '想' },
    { pause: ms },
    { type: 'reasoning-end', id },
  ];
}

/** 依次处理每次请求 */
function scripted(...attempts: Item[][]): MockLanguageModelV4 {
  let index = 0;
  return new MockLanguageModelV4({
    doStream: async () => {
      const items = [...(attempts[index++] ?? [])];
      return {
        stream: new ReadableStream<StreamPart>(
          {
            async pull(controller) {
              for (let item = items.shift(); item !== undefined; item = items.shift()) {
                if ('pause' in item) {
                  // 模型吐出一段，到记下它的时间之间隔着几层流：等从回复里读到了再拨
                  await until(() => thoughts.heard === thoughts.sent);
                  advance(item.pause);
                } else {
                  if (item.type === 'reasoning-delta') thoughts.sent++;
                  controller.enqueue(item);
                  return;
                }
              }
              controller.close();
            },
          },
          { highWaterMark: 0 },
        ),
      };
    },
  });
}

const tools = installTools(
  [
    defineTool({
      name: 'noop',
      description: '什么也不做',
      input: z.object({}),
      execute: () => 'ok',
    }),
  ],
  {},
).tools;

const opened: Conversation[] = [];
afterEach(async () => {
  for (const conversation of opened.splice(0)) await conversation.close();
  vi.useRealTimers();
});

async function replyWith(model: MockLanguageModelV4): Promise<Message | undefined> {
  const conversation = createConversation({
    settings: fixedSettings({ model, maxRetries: 0 }),
    prompts: testPrompts('你是测试助手'),
    tools,
  });
  opened.push(conversation);
  await conversation.append({ author: { name: 'Alice' }, text: '你好' });
  for await (const chunk of conversation.reply()) {
    if (chunk.type === 'reasoning-delta') thoughts.heard++;
  }
  const messages = await conversation.messages();
  return messages.at(-1)?.role === 'assistant' ? messages.at(-1) : undefined;
}

describe('思考时长（metadata 的 reasoningMs）', () => {
  it('每段思考从开始到结束的毫秒数，按 reasoning 段的顺序；多步各段都记', async () => {
    const message = await replyWith(
      scripted(
        [...thinking('r', 60), ...toolCall('noop', {}, 'c1'), finish('tool-calls')],
        [...thinking('r', 20), ...textParts('好了'), finish('stop')],
      ),
    );

    expect(message?.parts.filter((part) => part.type === 'reasoning')).toHaveLength(2);
    expect(message?.metadata?.reasoningMs).toEqual([60, 20]);
  });
});

describe('已经在文件存储里的图片', () => {
  it('append 直接引用地址，不再存；新的图片照旧先存', async () => {
    const fileStore = createMemoryFileStore();
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const uploaded = await fileStore.save({ data: png, mediaType: 'image/png' });
    const conversation = createConversation({
      settings: fixedSettings({ model: scripted() }),
      prompts: testPrompts('你是测试助手'),
      fileStore,
    });
    opened.push(conversation);
    const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 9, 9]);

    const message = await conversation.append({
      author: { name: 'Alice' },
      text: '看图',
      files: [
        { url: uploaded, mediaType: 'image/png' },
        { data: jpeg, mediaType: 'image/jpeg' },
      ],
    });

    const files = message.parts.filter((part) => part.type === 'file');
    expect(files.map((part) => [part.url === uploaded, part.mediaType])).toEqual([
      [true, 'image/png'],
      [false, 'image/jpeg'],
    ]);
    expect(await fileStore.has(files[1]!.url)).toBe(true);
  });
});
