import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  createConversation,
  defineTool,
  installTools,
  type Conversation,
  type ModelSource,
  type NewFile,
  type ReplyOptions,
  type SegmentOptions,
} from './index.js';
import { createMemoryStore } from './storage/memory.js';
import {
  advance,
  answer,
  calls,
  contentFiltered,
  filteredInStream,
  finish,
  fixedSettings,
  gate,
  httpError,
  logsOf,
  promptOf,
  readAll,
  recordingLogger,
  sleep,
  textParts,
  toolCall,
  until,
  usage,
  type CallOptions,
  type StreamPart,
} from './test-kit.js';
import { summaryInstruction, testPrompts, wholeSegmentScope } from './test-prompts.js';

// 连着几次回复被一家来源按内容过滤拒收：把它排到后面，写完回复以后不用它、把上下文压缩掉。另选了它的别的模型的、设置里的先后，
// 见 src/server/settings/source-pauses.test.ts

const alice = { id: 'u-alice', name: 'Alice' };
const opened: Conversation[] = [];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-30T06:02:00.000Z') });
});
afterEach(async () => {
  for (const conversation of opened.splice(0)) await conversation.close();
  vi.useRealTimers();
});

type Answer = StreamPart[] | Error;
type Respond = (request: CallOptions) => Answer | Promise<Answer>;
/** 一家来源。回复、摘要各照此刻的 reply、summary 回，用例里随时换 */
type Source = ModelSource & { model: MockLanguageModelV4; reply: Respond; summary: Respond };

/** 拒收：开始返回以后在流里报错，和日志里多数一样 */
const refuses: Respond = () => [...textParts('半截'), filteredInStream];
const says =
  (text: string, input = 1): Respond =>
  () =>
    answer(text, usage({ input }));
/** 一张 PNG 的开头，n 不同就是不同的图 */
const imageOf = (n: number): NewFile => ({
  data: Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, n]),
  mediaType: 'image/png',
});
const hasImage = ({ prompt }: CallOptions) => JSON.stringify(prompt).includes('"type":"file"');
const isSummary = ({ prompt }: CallOptions) => JSON.stringify(prompt.at(-1)).includes('写一份摘要');

/** 几家来源 a、b、c……，设置里的先后就是这个次序；asked 依次记下谁收到了什么请求 */
function setup(
  letters = 'ab',
  {
    segments,
    store = createMemoryStore(),
  }: { segments?: SegmentOptions; store?: ReturnType<typeof createMemoryStore> } = {},
) {
  const asked: string[] = [];
  // 有几个请求停在用例的开关上
  let held = 0;
  const sources = [...letters].map((id, order): Source => {
    const source: Source = {
      id,
      name: `来源${id}`,
      order,
      reply: says(`${id}答`),
      summary: says(`${id}写的摘要`),
      model: new MockLanguageModelV4({
        modelId: `model-${id}`,
        doStream: async (request) => {
          const summary = isSummary(request);
          asked.push(`${id} ${summary ? '摘要' : '回复'}`);
          const answering = (summary ? source.summary : source.reply)(request);
          if (answering instanceof Promise) held++;
          const reply = await answering;
          if (answering instanceof Promise) held--;
          if (reply instanceof Error) throw reply;
          return { stream: simulateReadableStream({ chunks: reply }) };
        },
      }),
    };
    return source;
  });
  const [first, ...rest] = sources;
  const { logger, entries } = recordingLogger();
  const ring = defineTool({
    name: 'ring',
    description: '摇铃',
    input: z.object({}),
    execute: () => Promise.resolve('响了'),
  });
  const settings = fixedSettings({ model: first!.model, maxRetries: 0, segments });
  const conversation = createConversation({
    // 暂停着的挪到后面，同核心服务
    settings: () => {
      const [head, ...tail] = [
        ...sources.filter(({ paused }) => !paused),
        ...sources.filter(({ paused }) => paused),
      ];
      return { ...settings(), sources: { sources: [head!, ...tail] } };
    },
    prompts: testPrompts('你是测试助手'),
    store,
    conversationId: 'c1',
    logger,
    tools: installTools([ring], {}).tools,
  });
  opened.push(conversation);
  /** 记下一句；第 n 句在平台上的 id 是「pn」 */
  const append = async (text?: string, files: NewFile[] = []) => {
    const n = (await store.list()).filter(({ role }) => role === 'user').length + 1;
    const platformMessageId = `p${n}`;
    await conversation.append({
      author: alice,
      text: text ?? `第${n}句`,
      files,
      platformMessageId,
    });
  };
  const reply = async (options?: ReplyOptions) => readAll(conversation.reply(options));
  const round = async (text?: string) => {
    await append(text);
    return reply();
  };
  const summariesDone = () =>
    entries.filter(({ msg }) => /^summary\.(end|failed|aborted)$/.test(msg)).length;
  return {
    first: first!,
    second: rest[0]!,
    sources,
    conversation,
    store,
    entries,
    append,
    reply,
    /** 说一句、读完一次回复 */
    round,
    /**
     * 做一件事（默认是说一句、读完一次回复；给文字时说的是它），这期间收到的请求正好是这几个。后台的摘要晚一点才到，等它
     * 写完；停在开关上的不等
     */
    asks: async (expected: readonly string[], act?: string | (() => unknown)) => {
      const done = summariesDone();
      const summarizes = expected.some((request) => request.endsWith('摘要'));
      asked.length = 0;
      await (typeof act === 'function' ? act() : round(act));
      await until(
        () =>
          asked.length >= expected.length && (!summarizes || held > 0 || summariesDone() > done),
      ).catch(() => {});
      // 不该有的也等它一下
      await sleep(20);
      expect(asked).toEqual(expected);
    },
    held: () => held,
    reasons: async () => (await store.segments()).map(({ startReason }) => startReason),
  };
}

const switched = ['a 回复', 'b 回复'];
const compressed = [...switched, 'b 摘要'];

describe('数拒收', () => {
  it('拒收一次只换来源，不压缩，下一次仍先试它；它说完了就从零数起', async () => {
    const { first, asks, reasons } = setup();
    first.reply = refuses;
    await asks(switched);
    first.reply = says('a答');
    await asks(['a 回复']);
    first.reply = refuses;
    await asks(switched);
    first.reply = says('a答');
    await asks(['a 回复']);
    expect(await reasons()).toEqual(['first']);
  });

  it('两次中间没有试它、它因为别的原因失败、移除没有移掉东西，都仍算连着', async () => {
    const { first, conversation, asks } = setup();
    // 前一步收下了、后一步才拒收的也是拒收
    first.reply = ({ prompt }) =>
      prompt.at(-1)!.role === 'tool' ? contentFiltered() : calls(toolCall('ring'));
    await asks(['a 回复', ...switched]);
    first.paused = true;
    await asks(['b 回复']);
    first.paused = false;
    first.reply = () => httpError(401);
    await asks(switched);
    await conversation.dismiss({ platformMessageId: '没有这一条', by: alice });
    // 没有报错、以内容过滤结束的也是拒收
    first.reply = () => [...textParts('半截'), finish('content-filter')];
    await asks(compressed);
  });

  it.each<[string, (t: ReturnType<typeof setup>) => unknown]>([
    ['/clear', ({ conversation }) => conversation.clear({ by: alice })],
    ['/compact', ({ conversation }) => conversation.compact({ by: alice })],
    ['空闲切段', () => advance(2 * 60 * 60_000)],
    [
      '/dismiss',
      ({ conversation }) => conversation.dismiss({ platformMessageId: 'p1', by: alice }),
    ],
    [
      '平台上删除消息',
      async ({ conversation, store }) => {
        const [message] = await store.list();
        const messageId = message!.id;
        await conversation.recordDeleted([{ messageId, platformMessageIds: ['p1'] }]);
        await conversation.dismissDeleted({ messageIds: [messageId], by: alice });
      },
    ],
  ])('%s以后从零数起', async (_name, act) => {
    const t = setup('ab', { segments: { idleMs: 60 * 60_000 } });
    await t.round('不相干的');
    t.first.reply = refuses;
    await t.round();
    await act(t);
    await t.append();
    await t.conversation.inContext('');
    await t.asks(switched, t.reply);
    await t.asks(compressed);
  });

  it('重新打开会话以后从零数起', async () => {
    const before = setup();
    before.first.reply = refuses;
    await before.round();
    const after = setup('ab', { store: before.store });
    after.first.reply = refuses;
    await after.asks(switched);
  });

  it.each([
    ['还在留下的里面：接着数', refuses, compressed],
    ['不在了：从零数起', () => httpError(401), switched],
  ] as const)('上下文太长的压缩原样留下最近几条，被拒的那次%s', async (_name, second, expected) => {
    const t = setup('ab', { segments: { compressTokens: 100, keepMessages: 2 } });
    await t.round();
    if (second !== refuses) {
      t.first.reply = refuses;
      await t.round();
      advance(3 * 60_000);
    }
    // 这一次写完以后按「上下文太长」压缩，只留下它和它回答的那一句
    t.first.reply = second;
    t.second.reply = says('b答', 1000);
    advance(3 * 60_000);
    await t.asks([...switched, 'a 摘要']);
    expect(await t.reasons()).toEqual(['first', 'compress']);

    t.second.reply = says('b答');
    t.first.reply = refuses;
    await t.asks(expected);
  });

  it('拒的是图、换掉图以后前面的一家说完了的，后面几家的拒收不算', async () => {
    const t = setup('abc');
    const [a, b, c] = t.sources as [Source, Source, Source];
    const unless =
      (refused: Respond): Respond =>
      (request) =>
        hasImage(request) ? refused(request) : answer('答');
    a.reply = unless(refuses);
    b.reply = unless(refuses);
    c.reply = unless(() => httpError(400));
    for (let i = 0; i < 2; i++) {
      await t.append('看图', [imageOf(i)]);
      await t.asks(['a 回复', 'b 回复', 'c 回复', 'a 回复'], t.reply);
    }
    a.reply = () => httpError(401);
    await t.asks(switched);
  });

  it('因为超过上限跳过的不算拒收', async () => {
    const t = setup('abc');
    const [a, b, c] = t.sources as [Source, Source, Source];
    b.contextLimit = 100;
    a.reply = says('a答', 1000);
    c.reply = says('c答', 1000);
    // 这一段开始以后有过回复，才估得出下一次多大
    await t.append();
    advance(1);
    await t.reply();
    a.reply = refuses;
    await t.asks(['a 回复', 'c 回复']);
    await t.asks(['a 回复', 'c 回复', 'c 摘要']);
    expect(logsOf(t.entries, 'summary.end')[0]!.fields.excludedSources).toEqual(['a']);
  });

  it('只有一家时不数：拒收多少次都不压缩，添上备用以后从零数起', async () => {
    const { first, second, sources, asks, reasons } = setup();
    sources.pop();
    first.reply = refuses;
    for (let i = 0; i < 3; i++) await asks(['a 回复']);
    sources.push(second);
    await asks(switched);
    expect(await reasons()).toEqual(['first']);
  });
});

describe('压缩', () => {
  it('连着两次：不用拒收的那家，到这次回复为止全部写成摘要；途中的回复用备用，途中的消息归新的一段；做完先试第一家，从零数起', async () => {
    const t = setup('ab', { segments: { compressTokens: 100 } });
    const { first, second, store, entries } = t;
    // 和真的一样看内容：请求里有这个词就拒收
    const filters: Respond = (request) =>
      JSON.stringify(request.prompt).includes('暗号') ? refuses(request) : answer('a答');
    first.reply = filters;
    await t.asks(switched, '暗号');
    const writing = gate();
    second.summary = async () => {
      await writing.wait();
      return answer(' 摘要 ');
    };
    // 同时超过了「上下文太长」的阈值：只做这一种
    second.reply = says('b答', 1000);
    await t.asks(compressed);
    expect(promptOf(second.model, 2).slice(1)).toEqual([
      ...promptOf(second.model, 1).slice(1),
      { role: 'assistant', text: 'b答' },
      { role: 'user', text: summaryInstruction(wholeSegmentScope, 1500) },
    ]);

    // 还没写完：直接用备用，也不开第二个
    await t.asks(['b 回复']);
    expect(promptOf(second.model, 3)).toHaveLength(6);
    writing.open();
    await until(async () => (await t.reasons()).length === 2);
    expect(await store.currentSegment()).toMatchObject({
      startSeq: 5,
      startReason: 'content-filter',
      priorSummary: '摘要',
    });

    await t.asks(['a 回复']);
    expect(promptOf(first.model, 2).map(({ text }) => text)).toEqual([
      expect.stringContaining('摘要'),
      expect.stringContaining('第3句'),
      'b答',
      expect.stringContaining('第4句'),
    ]);
    await t.asks(switched, '又是暗号');

    expect(logsOf(entries, 'summary.end')[0]!.fields).toMatchObject({
      reason: 'content-filter',
      excludedSources: ['a'],
      modelId: 'model-b',
      fromSeq: 1,
      toSeq: 4,
      summaryChars: 2,
    });
    expect(logsOf(entries, 'summary.end')[0]!.fields).not.toHaveProperty('priorSummaryChars');
    const deferred = logsOf(entries, 'reply.end').map(({ fields }) => fields.deferredSources);
    expect(deferred).toEqual([undefined, undefined, ['a'], undefined, undefined]);
    const summaries = (await store.calls()).filter(({ purpose }) => purpose === 'summary');
    expect(summaries[0]).toMatchObject({ summaryReason: 'content-filter', model: 'model-b' });
  });

  it.each<[string, string[], string[], (t: ReturnType<typeof setup>) => unknown]>([
    ['因为拒收的', compressed, ['b 回复', 'a 回复'], () => {}],
    [
      '上下文太长的，没有留下以前被拒的那次',
      [...switched, 'a 摘要'],
      switched,
      ({ first, second }) => {
        advance(3 * 60_000);
        first.reply = () => httpError(401);
        second.reply = says('b答', 1000);
        first.summary = second.summary;
      },
    ],
  ])(
    '回复途中压缩做完了，从零数起：这次回复看的是旧的一段，它的拒收不算：%s',
    async (_name, starting, during, prepare) => {
      const t = setup('ab', { segments: { compressTokens: 100, keepMessages: 2 } });
      t.first.reply = refuses;
      await t.round();
      const writing = gate();
      t.second.summary = async () => {
        await writing.wait();
        return answer('摘要');
      };
      prepare(t);
      await t.asks(starting);
      const replying = gate();
      t.first.reply = refuses;
      t.second.reply = async () => {
        await replying.wait();
        return httpError(401);
      };
      const asking = t.asks(during);
      await until(() => t.held() === 2);
      writing.open();
      await until(async () => (await t.reasons()).length === 2);
      replying.open();
      await asking;

      t.second.reply = says('b答');
      await t.asks(switched);
      await t.asks(compressed);
    },
  );

  it('回复途中按「上下文太长」压缩过、以前被拒的那次还留着：接着数，照新的一段压缩', async () => {
    const t = setup('ab', { segments: { compressTokens: 100, keepMessages: 2 } });
    await t.round();
    advance(3 * 60_000);
    const writing = gate();
    t.first.reply = refuses;
    t.first.summary = async () => {
      await writing.wait();
      return answer('前面的摘要');
    };
    t.second.reply = says('b答', 1000);
    await t.asks([...switched, 'a 摘要']);
    advance(3 * 60_000);
    const replying = gate();
    t.second.reply = async () => {
      await replying.wait();
      return answer('b答');
    };
    const asking = t.asks(compressed);
    await until(() => t.held() === 2);
    writing.open();
    await until(async () => (await t.reasons()).length === 2);
    replying.open();
    await asking;
    await until(async () => (await t.reasons()).length === 3);
    expect(await t.reasons()).toEqual(['first', 'compress', 'content-filter']);
    expect(await t.store.currentSegment()).toMatchObject({ startSeq: 7 });
    const [system, ...messages] = promptOf(t.second.model, 2).map(({ text }) => text);
    expect(system).toContain('前面的摘要');
    expect(messages).toEqual([
      expect.stringContaining('第2句'),
      'b答',
      expect.stringContaining('第3句'),
      'b答',
      summaryInstruction(wholeSegmentScope, 1500),
    ]);
  });

  it.each<[string, string[], ReplyOptions, Respond]>([
    ['自行决定不说话', compressed, { discard: () => true }, says('不说')],
    [
      '只执行了工具、没有文字',
      [...switched, 'b 回复', 'b 摘要'],
      {},
      ({ prompt }) => (prompt.at(-1)!.role === 'tool' ? [finish()] : calls(toolCall('ring'))),
    ],
  ])('这次回复%s，也算说完', async (_name, expected, options, answers) => {
    const t = setup();
    t.first.reply = refuses;
    await t.round();
    t.second.reply = answers;
    await t.append();
    await t.asks(expected, () => t.reply(options));
    expect(await t.reasons()).toEqual(['first', 'content-filter']);
  });

  it('没写成：不切段，继续先用备用；10 分钟内不再做，之后写完下一次回复时做，到那一次为止', async () => {
    const t = setup();
    t.first.reply = refuses;
    await t.round();
    t.second.summary = () => httpError(401);
    await t.asks(compressed);
    expect(await t.reasons()).toEqual(['first']);
    expect(logsOf(t.entries, 'summary.failed')[0]!.fields).toMatchObject({
      reason: 'content-filter',
      excludedSources: ['a'],
      failure: 'auth',
    });

    t.second.summary = says('摘要');
    advance(10 * 60_000 - 1);
    await t.asks(['b 回复']);
    advance(1);
    await t.asks(['b 回复', 'b 摘要']);
    expect(await t.store.currentSegment()).toMatchObject({
      startSeq: 9,
      startReason: 'content-filter',
    });
    t.first.reply = says('a答');
    await t.asks(['a 回复']);
  });

  it('「上下文太长」的没写成：10 分钟内这一种也不做', async () => {
    const t = setup('ab', { segments: { compressTokens: 100, keepMessages: 2 } });
    await t.round();
    t.first.reply = refuses;
    t.second.reply = says('b答', 1000);
    t.first.summary = () => httpError(401);
    t.second.summary = () => httpError(401);
    advance(3 * 60_000);
    await t.asks([...switched, 'a 摘要', 'b 摘要']);
    t.second.summary = says('摘要');
    advance(10 * 60_000 - 1);
    await t.asks(switched);
    advance(1);
    await t.asks(['b 回复', 'b 摘要']);
    expect(await t.reasons()).toEqual(['first', 'content-filter']);
  });

  it('正在写时移除消息：没有移掉东西的不打断；移掉了的中止它、从零数起，不算失败', async () => {
    const t = setup();
    t.first.reply = refuses;
    await t.round();
    const writing = gate();
    t.second.summary = async () => {
      await writing.wait();
      return answer('摘要');
    };
    await t.asks(compressed);
    await t.conversation.dismiss({ platformMessageId: '没有这一条', by: alice });
    expect(logsOf(t.entries, 'summary.aborted')).toHaveLength(0);
    await t.conversation.dismiss({ platformMessageId: 'p1', by: alice });
    expect(logsOf(t.entries, 'summary.aborted')).toHaveLength(1);
    writing.open();

    await t.asks(switched);
    await t.asks(compressed);
    expect(await t.reasons()).toEqual(['first', 'content-filter']);
  });

  /** 摘要里这么多个字 */
  const chars = (count: number) => says('字'.repeat(count));
  it.each<[string, prior: number, Respond, ok: boolean]>([
    ['不到旧摘要的一半', 400, chars(199), false],
    ['正好一半', 400, chars(200), true],
    ['旧摘要不到 300 字，不比', 299, chars(1), true],
    ['旧摘要比字数上限长，照上限的一半比：不到', 1200, chars(249), false],
    ['旧摘要比字数上限长，照上限的一半比：正好', 1200, chars(250), true],
    ['以内容过滤结束', 0, () => [...textParts('半截'), finish('content-filter')], false],
    ['以长度上限结束', 0, () => [...textParts('半截'), finish('length')], false],
  ])('新摘要%s', async (_name, prior, summary, ok) => {
    const t = setup('ab', { segments: { summaryMaxChars: 500 } });
    if (prior > 0) {
      await t.round();
      t.first.summary = chars(prior);
      await t.conversation.compact({ by: alice });
    }
    const before = await t.reasons();
    t.first.reply = refuses;
    t.second.summary = summary;
    await t.round();
    await t.asks(compressed);

    expect(await t.reasons()).toEqual(ok ? [...before, 'content-filter'] : before);
    const [line] = logsOf(t.entries, ok ? 'summary.end' : 'summary.failed').slice(-1);
    expect(line!.fields.priorSummaryChars).toBe(prior || undefined);
    if (ok) {
      const { priorSummary } = await t.store.currentSegment();
      expect(line!.fields.summaryChars).toBe(priorSummary!.length);
      return;
    }
    // 只管这一种压缩，手动的照旧
    expect(await t.conversation.compact({ by: alice })).toMatchObject({ result: 'compacted' });
  });

  it('拒收的都不用，剩下的照先后、失败了照常换；说完的那家排在拒收的前面时不做，上下文太长的照做，留下了最近一次拒收的接着数', async () => {
    const t = setup('abcd', { segments: { compressTokens: 100, keepMessages: 2 } });
    const [a, b, c, d] = t.sources as [Source, Source, Source, Source];
    b.reply = refuses;
    d.reply = refuses;
    a.paused = true;
    c.reply = () => httpError(401);
    // 都失败了才试 a，它说完了；b、d 连着拒收两次，都排在它后面
    await t.asks(['b 回复', 'c 回复', 'd 回复', 'a 回复']);
    advance(3 * 60_000);
    a.reply = says('a答', 1000);
    await t.asks(['b 回复', 'c 回复', 'd 回复', 'a 回复', 'c 摘要']);
    expect(await t.reasons()).toEqual(['first', 'compress']);

    c.reply = says('c答');
    a.summary = says('a写的摘要');
    c.summary = () => httpError(401);
    await t.asks(['c 回复', 'c 摘要', 'a 摘要']);
    expect(await t.reasons()).toEqual(['first', 'compress', 'content-filter']);
    expect(logsOf(t.entries, 'summary.end')[1]!.fields.excludedSources).toEqual(['b', 'd']);
  });

  it.each<[string, (abort: () => void) => Answer]>([
    ['备用也拒收', () => [...textParts('半截'), filteredInStream]],
    ['备用以内容过滤结束，只有半截', () => [...textParts('半截'), finish('content-filter')]],
    [
      '备用说完以前被中止',
      (abort) => {
        abort();
        return answer('b答');
      },
    ],
  ])('没有说完的回复不压缩，拒收照数，说完下一次就压缩：%s', async (_name, second) => {
    const t = setup();
    t.first.reply = refuses;
    await t.round();
    const controller = new AbortController();
    t.second.reply = () => second(() => controller.abort());
    await t.append();
    await t.asks(switched, () => t.reply({ abortSignal: controller.signal }));

    t.second.reply = says('b答');
    await t.asks(['b 回复', 'b 摘要']);
  });

  it('暂停着、排在后面的那家拒收满两次：照设置里的先后仍在前面，说完就压缩', async () => {
    const t = setup();
    t.first.reply = refuses;
    t.first.paused = true;
    t.second.reply = () => httpError(401);
    await t.round();
    await t.asks(['b 回复', 'a 回复']);
    t.second.reply = says('b答');
    await t.asks(['b 回复', 'b 摘要']);
  });
});

describe('排到后面', () => {
  /** a 已经连着拒收两次、没有压缩成：一直排在后面 */
  async function deferring(segments?: SegmentOptions) {
    const t = setup('ab', { segments });
    t.first.reply = refuses;
    t.second.summary = () => httpError(401);
    await t.round();
    await t.asks(compressed);
    t.second.summary = says('摘要');
    return t;
  }

  it('排到后面不是去掉：备用连不上时仍试它，在暂停着的前面；它说完了就从它用起', async () => {
    const t = await deferring();
    t.sources.push({ ...t.second, id: 'c', order: 2, paused: true });
    t.first.reply = says('a答');
    t.second.reply = () => httpError(401);
    await t.asks(['b 回复', 'a 回复']);
    await t.asks(['a 回复']);
  });

  it('别的切段写摘要也先用备用；回复开始时正在空闲切段的，等它做完，照从零数起的排', async () => {
    const t = await deferring({ idleMs: 60 * 60_000 });
    advance(2 * 60 * 60_000);
    await t.asks(['b 摘要', 'a 回复', 'b 回复']);
    expect(await t.reasons()).toEqual(['first', 'idle']);
  });

  it('接着它没做完的步往下说时，和暂停着的一样补上空的思考', async () => {
    const t = setup();
    t.first.reply = (request) =>
      request.prompt.at(-1)!.role === 'tool' ? refuses(request) : calls(toolCall('ring'));
    t.second.reply = () => httpError(401);
    await t.round();
    await t.round();
    t.second.reply = says('b答');
    await t.reply();
    const { prompt } = t.second.model.doStreamCalls.at(-1)!;
    const called = prompt.findLast(({ content }) => JSON.stringify(content).includes('tool-call'));
    expect(called!.providerOptions?.openaiCompatible).toEqual({ reasoning_content: '' });
  });

  it('后面只剩它时，和暂停着的一样先换掉图再试', async () => {
    const t = await deferring();
    t.second.reply = (request) => (hasImage(request) ? httpError(400) : answer('b答'));
    await t.append('看图', [imageOf(0)]);
    await t.asks(['b 回复', 'b 回复'], t.reply);
  });
});
