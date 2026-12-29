import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createConversation,
  createMemoryStorage,
  defineTool,
  installTools,
  segmentDefaults,
  type Conversation,
  type ConversationSettings,
  type ContextUsage,
  type RelatedMemory,
  type ToolDefinition,
} from './index.js';
import { testPrompts } from './test-prompts.js';
import { readAll, recordingLogger, usage, finish, textParts, type StreamPart } from './test-kit.js';

// 现在的上下文占了多少（Conversation.contextUsage，Telegram 的 /usage，ADR-0026）。比例的「之前的字数」拿
// mock 模型实际收到的那次请求来数（数法同核心：只数正文），和核心自己算的对上

type Call = MockLanguageModelV4['doStreamCalls'][number];

const alice = { id: 'u-alice', name: 'Alice' };
const bob = { id: 'u-bob', name: 'Bob' };
/** 人设长一点：人设那一项明显 */
const persona = '你是测试助手，说话简短。'.repeat(150);

const opened: Conversation[] = [];
afterEach(async () => {
  for (const conversation of opened.splice(0)) await conversation.close();
});

// ---- 模型的输出 ----

/** 用文字回答的一步，input 是这一步的输入 token（null 是服务端没报） */
function answer(text: string, input: number | null = 1): StreamPart[] {
  return [...textParts(text), finish('stop', usage({ input }))];
}

/** 这一步调用 dice */
function rolls(input = 1): StreamPart[] {
  const json = JSON.stringify({ sides: 6 });
  return [
    { type: 'tool-call', toolCallId: 'c1', toolName: 'dice', input: json },
    finish('tool-calls', usage({ input })),
  ];
}

function scripted(...calls: StreamPart[][]): MockLanguageModelV4 {
  let index = 0;
  return new MockLanguageModelV4({
    doStream: async () => {
      const call = calls[index++];
      if (call === undefined) throw new Error('mock 模型没有更多脚本');
      return { stream: simulateReadableStream({ chunks: call }) };
    },
  });
}

// ---- 工具 ----

const dice = defineTool({
  name: 'dice',
  description: '掷一个骰子',
  input: z.object({ sides: z.number() }),
  execute: async () => 4,
});

// ---- 数模型实际收到的请求 ----

type Part = {
  type: string;
  text?: string;
  input?: unknown;
  output?: { type: string; value?: unknown };
};

function json(value: unknown): number {
  return (JSON.stringify(value) ?? '').length;
}

/**
 * 一次请求的正文（数法同核心的 requestChars）：system 的文字；每条消息的正文（文字、思考、工具调用的参数 JSON、
 * 工具结果：文字原样，别的是值的 JSON）；每个工具定义的名字、说明和参数的 JSON Schema 的 JSON
 */
function bodyOf(call: Call | undefined) {
  if (!call) throw new Error('没有这次请求');
  let system = '';
  const messages: Array<{ role: string; chars: number; text: string }> = [];
  for (const message of call.prompt) {
    if (message.role === 'system') {
      system += message.content;
      continue;
    }
    let chars = 0;
    let text = '';
    for (const part of message.content as Part[]) {
      if (part.type === 'text' || part.type === 'reasoning') {
        chars += part.text!.length;
        text += part.text!;
      } else if (part.type === 'tool-call') {
        chars += typeof part.input === 'string' ? part.input.length : json(part.input);
      } else if (part.type === 'tool-result') {
        const output = part.output!;
        chars += output.type === 'text' ? String(output.value).length : json(output.value);
      }
    }
    messages.push({ role: message.role, chars, text });
  }
  const tools = new Map<string, number>();
  for (const tool of call.tools ?? []) {
    if (tool.type !== 'function') continue;
    tools.set(
      tool.name,
      tool.name.length + (tool.description ?? '').length + json(tool.inputSchema),
    );
  }
  const toolChars = [...tools.values()].reduce((total, chars) => total + chars, 0);
  const total =
    system.length + messages.reduce((sum, message) => sum + message.chars, 0) + toolChars;
  return { system, messages, tools, toolChars, total };
}

/** 用合并后的那份记忆时，工具的说明后面多的一截 */
const longer = '各个会话共用'.repeat(20);

function sumOf(values: Array<number | undefined>): number {
  return values.reduce<number>((total, value) => total + (value ?? 0), 0);
}

function estimated(usage: ContextUsage) {
  if (usage.kind !== 'estimated') throw new Error(`结果是 ${usage.kind}`);
  return usage;
}

// ---- 会话 ----

/**
 * 一个网页会话（标题「读书会」），设置来源可以在中途改（改 settings）。压缩阈值调得很高：回复的输入 token
 * 给得大，比例的精度高，又不会触发自动压缩
 */
async function setup({
  calls,
  tools = [],
  memories = [],
  shared = false,
  relatedMemories,
}: {
  calls: StreamPart[][];
  tools?: ToolDefinition[];
  memories?: string[];
  /** 用合并后的那份记忆（ADR-0042）：记忆那一块另有一种写法，工具的说明后面也多一截 */
  shared?: boolean;
  /** 另附别的会话的几条（ADR-0042） */
  relatedMemories?: () => Promise<RelatedMemory[]>;
}) {
  const storage = createMemoryStorage({ sharesMemory: () => shared });
  const conversationId = await storage.createConversation({ platform: 'web', title: '读书会' });
  if (shared) await storage.joinMemories({ owner: undefined, by: 'auto' });
  for (const content of memories) {
    await storage.addMemory({ conversationId, content, by: 'panel' });
  }
  const store = await storage.openConversation(conversationId);
  const { logger, entries } = recordingLogger();
  const model = scripted(...calls);
  const settings: { current: ConversationSettings } = {
    current: {
      model,
      maxRetries: 0,
      timeouts: { firstChunkMs: 60_000, chunkMs: 30_000, replyMs: 600_000, toolMs: 60_000 },
      maxSteps: 50,
      toolHistoryChars: 2000,
      segments: { ...segmentDefaults, compressTokens: 10_000_000 },
      memory: true,
      disabledTools: [],
      curateTools: [],
      arrangeTools: (given, { sharedMemory }) =>
        sharedMemory
          ? given.map(({ definition, ...rest }) => ({
              ...rest,
              definition: { ...definition, description: `${definition.description}${longer}` },
            }))
          : given,
    },
  };
  const conversation = createConversation({
    prompts: testPrompts(persona),
    store,
    logger,
    conversationId,
    tools: installTools(tools, {}).tools,
    settings: () => settings.current,
    ...(relatedMemories === undefined ? {} : { relatedMemories }),
  });
  opened.push(conversation);
  const say = (text: string, author = alice, createdAt?: string) =>
    conversation.append({ author, text, ...(createdAt === undefined ? {} : { createdAt }) });
  const round = async (text: string) => {
    await say(text);
    return readAll(conversation.reply());
  };
  const set = (patch: Partial<ConversationSettings>) => {
    settings.current = { ...settings.current, ...patch };
  };
  return { storage, conversationId, store, model, conversation, entries, say, round, set };
}

const related = [
  { title: '桌游', updatedAt: '2026-11-19T01:00:00.000Z', content: '小明（uid 42）周五带桌游' },
];

describe('估算的', () => {
  it.each([
    ['自己的记忆', false, '以下是此会话保存的记忆'],
    ['合并后的那份记忆', true, '由此用户的私聊、网页、命令行会话共用'],
  ])(
    '比例是那次回复的 contextTokens ÷ 那次请求的正文字数；下一次回复的前缀里各部分乘它、四舍五入，总数是各部分之和（%s）',
    async (_name, shared, wording) => {
      const s = await setup({
        calls: [answer('好的', 120_000)],
        tools: [dice],
        memories: ['回答尽量简短', '小明喜欢科幻'],
        shared,
      });
      await s.round('今天读到第三章');

      const usage = estimated(await s.conversation.contextUsage());

      const body = bodyOf(s.model.doStreamCalls[0]);
      // 请求末尾是记忆那一块
      const memory = body.messages.at(-1)!;
      expect(memory.text).toMatch(/^<memory/);
      expect(memory.text).toContain(wording);
      const user = body.messages[0]!;
      const ratio = 120_000 / body.total;
      const tokens = (chars: number) => Math.round(chars * ratio);
      expect(usage.parts).toEqual({
        persona: tokens(persona.length),
        builtin: tokens(body.system.length - persona.length),
        tools: tokens(body.toolChars),
        memory: tokens(memory.chars),
        dialogue: tokens(user.chars + '好的'.length),
      });
      expect(usage.total).toBe(sumOf(Object.values(usage.parts)));

      const reply = (await s.store.list()).at(-1)!;
      expect(usage).toMatchObject({
        threshold: 10_000_000,
        memories: 2,
        messages: 2,
        toolCalls: 0,
        repliedAt: reply.metadata!.createdAt,
        newMessages: 0,
        lastMessageAt: reply.metadata!.createdAt,
        idleMs: segmentDefaults.idleMs,
      });
    },
  );

  it('用合并后的那份记忆时，压缩前后的大小同样照真发出去的数，另附着别的会话的几条', async () => {
    const s = await setup({
      calls: [answer('好的', 120_000), answer('小明在读第三章。'), answer('嗯')],
      tools: [dice],
      memories: ['回答尽量简短'],
      shared: true,
      relatedMemories: async () => related,
    });
    await s.round('今天读到第三章');
    // /usage 的「记忆」算上另附的几条，条数不算
    const usage = estimated(await s.conversation.contextUsage());
    const first = bodyOf(s.model.doStreamCalls[0]);
    expect(first.messages.at(-1)!.text.includes('- 群「桌游」')).toBe(true);
    expect(usage.parts.memory).toBe(
      Math.round((first.messages.at(-1)!.chars * 120_000) / first.total),
    );
    expect(usage.memories).toBe(1);
    const outcome = await s.conversation.compact({ by: alice });
    await s.round('继续');

    const [before, , next] = s.model.doStreamCalls.map(bodyOf);
    const prefix = next!.total - next!.messages[0]!.chars;
    expect(outcome).toMatchObject({
      context: { before: 120_000, after: Math.round((120_000 * prefix) / before!.total) },
    });
  });

  it('压缩以后的一段：「之前的对话摘要」那一节算会话摘要，不算进内置说明', async () => {
    const s = await setup({
      calls: [answer('好的', 1000), answer('小明在读第三章。'), answer('嗯', 50_000)],
    });
    await s.round('今天读到第三章');
    expect((await s.conversation.compact({ by: alice })).result).toBe('compacted');
    await s.round('继续');

    const usage = estimated(await s.conversation.contextUsage());

    const body = bodyOf(s.model.doStreamCalls[2]);
    const summary = body.system.slice(body.system.indexOf('## 之前的对话摘要'));
    expect(summary).toContain('小明在读第三章。');
    const tokens = (chars: number) => Math.round((chars * 50_000) / body.total);
    expect(usage.parts.summary).toBe(tokens(summary.length));
    expect(usage.parts.builtin).toBe(tokens(body.system.length - persona.length - summary.length));
    expect(usage.parts.memory).toBeUndefined();
    expect(usage.total).toBe(sumOf(Object.values(usage.parts)));
    // 当前段只有压缩以后的两条
    expect(usage.messages).toBe(2);
  });

  it('有工具调用的回复：比例取最后一步的请求；参数和结果算「工具调用」，文字算「对话」，次数照当前段的工具调用', async () => {
    const s = await setup({ calls: [rolls(), answer('掷出了 4', 80_000)], tools: [dice] });
    await s.round('帮我掷个骰子');

    const usage = estimated(await s.conversation.contextUsage());

    // 第二步的请求：system、用户的话、第一步的工具调用和结果、工具定义
    const body = bodyOf(s.model.doStreamCalls[1]);
    const tokens = (chars: number) => Math.round((chars * 80_000) / body.total);
    expect(usage.parts.toolCalls).toBe(tokens(json({ sides: 6 }) + json(4)));
    expect(usage.parts.dialogue).toBe(tokens(body.messages[0]!.chars + '掷出了 4'.length));
    expect(usage.toolCalls).toBe(1);
    expect(usage.total).toBe(sumOf(Object.values(usage.parts)));
  });

  it('阈值、空闲切段的时长照此刻的设置', async () => {
    const s = await setup({ calls: [answer('好的', 1000)] });
    await s.round('今天读到第三章');
    s.set({
      segments: { ...segmentDefaults, compressTokens: 150_000, idleMs: 30 * 60_000 },
    });

    const usage = estimated(await s.conversation.contextUsage());
    expect(usage.threshold).toBe(150_000);
    expect(usage.idleMs).toBe(30 * 60_000);
  });
});

describe('没有回复的', () => {
  it('当前段里还没有带 contextTokens 的回复：不估算，给记忆的条数、人说的话的条数、最后一条消息的时间', async () => {
    const s = await setup({ calls: [answer('好', null)], memories: ['回答尽量简短', '叫他明哥'] });
    await s.say('第一句', alice, '2026-12-08T01:00:00.000Z');
    await s.say('第二句', bob, '2026-12-08T01:01:00.000Z');
    await s.say('第三句', alice, '2026-12-08T01:02:00.000Z');

    expect(await s.conversation.contextUsage()).toEqual({
      kind: 'no-reply',
      memories: 2,
      newMessages: 3,
      lastMessageAt: '2026-12-08T01:02:00.000Z',
      idleMs: segmentDefaults.idleMs,
    });

    // 服务端没报输入的回复：没有 contextTokens，照样不估算；助手消息不算新增消息
    await readAll(s.conversation.reply());
    const usage = await s.conversation.contextUsage();
    expect(usage).toMatchObject({ kind: 'no-reply', newMessages: 3 });
    expect(s.model.doStreamCalls).toHaveLength(1);
  });
});
