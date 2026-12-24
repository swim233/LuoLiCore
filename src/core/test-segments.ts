import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import {
  createConversation,
  type Conversation,
  type ConversationStore,
  type InstalledTool,
  type PromptSource,
  type ReplyFormatSource,
  type SegmentOptions,
} from './index.js';
import { testPrompts } from './test-prompts.js';
import {
  abortError,
  finish,
  fixedSettings,
  promptOf,
  readAll,
  recordingLogger,
  textParts,
  usage,
  type StreamPart,
} from './test-kit.js';
import { createMemoryStore } from './storage/memory.js';

// 分段的测试（segments.test.ts、compact-clear.test.ts）共用的夹具：按脚本回应的模型、装好的会话、看请求的几个函数

export const alice = { id: 'u-alice', name: 'Alice' };
/** 人设 */
export const instructions = '你是测试助手';

/**
 * 模型的一次调用：回复文本（可带输入用量、缓存命中数，或等 gate 放行后才输出），一串现成的段（如调用工具的一步），或
 * 请求失败（fail：等 gate 放行后才失败）
 */
export type Turn =
  | string
  | { text: string; input?: number; cacheRead?: number; gate?: Promise<void> }
  | { parts: StreamPart[] }
  | { fail: Error; gate: Promise<void> }
  | Error;

/** 按顺序回应每次调用（回复与摘要都算）；中止时像 fetch 一样以 AbortError 出错 */
function scripted(...turns: Turn[]): MockLanguageModelV4 {
  let call = 0;
  return new MockLanguageModelV4({
    doStream: async ({ abortSignal }) => {
      const turn = turns[call++];
      if (turn === undefined) throw new Error('mock 模型没有更多脚本');
      if (turn instanceof Error) throw turn;
      if (typeof turn !== 'string' && 'fail' in turn) {
        await turn.gate;
        throw turn.fail;
      }
      if (typeof turn !== 'string' && 'parts' in turn) {
        return { stream: simulateReadableStream({ chunks: turn.parts }) };
      }
      const { text, input = 1, cacheRead, gate } = typeof turn === 'string' ? { text: turn } : turn;
      let aborted = false;
      return {
        stream: new ReadableStream<StreamPart>({
          async start(controller) {
            abortSignal?.addEventListener(
              'abort',
              () => {
                aborted = true;
                controller.error(abortError());
              },
              { once: true },
            );
            await gate;
            if (aborted) return;
            for (const part of [...textParts(text), finish('stop', usage({ input, cacheRead }))]) {
              controller.enqueue(part);
            }
            controller.close();
          },
        }),
      };
    },
  });
}

/** setupConversation 建的会话，测试文件在 afterEach 里关掉（停掉空闲检查的定时器） */
export const opened: Conversation[] = [];

export type SetupOptions = {
  turns: Turn[];
  segments?: SegmentOptions;
  /** 不给时是没有标题的内存存储 */
  store?: ConversationStore;
  prompts?: PromptSource;
  tools?: readonly InstalledTool[];
  timeouts?: { firstChunkMs?: number };
  checkIdleOnCreate?: boolean;
  /** 回复的排版说明（ADR-0020）；不给时 system 里没有这一节 */
  replyFormat?: ReplyFormatSource;
};

/** 建一个会话（id 为 c1，模型照 turns 回应，日志记进 entries）；round(text) 是 Alice 说一句、读完一次回复 */
export function setupConversation({
  turns,
  segments,
  store = createMemoryStore(),
  prompts = testPrompts(instructions),
  tools,
  timeouts,
  checkIdleOnCreate,
  replyFormat,
}: SetupOptions) {
  const { logger, entries } = recordingLogger();
  const model = scripted(...turns);
  const conversation = createConversation({
    settings: fixedSettings({ model, segments, timeouts }),
    prompts,
    store,
    logger,
    conversationId: 'c1',
    tools,
    checkIdleOnCreate,
    replyFormat,
  });
  opened.push(conversation);
  const round = async (text: string) => {
    await conversation.append({ author: alice, text });
    return readAll(conversation.reply());
  };
  return { conversation, model, store, entries, round };
}

/** 模型看到的一条 Alice 的消息；time 为当前 Date 所在分钟，标签里末尾带星期（测试里都在 2026-10-30，周五） */
export function tagged(text: string, time = '2026-10-30 14:02'): string {
  return `<message from="Alice" uid="u-alice" time="${time} 周五">\n${text}\n</message>`;
}

/** 模型第 call 次调用收到的 system */
export const systemOf = (model: MockLanguageModelV4, call: number) =>
  promptOf(model, call)[0]?.text;

/** 模型第 call 次调用收到的 system 之后各条消息的文字 */
export const messageTextsOf = (model: MockLanguageModelV4, call: number) =>
  promptOf(model, call)
    .slice(1)
    .map((m) => m.text);

/** system 里各节的标题，按出现顺序 */
export const headingsOf = (system: string | undefined) =>
  (system ?? '').split('\n\n').filter((block) => block.startsWith('## '));
