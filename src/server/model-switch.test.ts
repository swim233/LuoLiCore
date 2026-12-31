import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createConversation,
  createModel,
  runWorker,
  type FailureNotice,
  type MessageChunk,
} from '../core/index.js';
import { createMemoryStore } from '../core/storage/memory.js';
import { fixedSettings, logsOf, readAll, recordingLogger, until } from '../core/test-kit.js';
import { testPrompts } from '../core/test-prompts.js';
import { closeAll } from '../net/test-server.js';
import {
  callsTool,
  cases,
  delta,
  failsAt,
  filter,
  half,
  inTurn,
  lastOnes,
  parts,
  refuses,
  reports,
  says,
  startSource,
  thinksAndCalls,
  timeouts,
  unreachable,
  useClock,
  works,
  type Case,
  type Options,
  type Received,
  type Respond,
  type Started,
} from './test-sources.js';

// 一家模型来源失败时换下一家：两家、三家真的本地 HTTP 服务，名单直接给核心。请求就失败的、说到一半失败的各挑几种，在第 2 步换

afterAll(closeAll);

const alice = { id: 'u1', name: 'Alice' };

/** 用这几家的一个会话 */
function open(started: readonly Started[], options: Options = {}) {
  const { logger, entries } = recordingLogger();
  const store = createMemoryStore();
  const { sources, model, tools, reported, rings } = parts(started, options);
  const conversation = createConversation({
    settings: fixedSettings({
      model,
      sources,
      maxRetries: options.maxRetries ?? 2,
      timeouts,
      curateTools: ['ring'],
    }),
    prompts: testPrompts('你是测试助手'),
    store,
    conversationId: 'c1',
    logger,
    tools,
  });
  const notices: FailureNotice[] = [];
  /** 说一句，读完回复。heard 是到此刻读到的 */
  const ask = async (text: string, abortSignal?: AbortSignal, heard: MessageChunk[] = []) => {
    await conversation.append({ author: alice, text });
    const stream = conversation.reply({
      ...(abortSignal ? { abortSignal } : {}),
      onFailure: (notice) => notices.push(notice),
    });
    for await (const chunk of stream) heard.push(chunk);
    return heard;
  };
  return { conversation, sources, store, entries, reported, rings, notices, ask };
}

/** 用这几家回一次 */
async function reply(
  started: readonly Started[],
  options: Options & { abortSignal?: AbortSignal; heard?: MessageChunk[] } = {},
) {
  const { conversation, store, ask, ...rest } = open(started, options);
  const chunks = await ask('摇一下铃', options.abortSignal, options.heard);
  await conversation.close();
  const history = await conversation.messages();
  return {
    ...rest,
    chunks,
    calls: await store.calls(),
    /** 写进历史的回复里的文字 */
    saved: history
      .filter((message) => message.role === 'assistant')
      .flatMap((message) => message.parts)
      .flatMap((part) => (part.type === 'text' ? [part.text] : []))
      .join('|'),
  };
}

/** 用这几家做一个 worker */
async function work(started: readonly Started[]) {
  const { logger, entries } = recordingLogger();
  const store = createMemoryStore();
  const { sources, model, tools, rings } = parts(started);
  const result = await runWorker({
    conversation: { id: 'c1' },
    replyId: 'reply-1',
    triggers: [],
    store,
    settings: { model, sources, maxRetries: 0, timeouts: { ...timeouts, toolMs: 1000 } },
    prompts: testPrompts('你是测试助手'),
    instructions: '查清楚甲',
    tools,
    timeoutMs: 60_000,
    logger,
  });
  return { result, entries, rings };
}

/** 流里重试、换来源、作废和文字的先后 */
const outline = (chunks: readonly MessageChunk[]) =>
  chunks.flatMap((chunk) => {
    if (chunk.type === 'data-retry') return [`重试 ${chunk.data.phase} ${chunk.data.attempt}`];
    if (chunk.type === 'data-switch') return [chunk.data.text];
    if (chunk.type === 'reset-step') return ['作废'];
    if (chunk.type === 'text-delta') return [`「${chunk.delta}」`];
    if (chunk.type === 'tool-output-available') return ['工具'];
    if (chunk.type === 'error') return [`出错：${chunk.errorText}`];
    return [];
  });

/** 一家失败、不再试了时，流里依次有什么 */
function failing({ requests, reason, began }: Case, name: string, next: string): string[] {
  const switched = `${reason.replaceAll('主网关', name)}，已改用「${next}」`;
  const retries = Array.from({ length: requests - 1 }, (_, i) => i + 1);
  if (began === undefined) {
    return [...retries.map((attempt) => `重试 request ${attempt}`), switched];
  }
  return [
    ...retries.flatMap((attempt) => [began, `重试 stream ${attempt}`, '作废']),
    began,
    switched,
    '作废',
  ];
}

const maxRetriesOf = (name: string) => (name === '连不上' ? unreachable.maxRetries : 2);

/** 第 2 步主网关这样失败，换下一家 */
const switching = (name: string) => {
  it('两家，第 2 步换', async () => {
    const one = cases[name]!;
    const main = await startSource('主网关', failsAt(2, one.failure));
    const backup = await startSource('备用', works('铃响了'));
    const result = await reply([main, backup], { maxRetries: maxRetriesOf(name) });

    expect(outline(result.chunks)).toEqual([
      '工具',
      ...failing(one, '主网关', '备用'),
      '「铃响了」',
    ]);
    expect(main.received).toHaveLength(1 + one.requests);
    // 换过以后剩下的步都用它，做完的步不重来
    expect(backup.received.map((call) => call.step)).toEqual([2]);
    expect(result.rings()).toBe(1);
    expect(result.saved).toBe('铃响了');
    expect(result.reported).toEqual(['主网关 ok', `主网关 ${one.kind}`, '备用 ok']);
    expect(result.notices).toEqual([]);
    expect(result.calls).toMatchObject([
      { outcome: 'completed', model: 'model-b', attempts: one.requests + 2 },
    ]);
  });
};
describe.concurrent.each([
  '401',
  '连不上',
  '说到一半报 401，又断开',
  '说到一半以内容过滤结束',
  '调了工具以后断开',
])('换来源：%s', switching);

describe.concurrent('几家都换过', () => {
  it('三家，前两家都失败：每一家各数各的次数', async () => {
    const one = cases['503']!;
    const main = await startSource('主网关', failsAt(2, one.failure));
    const second = await startSource('备用', failsAt(1, one.failure));
    const third = await startSource('第三家', works('铃响了'));
    const result = await reply([main, second, third]);

    expect(outline(result.chunks)).toEqual([
      '工具',
      ...failing(one, '主网关', '备用'),
      ...failing(one, '备用', '第三家'),
      '「铃响了」',
    ]);
    expect([main, second, third].map(({ received }) => received.length)).toEqual([
      1 + one.requests,
      one.requests,
      1,
    ]);
    expect(result.rings()).toBe(1);
    expect(result.saved).toBe('铃响了');
    const from = { failure: one.kind, from: 'id-a', fromModel: 'model-a' };
    expect(logsOf(result.entries, 'model.switch').map(({ fields }) => fields)).toEqual([
      expect.objectContaining({ ...from, to: 'id-b', toModel: 'model-b' }),
      expect.objectContaining({ failure: one.kind, from: 'id-b', to: 'id-c' }),
    ]);
  });

  it('都失败（说到一半报错）：最后一家照现在的规矩，写出每一家的原因', async () => {
    const { failure, kind } = cases['说到一半报错']!;
    const { requests, detail, reason } = lastOnes['说到一半报错']!;
    const main = await startSource('主网关', failsAt(2, refuses(402, { message: '欠费' })));
    const backup = await startSource('备用', failsAt(1, failure));
    const result = await reply([main, backup]);
    const alone = await reply([await startSource('备用', failsAt(1, failure))]);

    expect(backup.received).toHaveLength(requests);
    const own = { reason, ...(detail === undefined ? {} : { detail }) };
    expect(alone.notices).toEqual([own]);
    expect(result.notices).toEqual([
      {
        ...own,
        sources: [
          { name: '主网关', reason: '模型服务余额不足（402）', detail: '欠费' },
          { name: '备用', ...own },
        ],
      },
    ]);
    const errorOf = ({ chunks }: { chunks: MessageChunk[] }) =>
      chunks.flatMap((chunk) => (chunk.type === 'error' ? [chunk] : []));
    const [error] = errorOf(alone);
    expect(errorOf(result)).toEqual([
      { ...error, errorText: `主网关：模型服务余额不足；备用：${error!.errorText}` },
    ]);
    expect(result.reported.at(-1)).toBe(`备用 ${kind}`);
    // 做完的第 1 步留下，第 2 步的半截不写进历史
    expect(result.rings()).toBe(1);
    expect(result.saved).toBe('');
    expect(result.calls).toMatchObject([{ outcome: 'failed', error: alone.calls[0]!.error }]);
  });
});

// 考时限的，用假时钟，不并发
describe('换来源：等不到响应头', () => {
  beforeEach(useClock);
  switching('等不到响应头');
});

/** 收到的助手消息的 reasoning_content，没有这一项时是 undefined */
const reasoningOf = ({ messages }: Received) =>
  messages.filter(({ role }) => role === 'assistant').map((message) => message.reasoning_content);

describe('最后一家以内容过滤结束：有什么用什么，不算失败，和只有一家时一样', () => {
  it('说到一半', async () => {
    const answers = ({ step }: Received): Respond =>
      step === 1 ? cases['说到一半以内容过滤结束']!.failure : says('说完了');
    const alone = await startSource('主网关', answers);
    const single = await reply([alone]);
    const main = await startSource('主网关', () => refuses(401));
    const last = await startSource('备用', ({ step }) => answers({ step } as Received));
    const both = await reply([main, last]);

    const [switched, ...rest] = outline(both.chunks);
    expect(switched).toBe('「主网关」的 API key 无效或无权限，已改用「备用」');
    expect(rest).toEqual(outline(single.chunks));
    expect(outline(single.chunks).some((line) => line.startsWith('出错'))).toBe(false);
    expect(both.saved).toBe(single.saved);
    expect(single.saved.startsWith('半截')).toBe(true);
    // 最后一家不报失败
    expect(both.reported.filter((line) => !line.endsWith(' ok'))).toEqual(['主网关 auth']);
  });
});

describe('换过以后的请求', () => {
  it('这一轮里没有思考的工具调用补一个空的 reasoning_content，换到的那家自己写的也补；有思考的照原样', async () => {
    const main = await startSource('主网关', ({ step }) =>
      step === 1 ? callsTool : step === 2 ? thinksAndCalls('想一下') : refuses(401),
    );
    const backup = await startSource('备用', ({ step }) =>
      step === 3 ? callsTool : says('铃响了'),
    );
    const { saved } = await reply([main, backup]);

    expect(saved).toBe('铃响了');
    expect(main.received.map(reasoningOf)).toEqual([[], [undefined], [undefined, '想一下']]);
    expect(backup.received.map(reasoningOf)).toEqual([
      ['', '想一下'],
      ['', '想一下', ''],
    ]);
  });

  it('前面的步是暂停着的那家写的、这次一上来就用备用：也补', async () => {
    let down = true;
    const main = await startSource('主网关', ({ step }) => (step === 1 ? callsTool : refuses(503)));
    const backup = await startSource('备用', () => (down ? refuses(503) : says('铃响了')));
    const { conversation, sources, ask } = open([main, backup], { maxRetries: 0 });
    await ask('摇一下铃');
    down = false;
    const [first, second] = sources.sources;
    sources.sources = [second!, { ...first, paused: true }];
    expect(outline(await readAll(conversation.reply()))).toEqual(['「铃响了」']);
    const { messages } = backup.received.at(-1)!;
    expect(messages.filter((message) => message.tool_calls)).toMatchObject([
      { reasoning_content: '' },
    ]);
  });

  it('每一家带自己的 key、会话请求头', async () => {
    const main = await startSource('主网关', failsAt(2, refuses(401)));
    const backup = await startSource('备用', works('铃响了'));
    const { store, ask } = open([main, backup], {
      extras: (name) =>
        name === '备用' ? { sessionHeaders: (id) => ({ 'X-Session-Id': `s-${id}` }) } : {},
    });
    await ask('摇一下铃');

    const { sessionId } = await store.currentSegment();
    expect(main.received.map(({ headers }) => headers)).toEqual([
      expect.objectContaining({ authorization: `Bearer ${main.key}` }),
      expect.objectContaining({ authorization: `Bearer ${main.key}` }),
    ]);
    expect(main.received.every(({ headers }) => headers['x-session-id'] === undefined)).toBe(true);
    expect(backup.received.map(({ headers }) => headers)).toEqual([
      expect.objectContaining({
        authorization: `Bearer ${backup.key}`,
        'x-session-id': `s-${sessionId}`,
      }),
    ]);
  });
});

describe('换的途中中止', () => {
  /** 主网关第 2 步失败；等到 ready 再中止，看多久停下 */
  async function abortWhen(
    started: readonly Started[],
    ready: (heard: readonly MessageChunk[]) => boolean,
  ) {
    const controller = new AbortController();
    const heard: MessageChunk[] = [];
    const result = reply(started, { abortSignal: controller.signal, heard });
    await until(() => ready(heard), 10_000);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const at = performance.now();
    controller.abort();
    const { chunks, calls, saved, notices } = await result;
    expect(performance.now() - at).toBeLessThan(500);
    expect(chunks.at(-1)).toEqual(expect.objectContaining({ type: 'abort' }));
    expect(calls).toMatchObject([{ outcome: 'aborted' }]);
    expect(notices).toEqual([]);
    return { saved };
  }

  it('第一家还没有回应：断开发给它的请求', async () => {
    const main = await startSource('主网关', () => () => {});
    const backup = await startSource('备用', works('不该请求'));
    await abortWhen([main, backup], () => main.received.length === 1);
    await until(() => main.cut() === 1);
    expect(backup.received).toHaveLength(0);
  });

  it('第一家的半截作废了，换到的那家说到一半：只留下换到的那家说的', async () => {
    const main = await startSource('主网关', failsAt(1, half(reports(filter))));
    const backup = await startSource('备用', () => (_response, send) => {
      send(delta({ content: '备用说的' }));
    });
    const third = await startSource('第三家', works('不该请求'));
    const { saved } = await abortWhen([main, backup, third], (heard) =>
      outline(heard).includes('「备用说的」'),
    );
    expect(saved).toBe('备用说的');
    expect(third.received).toHaveLength(0);
  });
});

it('worker：几家都失败，有一家是断了：接着做，从第一家重新来', async () => {
  // 主网关断一次以后好了；备用的 key 不对
  const main = await startSource('主网关', inTurn(callsTool, refuses(503), says('甲是乙')));
  const backup = await startSource('备用', () => refuses(401));
  const { result, rings, entries } = await work([main, backup]);

  expect(result).toMatchObject({ outcome: 'completed', conclusion: '甲是乙' });
  expect(rings()).toBe(1);
  expect(main.received.map(reasoningOf)).toEqual([[], [undefined], ['']]);
  expect(backup.received).toHaveLength(1);
  expect(logsOf(entries, 'worker.interrupted')).toHaveLength(1);
});

describe('同一个来源在名单里不止一次', () => {
  /** 主网关的另一个模型 */
  const miniOf = (main: Started): Started => ({
    ...main,
    source: {
      ...main.source,
      model: createModel({
        baseURL: `${main.origin}/v1`,
        apiKey: main.key,
        modelId: 'demo-mini',
      }),
    },
  });
  const modelsOf = ({ received }: Started) =>
    received.map(({ body }) => (body as { model?: string }).model);

  it('整个来源用不了（401）：这一次里跳过它后面的那一项，不占行、不写原因；下一次调用照旧从第一家来', async () => {
    const main = await startSource('主网关', () => refuses(401));
    const backup = await startSource('备用', () => refuses(503));
    const third = await startSource('第三家', () => says('好了'));
    const { ask, store } = open([miniOf(main), backup, main, third], { maxRetries: 0 });
    expect(outline(await ask('在吗')).filter((line) => line.includes('已改用'))).toEqual([
      expect.stringMatching(/「主网关 · demo-mini」.*已改用「备用」$/),
      '「备用」出错（503），已改用「第三家」',
    ]);
    expect(modelsOf(main)).toEqual(['demo-mini']);
    const [call] = await store.calls();
    expect(call!.sources!.map(({ sourceId }) => sourceId)).toEqual(['id-a', 'id-b', 'id-c']);
    await ask('还在吗');
    expect(modelsOf(main)).toHaveLength(2);
  });

  it('只是这一个模型的失败（403）：照样试它的另一个模型', async () => {
    let count = 0;
    const main = await startSource('主网关', () => (count++ === 0 ? refuses(403) : says('好了')));
    const { chunks } = await reply([miniOf(main), main], { maxRetries: 0 });
    expect(outline(chunks).at(-1)).toBe('「好了」');
    expect(modelsOf(main)).toEqual(['demo-mini', 'model-a']);
  });

  it('后面全是它的就当没有下一家：不再多试', async () => {
    const main = await startSource('主网关', () => cases.连不上!.failure);
    const { calls } = await reply([miniOf(main), main], { maxRetries: 1 });
    expect(modelsOf(main)).toEqual(['demo-mini', 'demo-mini']);
    expect(calls).toMatchObject([{ outcome: 'failed', attempts: 2 }]);
  });
});

it('日志：每次请求写着是哪一家的哪个模型、它自己的请求 id；来源的名称、地址、key 都不写', async () => {
  const main = await startSource(
    '主网关',
    failsAt(2, refuses(401, undefined, { 'x-request-id': 'request-a' })),
  );
  const backup = await startSource('备用', works('铃响了'));
  const { entries } = await reply([main, backup]);

  expect(logsOf(entries, 'model.attempt').map(({ fields }) => fields)).toMatchObject([
    { sourceId: 'id-a', modelId: 'model-a', attempt: 1, step: 1, ok: true, requestId: 'x' },
    {
      sourceId: 'id-a',
      modelId: 'model-a',
      attempt: 2,
      step: 2,
      failure: 'auth',
      willRetry: false,
      requestId: 'request-a',
    },
    { sourceId: 'id-b', modelId: 'model-b', attempt: 3, step: 2, ok: true, requestId: 'x' },
  ]);
  const written = JSON.stringify(entries);
  for (const { source, key, origin } of [main, backup]) {
    for (const secret of [source.name, key, origin]) expect(written).not.toContain(secret);
  }
});
