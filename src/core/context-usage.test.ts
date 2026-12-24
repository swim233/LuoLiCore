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
  type ConversationStore,
  type ContextUsage,
  type Message,
  type RelatedMemory,
  type ToolDefinition,
} from './index.js';
import { formatForModel } from './prompt.js';
import { testPrompts } from './test-prompts.js';
import {
  readAll,
  recordingLogger,
  sleep,
  usage,
  finish,
  textParts,
  type StreamPart,
} from './test-kit.js';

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

/** 说明很长的工具 */
const verbose = defineTool({
  name: 'verbose',
  description: '很长的说明'.repeat(200),
  input: z.object({ text: z.string() }),
  execute: async () => 'ok',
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

/** 一条历史消息照送模型的样子（标签格式）有多少字（只数文字） */
function formattedChars(message: Message): number {
  return formatForModel(message).parts.reduce(
    (total, part) => total + (part.type === 'text' ? part.text.length : 0),
    0,
  );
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
  extraTail,
  wrap,
}: {
  calls: StreamPart[][];
  tools?: ToolDefinition[];
  memories?: string[];
  /** 用合并后的那份记忆（ADR-0042）：记忆那一块另有一种写法，工具的说明后面也多一截 */
  shared?: boolean;
  /** 另附别的会话的几条（ADR-0042） */
  relatedMemories?: () => Promise<RelatedMemory[]>;
  /** 每次回复的请求末尾另加的一块，估算时也给 */
  extraTail?: string;
  /** 换掉会话的存储（数调用、出错用） */
  wrap?: (store: ConversationStore) => ConversationStore;
}) {
  const storage = createMemoryStorage({ sharesMemory: () => shared });
  const conversationId = await storage.createConversation({ platform: 'web', title: '读书会' });
  if (shared) await storage.joinMemories({ owner: undefined, by: 'auto' });
  for (const content of memories) {
    await storage.addMemory({ conversationId, content, by: 'panel' });
  }
  const raw = await storage.openConversation(conversationId);
  const store = wrap ? wrap(raw) : raw;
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
    ...(extraTail === undefined ? {} : { estimatedTail: () => extraTail }),
  });
  opened.push(conversation);
  const say = (text: string, author = alice, createdAt?: string) =>
    conversation.append({ author, text, ...(createdAt === undefined ? {} : { createdAt }) });
  const round = async (text: string) => {
    await say(text);
    return readAll(
      conversation.reply(
        extraTail === undefined ? {} : { prepare: async () => ({ tail: [extraTail] }) },
      ),
    );
  };
  const set = (patch: Partial<ConversationSettings>) => {
    settings.current = { ...settings.current, ...patch };
  };
  return { storage, conversationId, store: raw, model, conversation, entries, say, round, set };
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

  it.each([
    ['', ['回答尽量简短'], []],
    ['，另附着别的会话的几条', ['回答尽量简短'], related],
    ['，合并后的那份是空的、只有另附的几条', [], related],
  ])('用合并后的那份记忆时，压缩前后的大小同样照真发出去的数%s', async (_name, memories, given) => {
    const s = await setup({
      calls: [answer('好的', 120_000), answer('小明在读第三章。'), answer('嗯')],
      tools: [dice],
      memories,
      shared: true,
      relatedMemories: async () => given,
    });
    await s.round('今天读到第三章');
    // /usage 的「记忆」算上另附的几条，条数不算
    const usage = estimated(await s.conversation.contextUsage());
    const first = bodyOf(s.model.doStreamCalls[0]);
    expect(first.messages.at(-1)!.text.includes('- 群「桌游」')).toBe(given.length > 0);
    expect(usage.parts.memory).toBe(
      Math.round((first.messages.at(-1)!.chars * 120_000) / first.total),
    );
    expect(usage.memories).toBe(memories.length);
    const outcome = await s.conversation.compact({ by: alice });
    await s.round('继续');

    const [before, , next] = s.model.doStreamCalls.map(bodyOf);
    const prefix = next!.total - next!.messages[0]!.chars;
    expect(outcome).toMatchObject({
      context: { before: 120_000, after: Math.round((120_000 * prefix) / before!.total) },
    });
  });

  it('末尾另加的、估算时也给的一块：算进内置说明，压缩前后的大小照真发出去的数', async () => {
    const extraTail = '另加的一块'.repeat(40);
    const s = await setup({
      calls: [answer('好的', 120_000), answer('小明在读第三章。'), answer('嗯')],
      memories: ['回答尽量简短'],
      extraTail,
    });
    await s.round('今天读到第三章');
    const usage = estimated(await s.conversation.contextUsage());
    const first = bodyOf(s.model.doStreamCalls[0]);
    expect(usage.parts.builtin).toBe(
      Math.round(
        ((first.system.length - persona.length + extraTail.length) * 120_000) / first.total,
      ),
    );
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

  it('清空过的一段：「已被清空」那一句算内置说明，没有会话摘要', async () => {
    const s = await setup({ calls: [answer('好的', 1000), answer('嗯', 50_000)] });
    await s.round('今天读到第三章');
    expect((await s.conversation.clear({ by: alice })).result).toBe('cleared');
    await s.round('继续');

    const usage = estimated(await s.conversation.contextUsage());

    const body = bodyOf(s.model.doStreamCalls[1]);
    expect(body.system).toContain('被清空');
    const tokens = (chars: number) => Math.round((chars * 50_000) / body.total);
    expect(usage.parts.summary).toBeUndefined();
    expect(usage.parts.builtin).toBe(tokens(body.system.length - persona.length));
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

  it('记忆的开关关着：没有「记忆」一项，也不给条数；请求末尾那段关闭的说明算进内置说明', async () => {
    const s = await setup({ calls: [answer('好的', 60_000)], memories: ['回答尽量简短'] });
    s.set({ memory: false });
    await s.round('今天读到第三章');

    const usage = estimated(await s.conversation.contextUsage());

    const body = bodyOf(s.model.doStreamCalls[0]);
    const off = body.messages.at(-1)!;
    expect(off.text).toContain('记忆功能已关闭');
    const tokens = (chars: number) => Math.round((chars * 60_000) / body.total);
    expect(usage.parts.memory).toBeUndefined();
    expect(usage.parts.builtin).toBe(tokens(body.system.length - persona.length + off.chars));
    expect(usage.memories).toBeUndefined();
  });

  it('工具定义照此刻的工具清单：关掉的工具不算，比例也照此刻的清单重算', async () => {
    const s = await setup({ calls: [answer('好的', 60_000)], tools: [dice, verbose] });
    await s.round('今天读到第三章');
    const before = estimated(await s.conversation.contextUsage());

    s.set({ disabledTools: ['verbose'] });
    const after = estimated(await s.conversation.contextUsage());

    const body = bodyOf(s.model.doStreamCalls[0]);
    const both = body.toolChars;
    const diceChars = body.tools.get('dice')!;
    expect(before.parts.tools).toBe(Math.round((both * 60_000) / body.total));
    expect(after.parts.tools).toBe(
      Math.round((diceChars * 60_000) / (body.total - body.tools.get('verbose')!)),
    );
    expect(after.parts.tools!).toBeLessThan(before.parts.tools!);
  });

  it('比例取最近一条带 contextTokens 的回复；之后写进历史的消息算进现在的对话和新增消息，不改比例', async () => {
    const s = await setup({ calls: [answer('好的', 1000), answer('嗯', 90_000)] });
    await s.round('今天读到第三章');
    await s.round('第四章也读完了');
    const latest = estimated(await s.conversation.contextUsage());

    // 之后：一条没有 contextTokens 的助手消息（别处写进存储的），两条人说的话
    await s.store.add({
      id: 'a-later',
      role: 'assistant',
      metadata: { createdAt: new Date().toISOString() },
      parts: [{ type: 'text', text: '补一句' }],
    });
    await s.say('那第五章呢'.repeat(20), bob);
    await s.say('好', alice, '2026-12-08T03:00:00.000Z');
    const usage = estimated(await s.conversation.contextUsage());

    const body = bodyOf(s.model.doStreamCalls[1]);
    const tokens = (chars: number) => Math.round((chars * 90_000) / body.total);
    expect(usage.parts.persona).toBe(tokens(persona.length));
    expect(usage.parts.persona).toBe(latest.parts.persona);
    const history = await s.store.list();
    const later = history.slice(-3);
    expect(usage.parts.dialogue).toBe(
      tokens(sumOf(history.map((message) => formattedChars(message)))),
    );
    expect(usage.parts.dialogue! - latest.parts.dialogue!).toBeGreaterThanOrEqual(
      tokens(sumOf(later.map((message) => formattedChars(message)))) - 1,
    );
    expect(usage).toMatchObject({
      messages: 7,
      newMessages: 2,
      repliedAt: latest.repliedAt,
      lastMessageAt: '2026-12-08T03:00:00.000Z',
    });
  });

  it('移除了的：比例照那次回复时的样子（以前就移除的不算，后来才移除的连同回复它的内容都算），各部分照现在看得见的；那次回复自己移除了也照样拿它算', async () => {
    const s = await setup({
      calls: [answer('好的', 50_000), answer('嗯', null), answer('摘要'), answer('在')],
    });
    const dismiss = async (platformMessageId: string) => {
      // 移除和回复开始的先后按时间认（毫秒）
      await sleep(3);
      const outcome = await s.conversation.dismiss({ platformMessageId, by: bob });
      expect(outcome.result).toBe('dismissed');
      await sleep(3);
    };
    const say = (text: string, id: string, replyTo?: string) =>
      s.conversation.append({
        author: alice,
        text,
        platformMessageId: id,
        ...(replyTo
          ? { replyTo: { name: 'Bob', text: '引'.repeat(90), platformMessageId: replyTo } }
          : {}),
      });
    await say('早就移除的'.repeat(60), '11');
    await say('后来才移除的'.repeat(60), '12');
    await say('回复它的', '13', '12');
    await dismiss('11');
    await s.round('第1句');
    const [, , , , reply] = await s.conversation.messages();
    await s.conversation.recordSent(reply!.id, ['14']);
    await say('最后一条，也移除', '15');
    await dismiss('12');
    await dismiss('15');

    // 那次回复的实际请求给出比例，下一次回复的请求（去掉新的那一句）就是此刻看得见的
    const ratio = 50_000 / bodyOf(s.model.doStreamCalls[0]).total;
    const visible = await s.conversation.contextUsage();
    await dismiss('14');
    const withoutReply = await s.conversation.contextUsage();
    await s.round('第2句');
    const seen = bodyOf(s.model.doStreamCalls[1]).messages.slice(0, -1);
    expect(seen).toHaveLength(2);
    const dialogue = sumOf(seen.map(({ chars }) => chars));
    expect(estimated(withoutReply)).toMatchObject({
      parts: {
        persona: Math.round(persona.length * ratio),
        dialogue: Math.round(dialogue * ratio),
      },
      messages: 2,
      newMessages: 0,
    });
    expect(estimated(visible)).toMatchObject({
      parts: { dialogue: Math.round((dialogue + '好的'.length) * ratio) },
      messages: 3,
      newMessages: 0,
      // 预计什么时候切段：移除了的那条也算说过话
      lastMessageAt: (await s.store.list()).find((m) => m.metadata?.platformMessageId === '15')!
        .metadata!.createdAt,
    });

    // 压缩前后的大小同一个比例
    const outcome = await s.conversation.compact({ by: bob });
    await s.round('第3句');
    const next = bodyOf(s.model.doStreamCalls[3]);
    expect(outcome).toMatchObject({
      messages: 4,
      context: {
        before: 50_000,
        after: Math.round((next.total - next.messages[0]!.chars) * ratio),
      },
    });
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

  it('记忆的开关关着时不给条数；一条记忆都没有时条数是 0', async () => {
    const off = await setup({ calls: [], memories: ['回答尽量简短'] });
    off.set({ memory: false });
    await off.say('第一句');
    const usage = await off.conversation.contextUsage();
    expect(usage.kind).toBe('no-reply');
    expect(usage.memories).toBeUndefined();

    const none = await setup({ calls: [] });
    await none.say('第一句');
    expect((await none.conversation.contextUsage()).memories).toBe(0);
  });

  it('压缩以后的一段还没有消息：新增消息 0 条，没有最后一条消息的时间', async () => {
    const s = await setup({ calls: [answer('好的', 1000), answer('小明在读第三章。')] });
    await s.round('今天读到第三章');
    expect((await s.conversation.compact({ by: alice })).result).toBe('compacted');

    expect(await s.conversation.contextUsage()).toEqual({
      kind: 'no-reply',
      memories: 0,
      newMessages: 0,
      idleMs: segmentDefaults.idleMs,
    });
  });
});

describe('只读', () => {
  it('不写任何东西，不请求模型', async () => {
    const called: string[] = [];
    const s = await setup({
      calls: [answer('好的', 50_000)],
      memories: ['回答尽量简短'],
      wrap: (store) =>
        new Proxy(store, {
          get(target, key, receiver) {
            const value = Reflect.get(target, key, receiver) as unknown;
            if (typeof value !== 'function') return value;
            return (...args: unknown[]) => {
              called.push(String(key));
              return (value as (...args: unknown[]) => unknown).apply(target, args);
            };
          },
        }),
    });
    await s.round('今天读到第三章');
    const entries = await s.store.entries();
    const segments = await s.store.segments();
    const calls = await s.store.calls();
    const memories = await s.storage.listMemories(s.conversationId);
    called.length = 0;

    await s.conversation.contextUsage();
    await s.conversation.contextUsage();

    const writes = [
      'add',
      'update',
      'reserve',
      'addSegment',
      'clearSegment',
      'recordCall',
      'recordToolCall',
    ];
    expect(called.filter((name) => writes.includes(name))).toEqual([]);
    expect(await s.store.entries()).toEqual(entries);
    expect(await s.store.segments()).toEqual(segments);
    expect(await s.store.calls()).toEqual(calls);
    expect(await s.storage.listMemories(s.conversationId)).toEqual(memories);
    expect(s.model.doStreamCalls).toHaveLength(1);
  });

  it.each(['记忆', '另附的几条'])('读不到%s时抛出', async (which) => {
    let broken = false;
    const s = await setup({
      calls: [answer('好的', 50_000)],
      shared: true,
      relatedMemories: async () => {
        if (broken && which === '另附的几条') throw new Error('磁盘坏了');
        return [];
      },
      wrap: (store) =>
        new Proxy(store, {
          get(target, key, receiver) {
            if (key === 'memories' && broken && which === '记忆') {
              return () => Promise.reject(new Error('磁盘坏了'));
            }
            const value = Reflect.get(target, key, receiver) as unknown;
            return typeof value === 'function' ? value.bind(target) : value;
          },
        }),
    });
    await s.round('今天读到第三章');
    broken = true;

    await expect(s.conversation.contextUsage()).rejects.toThrow('磁盘坏了');
  });
});
