import { APICallError, simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  createConversation,
  createMemoryFileStore,
  defineTool,
  installTools,
  TextAndImages,
  type Conversation,
  type MessageChunk,
} from './index.js';
import type { TransientImages } from './tool-content.js';
import { testPrompts } from './test-prompts.js';
import { fixedSettings } from './test-kit.js';
import { createMemoryStore } from './storage/memory.js';

// 会话一级：回复结束（完成、出错、中止）以后，这次回复里只在这一次回复交给模型的图片数据放掉了（ADR-0024）。
// 数据放在每次回复一份的 TransientImages 里，从外面看不到：记下会话建的每一份，回复期间、结束以后各看一次

const { created } = vi.hoisted(() => ({ created: [] as TransientImages[] }));
vi.mock('./tool-content.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./tool-content.js')>();
  return {
    ...actual,
    createTransientImages: () => {
      const images = actual.createTransientImages();
      created.push(images);
      return images;
    },
  };
});

type StreamPart =
  Awaited<ReturnType<MockLanguageModelV4['doStream']>>['stream'] extends ReadableStream<infer P>
    ? P
    : never;

const opened: Conversation[] = [];
afterEach(async () => {
  for (const conversation of opened.splice(0)) await conversation.close();
  created.length = 0;
});

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};
const callSend: StreamPart[] = [
  { type: 'tool-call', toolCallId: 'call-send', toolName: 'send', input: '{}' },
  { type: 'finish', finishReason: { unified: 'tool-calls', raw: undefined }, usage },
];
const answer: StreamPart[] = [
  { type: 'text-start', id: 't' },
  { type: 'text-delta', id: 't', delta: '好' },
  { type: 'text-end', id: 't' },
  { type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage },
];

const png = (seed: number) =>
  Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, seed]);

const send = defineTool({
  name: 'send',
  description: '发送文件',
  input: z.object({}),
  execute: async () =>
    new TextAndImages({
      text: '已发送',
      transient: {
        text: '以下附上已发送的图片。',
        images: [1, 2].map((seed) => ({ data: png(seed), mediaType: 'image/png' })),
      },
    }),
});

/**
 * 第 1 次请求调 send；第 2 次请求时记下这次回复的图片数据还有几张，再照 second 回：回答、出错、挂起到被中止
 */
function setup(second: 'answer' | 'fail' | 'hang', controller?: AbortController) {
  const seen = { during: undefined as number | undefined };
  let requests = 0;
  const model = new MockLanguageModelV4({
    doStream: async (options) => {
      requests++;
      if (requests === 1) return { stream: simulateReadableStream({ chunks: callSend }) };
      seen.during = created.at(-1)?.get('call-send')?.length;
      if (second === 'fail') {
        throw new APICallError({
          message: 'unauthorized',
          url: 'http://fake.test/v1/chat/completions',
          requestBodyValues: {},
          statusCode: 401,
          isRetryable: false,
        });
      }
      if (second === 'hang') {
        setTimeout(() => controller!.abort(), 10);
        return {
          stream: new ReadableStream<StreamPart>({
            start(stream) {
              stream.enqueue({ type: 'stream-start', warnings: [] });
              options.abortSignal?.addEventListener(
                'abort',
                () => stream.error(new DOMException('aborted', 'AbortError')),
                { once: true },
              );
            },
          }),
        };
      }
      return { stream: simulateReadableStream({ chunks: answer }) };
    },
  });
  const conversation = createConversation({
    settings: fixedSettings({ model, maxRetries: 0 }),
    prompts: testPrompts('你是测试助手'),
    store: createMemoryStore(),
    fileStore: createMemoryFileStore(),
    conversationId: 'c1',
    tools: installTools([send], {}).tools,
  });
  opened.push(conversation);
  return { conversation, seen };
}

async function readAll(stream: ReadableStream<MessageChunk>): Promise<MessageChunk[]> {
  const chunks: MessageChunk[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  return chunks;
}

describe('回复结束以后放掉这次回复的图片数据', () => {
  it.each([
    ['正常完成', 'answer'],
    ['出错', 'fail'],
    ['中止', 'hang'],
  ] as const)(
    '%s：回复期间有两张，结束以后取不到；内容的 SHA-256 还记着',
    async (_name, second) => {
      const controller = new AbortController();
      const { conversation, seen } = setup(second, controller);
      await conversation.append({ author: { name: 'Alice' }, text: '发两张图' });

      const chunks = await readAll(conversation.reply({ abortSignal: controller.signal }));

      expect(chunks.some((chunk) => chunk.type === 'error')).toBe(second === 'fail');
      expect(seen.during).toBe(2);
      expect(created).toHaveLength(1);
      expect(created[0]!.get('call-send')).toBeUndefined();
      expect(created[0]!.digests.size).toBe(2);
    },
  );

  it('每次回复各一份：下一次回复用新的', async () => {
    const { conversation } = setup('answer');
    await conversation.append({ author: { name: 'Alice' }, text: '发两张图' });
    await readAll(conversation.reply());
    await conversation.append({ author: { name: 'Alice' }, text: '再说说' });
    await readAll(conversation.reply());

    expect(created).toHaveLength(2);
    expect(created[1]).not.toBe(created[0]);
    expect(created[1]!.digests.size).toBe(0);
  });
});
