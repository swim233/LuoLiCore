import { simulateReadableStream } from 'ai';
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
} from './index.js';
import type { TransientImages } from './tool-content.js';
import { testPrompts } from './test-prompts.js';
import {
  fixedSettings,
  readAll,
  finish,
  answer,
  httpError,
  hangUntilAbort,
  type StreamPart,
} from './test-kit.js';
import { createMemoryStore } from './storage/memory.js';

// 会话一级：回复结束（完成、出错、中止）以后，这次回复里只在这一次回复交给模型的图片数据放掉了（ADR-0024）。
// 放掉内存从外面看不到，只能窥内部：数据放在每次回复一份的 TransientImages 里，这里换掉建它的函数，记下会话建的
// 每一份，回复期间、结束以后各看一次。换了建它的方式要跟着改这个文件。下一次回复里不再有这些图、请求记录里
// 不留它们的数据，由 tool-transient.test.ts 从外面看得见的地方测；release 以后 SHA-256 还记着，也在那里测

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

const opened: Conversation[] = [];
afterEach(async () => {
  for (const conversation of opened.splice(0)) await conversation.close();
  created.length = 0;
});

const callSend: StreamPart[] = [
  { type: 'tool-call', toolCallId: 'call-send', toolName: 'send', input: '{}' },
  finish('tool-calls'),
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
      if (second === 'fail') throw httpError(401);
      if (second === 'hang') {
        setTimeout(() => controller!.abort(), 10);
        return {
          stream: hangUntilAbort([{ type: 'stream-start', warnings: [] }], options.abortSignal),
        };
      }
      return { stream: simulateReadableStream({ chunks: answer('好') }) };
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

describe('回复结束以后放掉这次回复的图片数据', () => {
  it.each([
    ['正常完成', 'answer'],
    ['出错', 'fail'],
    ['中止', 'hang'],
  ] as const)('%s：回复期间有两张，结束以后取不到', async (_name, second) => {
    const controller = new AbortController();
    const { conversation, seen } = setup(second, controller);
    await conversation.append({ author: { name: 'Alice' }, text: '发两张图' });

    const chunks = await readAll(conversation.reply({ abortSignal: controller.signal }));

    expect(chunks.some((chunk) => chunk.type === 'error')).toBe(second === 'fail');
    expect(seen.during).toBe(2);
    expect(created).toHaveLength(1);
    expect(created[0]!.get('call-send')).toBeUndefined();
  });
});
