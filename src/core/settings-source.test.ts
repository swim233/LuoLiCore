import { APICallError, simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  conversationDefaults,
  createConversation,
  defineTool,
  installTools,
  segmentDefaults,
  type Conversation,
  type ConversationSettings,
  type Logger,
  type MessageChunk,
  type ToolDefinition,
} from './index.js';
import { testPrompts } from './test-prompts.js';
import { createMemoryStore } from './storage/memory.js';

// 设置来源（ADR-0016）：一次回复、一次摘要开始时取一份，这一次从头到尾用它；分段的四项用到时现取

type StreamResult = Awaited<ReturnType<MockLanguageModelV4['doStream']>>;
type StreamPart = StreamResult['stream'] extends ReadableStream<infer P> ? P : never;

const alice = { id: 'u-alice', name: 'Alice' };
const prompts = testPrompts('你是测试助手');

// 固定时区；只假冒 Date（拨它表示「过了多久」），计时器照常走
const start = '2026-10-30T06:02:00.000Z';
let originalTz: string | undefined;
beforeAll(() => {
  originalTz = process.env.TZ;
  process.env.TZ = 'Asia/Shanghai';
});
afterAll(() => {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(start) });
});
const opened: Conversation[] = [];
afterEach(async () => {
  for (const conversation of opened.splice(0)) await conversation.close();
  vi.useRealTimers();
});

const advance = (ms: number) => vi.setSystemTime(Date.now() + ms);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check: () => boolean | Promise<boolean>, timeoutMs = 2000): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (!(await check())) {
    if (performance.now() > deadline) throw new Error('等待超时');
    await sleep(5);
  }
}

// ---- 模型的输出 ----

const usageOf = (input: number) => ({
  inputTokens: { total: input, noCache: input, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
});

function finish(reason: 'stop' | 'tool-calls', input = 1): StreamPart {
  return {
    type: 'finish',
    finishReason: { unified: reason, raw: undefined },
    usage: usageOf(input),
  };
}

const text = (value: string): StreamPart[] => [
  { type: 'text-start', id: 't' },
  { type: 'text-delta', id: 't', delta: value },
  { type: 'text-end', id: 't' },
];

function call(toolName: string, id: string): StreamPart[] {
  return [
    { type: 'tool-input-start', id, toolName },
    { type: 'tool-input-delta', id, delta: '{}' },
    { type: 'tool-input-end', id },
    { type: 'tool-call', toolCallId: id, toolName, input: '{}' },
  ];
}

/** 一直调工具的模型：收尾步（toolChoice 为 none）时回答「收尾」，否则调 toolName */
function toolLover(toolName: string): MockLanguageModelV4 {
  let calls = 0;
  return new MockLanguageModelV4({
    doStream: async ({ toolChoice }) => ({
      stream: simulateReadableStream({
        chunks:
          toolChoice?.type === 'none'
            ? [...text('收尾'), finish('stop')]
            : [...call(toolName, `call-${++calls}`), finish('tool-calls')],
      }),
    }),
  });
}

/** 先调一次 toolName、再回答「好」的模型，每次回复都这样 */
function callsOnce(toolName: string): MockLanguageModelV4 {
  let calls = 0;
  return new MockLanguageModelV4({
    doStream: async ({ prompt }) => {
      const last = prompt.at(-1);
      const afterTool = last?.role === 'tool';
      return {
        stream: simulateReadableStream({
          chunks: afterTool
            ? [...text('好'), finish('stop')]
            : [...call(toolName, `call-${++calls}`), finish('tool-calls')],
        }),
      };
    },
  });
}

/** 回答 replies[i]（第 i 次请求）；input 是这次请求报的输入 token。没有更多时回答「好」 */
function answering(...replies: Array<string | { text: string; input: number }>) {
  let index = 0;
  return new MockLanguageModelV4({
    doStream: async () => {
      const next = replies[index++] ?? '好';
      const { text: value, input } = typeof next === 'string' ? { text: next, input: 1 } : next;
      return {
        stream: simulateReadableStream({ chunks: [...text(value), finish('stop', input)] }),
      };
    },
  });
}

/** 叫 modelId 的模型，每次都回答 value */
function fixedReply(modelId: string, value: string): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    modelId,
    doStream: async () => ({
      stream: simulateReadableStream({ chunks: [...text(value), finish('stop')] }),
    }),
  });
}

/** 请求发出后一直挂着（或先给出 parts），直到被中止 */
function hangingModel(parts: StreamPart[] = []): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    doStream: async ({ abortSignal }) => ({
      stream: new ReadableStream<StreamPart>({
        start(controller) {
          for (const part of parts) controller.enqueue(part);
          abortSignal?.addEventListener(
            'abort',
            () => controller.error(new DOMException('This operation was aborted', 'AbortError')),
            { once: true },
          );
        },
      }),
    }),
  });
}

/** 可重试的 503；retry-after-ms 为 0，SDK 重试时不等待 */
function overloaded(): APICallError {
  return new APICallError({
    message: 'HTTP 503',
    url: 'http://mock.test/v1/chat/completions',
    requestBodyValues: {},
    statusCode: 503,
    responseHeaders: { 'retry-after-ms': '0' },
    isRetryable: true,
  });
}

async function readAll(stream: ReadableStream<MessageChunk>): Promise<MessageChunk[]> {
  const chunks: MessageChunk[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  return chunks;
}

type LogEntry = { level: string; msg: string; fields: Record<string, unknown> };

function recordingLogger(): { logger: Logger; entries: LogEntry[] } {
  const entries: LogEntry[] = [];
  const record = (level: string) => (fields: object, msg: string) =>
    entries.push({ level, msg, fields: fields as Record<string, unknown> });
  return {
    logger: { info: record('info'), warn: record('warn'), error: record('error') },
    entries,
  };
}

// ---- 一个测试里能改的设置来源 ----

/** 设置的初值：和核心的默认值相同，模型由测试给 */
function settingsWith(
  model: MockLanguageModelV4,
  changes: Partial<Omit<ConversationSettings, 'timeouts' | 'segments'>> & {
    timeouts?: Partial<ConversationSettings['timeouts']>;
    segments?: Partial<ConversationSettings['segments']>;
  } = {},
): ConversationSettings {
  return {
    model,
    maxRetries: changes.maxRetries ?? conversationDefaults.maxRetries,
    maxSteps: changes.maxSteps ?? conversationDefaults.maxSteps,
    toolHistoryChars: changes.toolHistoryChars ?? conversationDefaults.toolHistoryChars,
    timeouts: {
      firstChunkMs: conversationDefaults.firstChunkMs,
      chunkMs: conversationDefaults.chunkMs,
      replyMs: conversationDefaults.replyMs,
      toolMs: conversationDefaults.toolMs,
      ...changes.timeouts,
    },
    segments: { ...segmentDefaults, ...changes.segments },
    memory: changes.memory ?? conversationDefaults.memory,
    disabledTools: changes.disabledTools ?? [],
    curateTools: changes.curateTools ?? [],
    ...(changes.tools ? { tools: changes.tools } : {}),
  };
}

function setup({
  settings,
  definitions = [],
  store = createMemoryStore(),
}: {
  settings: ConversationSettings;
  /** 创建时给的工具；给函数时创建时给的是取值函数，每次取此刻它给的 */
  definitions?: ToolDefinition[] | (() => ToolDefinition[]);
  store?: ReturnType<typeof createMemoryStore>;
}) {
  const { logger, entries } = recordingLogger();
  // 来源每次给出 source.current 此刻的样子；测试改它就是「改设置」。failNext 时下一次读抛错
  const source = { current: settings, reads: 0, failNext: false };
  const conversation = createConversation({
    settings: () => {
      source.reads++;
      if (source.failNext) {
        source.failNext = false;
        throw new Error('读不到设置');
      }
      return source.current;
    },
    prompts,
    store,
    logger,
    conversationId: 'c1',
    tools:
      typeof definitions === 'function'
        ? () => installTools(definitions(), {}).tools
        : installTools(definitions, {}).tools,
  });
  opened.push(conversation);
  const change = (changes: Parameters<typeof settingsWith>[1]) => {
    const { model, ...rest } = source.current;
    source.current = settingsWith(model as MockLanguageModelV4, {
      ...rest,
      ...changes,
      timeouts: { ...rest.timeouts, ...changes?.timeouts },
      segments: { ...rest.segments, ...changes?.segments },
    });
  };
  const round = async (userText: string) => {
    await conversation.append({ author: alice, text: userText });
    return readAll(conversation.reply());
  };
  return { conversation, store, entries, source, change, round };
}

const noop = (name: string, execute: () => unknown = () => 'ok') =>
  defineTool({ name, description: name, input: z.object({}), execute });

const errorTextOf = (chunks: MessageChunk[]) => {
  const last = chunks.at(-1);
  return last?.type === 'error' ? last.errorText : undefined;
};

/** 第 index 次请求里各工具结果交给模型的内容，按 toolCallId */
function toolResultsOf(model: MockLanguageModelV4, index: number): Record<string, unknown> {
  return Object.fromEntries(
    (model.doStreamCalls[index]?.prompt ?? []).flatMap((message) =>
      message.role === 'tool'
        ? message.content.flatMap((part) =>
            part.type === 'tool-result' ? [[part.toolCallId, part.output]] : [],
          )
        : [],
    ),
  );
}

describe('回复：开始时取一份设置，这次回复从头到尾用它', () => {
  it('最多步数：两次回复之间改小，下一次回复按新的步数收尾', async () => {
    const model = toolLover('ping');
    const { change, round } = setup({
      settings: settingsWith(model, { maxSteps: 3 }),
      definitions: [noop('ping')],
    });

    await round('一');
    expect(model.doStreamCalls.map((c) => c.toolChoice?.type)).toEqual(['auto', 'auto', 'none']);

    change({ maxSteps: 2 });
    await round('二');
    expect(model.doStreamCalls.slice(3).map((c) => c.toolChoice?.type)).toEqual(['auto', 'none']);
  });

  it('回复进行中改了，这一次不变：工具执行期间把最多步数改小，仍照原来的步数走完；下一次才按新的', async () => {
    const model = toolLover('shrink');
    const source: ReturnType<typeof setup> = setup({
      settings: settingsWith(model, { maxSteps: 4 }),
      definitions: [
        noop('shrink', () => {
          source.change({ maxSteps: 2 });
          return 'ok';
        }),
      ],
    });

    await source.round('一');
    expect(model.doStreamCalls).toHaveLength(4);
    expect(model.doStreamCalls.at(-1)?.toolChoice?.type).toBe('none');

    await source.round('二');
    expect(model.doStreamCalls.slice(4).map((c) => c.toolChoice?.type)).toEqual(['auto', 'none']);
  });

  it('重试次数：改成 0 以后下一次回复只请求一次', async () => {
    const model = new MockLanguageModelV4({
      doStream: async () => {
        throw overloaded();
      },
    });
    const { change, round } = setup({ settings: settingsWith(model, { maxRetries: 2 }) });

    await round('一');
    expect(model.doStreamCalls).toHaveLength(3);

    change({ maxRetries: 0 });
    await round('二');
    expect(model.doStreamCalls).toHaveLength(4);
  });

  it('首段超时、段间超时：下一次回复按新的时限，说明里的秒数也是新的', async () => {
    const silent = hangingModel();
    const first = setup({
      settings: settingsWith(silent, { maxRetries: 0, timeouts: { firstChunkMs: 50 } }),
    });
    expect(errorTextOf(await first.round('一'))).toBe(
      '等待模型输出超时：0.05 秒内没有收到第一段输出',
    );
    first.change({ timeouts: { firstChunkMs: 80 } });
    expect(errorTextOf(await first.round('二'))).toBe(
      '等待模型输出超时：0.08 秒内没有收到第一段输出',
    );

    const stalls = hangingModel(text('半截').slice(0, -1));
    const second = setup({
      settings: settingsWith(stalls, { maxRetries: 0, timeouts: { chunkMs: 50 } }),
    });
    expect(errorTextOf(await second.round('一'))).toBe(
      '等待模型输出超时：两段输出之间超过 0.05 秒',
    );
    second.change({ timeouts: { chunkMs: 70 } });
    expect(errorTextOf(await second.round('二'))).toBe(
      '等待模型输出超时：两段输出之间超过 0.07 秒',
    );
  });

  it('回复时限：改小以后，下一次回复在超过时限的那一步收尾', async () => {
    const model = callsOnce('slow');
    const { change, round } = setup({
      settings: settingsWith(model, { timeouts: { replyMs: 5000 } }),
      definitions: [
        noop('slow', () => {
          advance(2000);
          return 'done';
        }),
      ],
    });

    await round('一');
    expect(model.doStreamCalls.map((c) => c.toolChoice?.type)).toEqual(['auto', 'auto']);

    change({ timeouts: { replyMs: 1000 } });
    await round('二');
    expect(model.doStreamCalls.slice(2).map((c) => c.toolChoice?.type)).toEqual(['auto', 'none']);
  });

  it('工具的默认时限：下一次回复按新的时限', async () => {
    const model = callsOnce('stuck');
    const { change, round } = setup({
      settings: settingsWith(model, { timeouts: { toolMs: 30 } }),
      definitions: [noop('stuck', () => new Promise<never>(() => {}))],
    });

    await round('一');
    expect(toolResultsOf(model, 1)).toEqual({
      'call-1': { type: 'error-text', value: '工具执行超时（0.03 秒）' },
    });

    change({ timeouts: { toolMs: 60 } });
    await round('二');
    expect(Object.values(toolResultsOf(model, 3)).at(-1)).toEqual({
      type: 'error-text',
      value: '工具执行超时（0.06 秒）',
    });
  });

  it('工具结果的保留长度：下一次请求里历史的工具结果按新的长度截短', async () => {
    const model = callsOnce('letters');
    const { change, round } = setup({
      settings: settingsWith(model, { toolHistoryChars: 12 }),
      definitions: [noop('letters', () => 'abcdefghijklmn')],
    });

    await round('一');
    // 当次回复里模型看到完整结果
    expect(toolResultsOf(model, 1)).toEqual({
      'call-1': { type: 'text', value: 'abcdefghijklmn' },
    });

    await round('二');
    expect(toolResultsOf(model, 2)['call-1']).toEqual({
      type: 'text',
      value: 'abcdefghijkl…（已截短，原文 14 字符）',
    });

    change({ toolHistoryChars: 5 });
    await round('三');
    expect(toolResultsOf(model, 4)['call-1']).toEqual({
      type: 'text',
      value: 'abcde…（已截短，原文 14 字符）',
    });
  });

  it('模型对象也经来源给：换了以后下一次回复请求新的模型，日志和模型调用表里是新的模型', async () => {
    const first = fixedReply('model-a', '甲');
    const second = fixedReply('model-b', '乙');
    const { source, store, entries, round } = setup({ settings: settingsWith(first) });

    await round('一');
    source.current = { ...source.current, model: second };
    await round('二');

    expect([first.doStreamCalls.length, second.doStreamCalls.length]).toEqual([1, 1]);
    expect((await store.calls()).map((row) => row.model)).toEqual(['model-a', 'model-b']);
    expect(
      entries.filter((entry) => entry.msg === 'reply.end').map((entry) => entry.fields.modelId),
    ).toEqual(['model-a', 'model-b']);
  });

  it('设置在 reply() 返回之前同步地取；来源抛错时 reply() 抛出，之后照常回复', async () => {
    const model = answering('好');
    const { conversation, source } = setup({ settings: settingsWith(model) });
    await conversation.append({ author: alice, text: '一' });

    const before = source.reads;
    const stream = conversation.reply();
    expect(source.reads).toBe(before + 1);
    await readAll(stream);

    source.failNext = true;
    expect(() => conversation.reply()).toThrow('读不到设置');
    await readAll(conversation.reply());
    expect(model.doStreamCalls).toHaveLength(2);
  });
});

describe('这次回复不给的工具（disabledTools）', () => {
  /** 每次请求：带着 toolName 而且最后一条不是工具结果时调它，否则回答「好」 */
  function callsWhenOffered(toolName: string): MockLanguageModelV4 {
    let calls = 0;
    return new MockLanguageModelV4({
      doStream: async ({ prompt, tools }) => {
        const offered = (tools ?? []).some((tool) => tool.name === toolName);
        return {
          stream: simulateReadableStream({
            chunks:
              offered && prompt.at(-1)?.role !== 'tool'
                ? [...call(toolName, `call-${++calls}`), finish('tool-calls')]
                : [...text('好'), finish('stop')],
          }),
        };
      },
    });
  }
  const namesOf = (model: MockLanguageModelV4, index: number) =>
    model.doStreamCalls[index]?.tools?.map((tool) => tool.name);

  it('按名字去掉，其余照原来的次序、定义逐字不变；不认识的名字不起作用；全去掉时请求里没有工具定义', async () => {
    const model = answering();
    const { change, round } = setup({
      settings: settingsWith(model),
      definitions: [noop('alpha'), noop('beta'), noop('gamma')],
    });

    await round('一');
    change({ disabledTools: ['beta', 'nonexistent'] });
    await round('二');
    change({ disabledTools: ['alpha', 'beta', 'gamma'] });
    await round('三');
    change({ disabledTools: [] });
    await round('四');

    const all = model.doStreamCalls[0]!.tools!;
    expect(namesOf(model, 0)).toEqual(['alpha', 'beta', 'gamma']);
    expect(model.doStreamCalls[1]!.tools).toEqual([all[0], all[2]]);
    expect(model.doStreamCalls[2]!.tools).toBeUndefined();
    expect(model.doStreamCalls[2]!.toolChoice).toEqual({ type: 'auto' });
    expect(model.doStreamCalls[3]!.tools).toEqual(all);
  });

  it('回复进行中改了，这一次后面的步仍有；下一次才去掉', async () => {
    const model = callsWhenOffered('switch_off');
    const source: ReturnType<typeof setup> = setup({
      settings: settingsWith(model),
      definitions: [
        noop('switch_off', () => {
          source.change({ disabledTools: ['switch_off'] });
          return 'ok';
        }),
      ],
    });

    await source.round('一');
    expect([namesOf(model, 0), namesOf(model, 1)]).toEqual([['switch_off'], ['switch_off']]);

    await source.round('二');
    expect(model.doStreamCalls).toHaveLength(3);
    expect(model.doStreamCalls[2]!.tools).toBeUndefined();
  });

  it('历史里以前对它的调用照旧按工具的声明呈现，回复照常完成', async () => {
    const model = callsWhenOffered('secret');
    const secret = defineTool({
      name: 'secret',
      description: 'secret',
      input: z.object({}),
      history: () => '按声明呈现',
      execute: () => '原来的结果',
    });
    const { change, round } = setup({ settings: settingsWith(model), definitions: [secret] });

    await round('一');
    change({ disabledTools: ['secret'] });
    const chunks = await round('二');

    expect(errorTextOf(chunks)).toBeUndefined();
    expect(model.doStreamCalls[2]!.tools).toBeUndefined();
    expect(toolResultsOf(model, 2)).toEqual({
      'call-1': { type: 'text', value: '按声明呈现' },
    });
  });

  it('摘要请求同样去掉（前缀与回复一致）', async () => {
    const model = answering('回答', '摘要');
    const { conversation, change, round } = setup({
      settings: settingsWith(model),
      definitions: [noop('alpha'), noop('beta')],
    });

    await round('一');
    change({ disabledTools: ['alpha'] });
    expect((await conversation.compact({ by: { name: 'Alice' } })).result).toBe('compacted');

    expect(namesOf(model, 1)).toEqual(['beta']);
    expect(model.doStreamCalls[1]!.toolChoice).toEqual({ type: 'auto' });
  });
});

describe('这次的工具清单（tools）', () => {
  /** 每次请求：带着 toolName 而且最后一条不是工具结果时调它，否则回答「好」 */
  function callsWhenOffered(toolName: string): MockLanguageModelV4 {
    let calls = 0;
    return new MockLanguageModelV4({
      doStream: async ({ prompt, tools }) => {
        const offered = (tools ?? []).some((tool) => tool.name === toolName);
        return {
          stream: simulateReadableStream({
            chunks:
              offered && prompt.at(-1)?.role !== 'tool'
                ? [...call(toolName, `call-${++calls}`), finish('tool-calls')]
                : [...text('好'), finish('stop')],
          }),
        };
      },
    });
  }
  const namesOf = (model: MockLanguageModelV4, index: number) =>
    model.doStreamCalls[index]?.tools?.map((tool) => tool.name);
  const listOf = (...definitions: ToolDefinition[]) => installTools(definitions, {}).tools;

  it('给了时发给模型的是它（再去掉 disabledTools），创建时的不发', async () => {
    const model = answering();
    const { change, round } = setup({
      settings: settingsWith(model, { tools: listOf(noop('beta'), noop('gamma')) }),
      definitions: [noop('alpha')],
    });

    await round('一');
    change({ disabledTools: ['gamma'] });
    await round('二');
    change({ tools: listOf(), disabledTools: [] });
    await round('三');

    expect(namesOf(model, 0)).toEqual(['beta', 'gamma']);
    expect(namesOf(model, 1)).toEqual(['beta']);
    expect(model.doStreamCalls[2]!.tools).toBeUndefined();
  });

  it('不给时照旧用创建时的', async () => {
    const model = answering();
    const { round } = setup({ settings: settingsWith(model), definitions: [noop('alpha')] });

    await round('一');
    expect(namesOf(model, 0)).toEqual(['alpha']);
  });

  it('清单里的工具照常执行，拿到的是清单里的那一个', async () => {
    const model = callsWhenOffered('ping');
    const executed: string[] = [];
    const { round } = setup({
      settings: settingsWith(model, {
        tools: listOf(noop('ping', () => (executed.push('清单里的'), 'ok'))),
      }),
      definitions: [noop('ping', () => (executed.push('创建时的'), 'ok'))],
    });

    await round('一');
    expect(executed).toEqual(['清单里的']);
  });

  it('回复进行中换了清单，这一次后面的步仍用开始时的；下一次用新的', async () => {
    const model = callsWhenOffered('swap');
    const source: ReturnType<typeof setup> = setup({
      settings: settingsWith(model, {
        tools: listOf(
          noop('swap', () => {
            source.change({ tools: listOf(noop('other')) });
            return 'ok';
          }),
        ),
      }),
    });

    await source.round('一');
    expect([namesOf(model, 0), namesOf(model, 1)]).toEqual([['swap'], ['swap']]);

    await source.round('二');
    expect(namesOf(model, 2)).toEqual(['other']);
  });

  it('历史里以前的调用：这次清单里没有的工具照创建时的声明呈现；创建时没有、清单里有的照清单里的声明；同名的以清单里的为准', async () => {
    const model = new MockLanguageModelV4({
      doStream: async ({ prompt, tools }) => {
        const names = (tools ?? []).map((tool) => tool.name);
        const fresh = prompt.at(-1)?.role !== 'tool';
        // 第一次回复：三个工具各调一次；以后只回答
        const first = fresh && names.includes('gone');
        return {
          stream: simulateReadableStream({
            chunks: first
              ? [
                  ...call('gone', 'call-gone'),
                  ...call('added', 'call-added'),
                  ...call('both', 'call-both'),
                  finish('tool-calls'),
                ]
              : [...text('好'), finish('stop')],
          }),
        };
      },
    });
    const declared = (name: string, history: () => string) =>
      defineTool({ name, description: name, input: z.object({}), history, execute: () => '原文' });
    const { change, round } = setup({
      settings: settingsWith(model, {
        tools: listOf(
          declared('gone', () => '创建时的声明'),
          declared('added', () => '清单里的声明'),
          declared('both', () => '清单里的声明'),
        ),
      }),
      definitions: [declared('gone', () => '创建时的声明'), declared('both', () => '创建时的声明')],
    });

    await round('一');
    // 第二次回复的清单里只剩 added、both
    change({
      tools: listOf(
        declared('added', () => '清单里的声明'),
        declared('both', () => '清单里的声明'),
      ),
    });
    const chunks = await round('二');

    expect(errorTextOf(chunks)).toBeUndefined();
    const last = model.doStreamCalls.length - 1;
    expect(namesOf(model, last)).toEqual(['added', 'both']);
    expect(toolResultsOf(model, last)).toEqual({
      'call-gone': { type: 'text', value: '创建时的声明' },
      'call-added': { type: 'text', value: '清单里的声明' },
      'call-both': { type: 'text', value: '清单里的声明' },
    });
  });

  it('创建时给的工具是取值函数（ADR-0030）：每次回复开始时取此刻的，历史里以前的调用照它呈现；同一次回复里只取一次', async () => {
    const model = new MockLanguageModelV4({
      doStream: async ({ prompt, tools }) => {
        const names = (tools ?? []).map((tool) => tool.name);
        const fresh = prompt.at(-1)?.role !== 'tool';
        const first = fresh && names.includes('gone');
        return {
          stream: simulateReadableStream({
            chunks: first
              ? [...call('gone', 'call-gone'), finish('tool-calls')]
              : [...text('好'), finish('stop')],
          }),
        };
      },
    });
    const declared = (name: string, history: () => string) =>
      defineTool({ name, description: name, input: z.object({}), history, execute: () => '原文' });
    // 取值函数此刻给的：插件卸载了，gone 换成了另一份声明（这次运行里见过的工具）
    const seen = { current: [declared('gone', () => '起初的声明')], reads: 0 };
    const { change, round } = setup({
      settings: settingsWith(model, { tools: listOf(declared('gone', () => '起初的声明')) }),
      definitions: () => {
        seen.reads++;
        return seen.current;
      },
    });

    await round('一');
    const readsAfterFirst = seen.reads;
    seen.current = [declared('gone', () => '后来的声明')];
    change({ tools: listOf(noop('other')) });
    const chunks = await round('二');

    expect(errorTextOf(chunks)).toBeUndefined();
    const last = model.doStreamCalls.length - 1;
    expect(toolResultsOf(model, last)).toEqual({
      'call-gone': { type: 'text', value: '后来的声明' },
    });
    // 第一次回复（两步）只取了一次，第二次回复又取一次
    expect(readsAfterFirst).toBe(1);
    expect(seen.reads).toBe(2);
  });

  it('摘要请求用开始时取到的清单，和同一时刻的回复相同', async () => {
    const model = answering('回答', '摘要');
    const { conversation, change, round } = setup({
      settings: settingsWith(model, { tools: listOf(noop('alpha')) }),
      definitions: [noop('created')],
    });

    await round('一');
    change({ tools: listOf(noop('beta'), noop('gamma')) });
    expect((await conversation.compact({ by: { name: 'Alice' } })).result).toBe('compacted');

    expect(namesOf(model, 0)).toEqual(['alpha']);
    expect(namesOf(model, 1)).toEqual(['beta', 'gamma']);
    expect(model.doStreamCalls[1]!.toolChoice).toEqual({ type: 'auto' });
  });
});

describe('摘要：开始时取一份设置', () => {
  it('摘要进行中换了模型，这一次仍用开始时的；下一次摘要用新的', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const first = new MockLanguageModelV4({
      modelId: 'model-a',
      doStream: async () => {
        await gate;
        return {
          stream: simulateReadableStream({ chunks: [...text('摘要甲'), finish('stop')] }),
        };
      },
    });
    const second = fixedReply('model-b', '摘要乙');
    const { conversation, source, store } = setup({ settings: settingsWith(first) });
    await conversation.append({ author: alice, text: '一' });

    const compacted = conversation.compact({ by: { name: 'Alice' } });
    await until(() => first.doStreamCalls.length === 1);
    source.current = { ...source.current, model: second };
    release();
    expect((await compacted).result).toBe('compacted');
    expect(second.doStreamCalls).toHaveLength(0);
    expect((await store.currentSegment()).priorSummary).toBe('摘要甲');

    await conversation.append({ author: alice, text: '二' });
    expect((await conversation.compact({ by: { name: 'Alice' } })).result).toBe('compacted');
    expect(second.doStreamCalls).toHaveLength(1);
    expect((await store.calls()).map((row) => row.model)).toEqual(['model-a', 'model-b']);
  });

  it('summary.* 日志里的模型 id 和这次摘要实际用的一致：切段器先读到旧的、摘要开始时已换成新的', async () => {
    const first = fixedReply('model-a', '摘要甲');
    const second = fixedReply('model-b', '摘要乙');
    const { conversation, source, store, entries } = setup({ settings: settingsWith(first) });
    await conversation.append({ author: alice, text: '一' });

    // 从这里起只有第一次读到 model-a（切段器开始时取日志字段），之后都是 model-b（摘要开始时取设置）
    const before = source.current;
    const after = { ...before, model: second };
    let reads = 0;
    Object.defineProperty(source, 'current', { get: () => (reads++ === 0 ? before : after) });
    expect((await conversation.compact({ by: { name: 'Alice' } })).result).toBe('compacted');

    expect([first.doStreamCalls.length, second.doStreamCalls.length]).toEqual([0, 1]);
    expect((await store.calls()).map((row) => row.model)).toEqual(['model-b']);
    const summaryLogs = entries.filter((entry) => entry.msg.startsWith('summary.'));
    expect(summaryLogs.map((entry) => [entry.msg, entry.fields.modelId])).toEqual([
      ['summary.end', 'model-b'],
    ]);
  });
});

describe('分段的四项：用到时现取', () => {
  it('空闲切段改大：已经排好的检查到时按新值核对，没到就接着等剩下的', async () => {
    const model = answering('好的', '摘要');
    const { change, round, store } = setup({
      settings: settingsWith(model, { segments: { idleMs: 30 } }),
    });
    await round('早上好');
    change({ segments: { idleMs: 200 } });

    // 原来排的检查（30 毫秒后）到时：才空闲了 150 毫秒，不到 200，不切
    advance(150);
    await sleep(80);
    expect((await store.currentSegment()).startReason).toBe('first');

    // 接着等剩下的 50 毫秒：到时已空闲 250 毫秒，切段
    advance(100);
    await until(async () => (await store.currentSegment()).startReason === 'idle');
  });

  it('空闲切段改小：这一次仍在原来排的时刻才看', async () => {
    const model = answering('好的', '摘要');
    const { change, round, store } = setup({
      settings: settingsWith(model, { segments: { idleMs: 300 } }),
    });
    await round('早上好');
    change({ segments: { idleMs: 30 } });
    advance(60_000);

    await sleep(100);
    expect((await store.currentSegment()).startReason).toBe('first');
    await until(async () => (await store.currentSegment()).startReason === 'idle');
  });

  it('压缩阈值、保留的消息数、摘要长度上限：都按用到那一刻的值', async () => {
    const model = answering(
      { text: '答1', input: 150 },
      { text: '答2', input: 150 },
      { text: '答3', input: 150 },
      { text: '答4', input: 150 },
      '压缩后的摘要',
    );
    const { change, round, store, entries } = setup({
      settings: settingsWith(model, { segments: { compressTokens: 1000, keepMessages: 20 } }),
    });

    // 输入 150 没超过 1000：不压缩
    await round('第1句');
    advance(3 * 60_000);
    await round('第2句');
    await sleep(30);
    expect(model.doStreamCalls).toHaveLength(2);

    // 阈值改成 100：第三轮之后要压缩，但保留 20 条时没有可摘要的，跳过并记下当时的保留数
    change({ segments: { compressTokens: 100 } });
    advance(3 * 60_000);
    await round('第3句');
    await until(() => entries.some((entry) => entry.msg === 'summary.skipped'));
    expect(entries.find((entry) => entry.msg === 'summary.skipped')?.fields).toMatchObject({
      keepMessages: 20,
    });

    // 保留改成 2、上限改成 321：下一次压缩从第 3 轮的用户消息开始新段，摘要指令里是 321 字
    change({ segments: { keepMessages: 2, summaryMaxChars: 321 } });
    advance(3 * 60_000);
    await round('第4句');
    await until(async () => (await store.currentSegment()).startReason === 'compress');
    expect((await store.currentSegment()).startSeq).toBe(7);
    const instruction = model.doStreamCalls.at(-1)?.prompt.at(-1);
    expect(JSON.stringify(instruction)).toContain('总长度不超过 321 字');
  });
});
