import { afterAll, describe, expect, it } from 'vitest';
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
  works,
  type Case,
  type Options,
  type Received,
  type Respond,
  type Started,
} from './test-sources.js';

// 一家模型来源失败时换下一家：两家、三家真的本地 HTTP 服务，名单直接给核心。请求就失败的、说到一半失败的各挑几种，多数在第 2 步换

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
      timeouts: options.timeouts ?? timeouts,
      ...(options.maxSteps === undefined ? {} : { maxSteps: options.maxSteps }),
      curateTools: ['ring'],
    }),
    prompts: testPrompts('你是测试助手'),
    store,
    conversationId: 'c1',
    logger,
    tools,
  });
  const notices: FailureNotice[] = [];
  /** 说一句，读完回复 */
  const ask = async (text: string, abortSignal?: AbortSignal) => {
    await conversation.append({ author: alice, text });
    const stream = conversation.reply({
      ...(abortSignal ? { abortSignal } : {}),
      onFailure: (notice) => notices.push(notice),
    });
    return readAll(stream);
  };
  return { conversation, sources, store, entries, reported, rings, notices, ask };
}

/** 用这几家回一次 */
async function reply(
  started: readonly Started[],
  { abortSignal, ...options }: Options & { abortSignal?: AbortSignal } = {},
) {
  const { conversation, store, ask, ...rest } = open(started, options);
  const chunks = await ask('摇一下铃', abortSignal);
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
  return { result, entries, rings, calls: await store.calls() };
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
  const spoken = began === '' ? [] : [began];
  return [
    ...retries.flatMap((attempt) => [...spoken, `重试 stream ${attempt}`, '作废']),
    ...spoken,
    switched,
    '作废',
  ];
}

const maxRetriesOf = (name: string) => (name === '连不上' ? unreachable.maxRetries : 2);

describe.concurrent.each<[name: string, steps: number[]]>([
  ['400', [2]],
  ['401', [1, 2]],
  ['503', [2]],
  ['内容过滤', [2]],
  ['连不上', [2]],
  ['等不到响应头', [2]],
  ['说到一半停住', [2]],
  ['说到一半断开', [1, 2]],
  ['说到一半报错', [2]],
  ['说到一半报 401，又断开', [2]],
  ['报过载以后还有字', [2]],
  ['说到一半以内容过滤结束', [2]],
  ['调了工具以后断开', [2]],
])('换来源：%s', (name, steps) => {
  const one = cases[name]!;

  it.each(steps)('两家，第 %i 步换', async (step) => {
    const main = await startSource('主网关', failsAt(step, one.failure));
    const backup = await startSource('备用', works('铃响了'));
    const result = await reply([main, backup], { maxRetries: maxRetriesOf(name) });

    const switched = failing(one, '主网关', '备用');
    expect(outline(result.chunks)).toEqual(
      step === 1 ? [...switched, '工具', '「铃响了」'] : ['工具', ...switched, '「铃响了」'],
    );
    expect(main.received).toHaveLength(step - 1 + one.requests);
    // 换过以后剩下的步都用它，做完的步不重来
    expect(backup.received.map((call) => call.step)).toEqual(step === 1 ? [1, 2] : [2]);
    expect(result.rings()).toBe(1);
    expect(result.saved).toBe('铃响了');
    expect(result.reported).toEqual([
      ...(step === 1 ? [] : ['主网关 ok']),
      `主网关 ${one.kind}`,
      ...(step === 1 ? ['备用 ok', '备用 ok'] : ['备用 ok']),
    ]);
    expect(result.notices).toEqual([]);
    expect(result.calls).toMatchObject([
      { outcome: 'completed', model: 'model-b', attempts: one.requests + 2 },
    ]);
  });
});

describe.concurrent.each(['503', '说到一半断开'])('换来源：%s', (name) => {
  it('三家，前两家都失败：每一家各数各的次数', async () => {
    const one = cases[name]!;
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
});

describe.concurrent.each([
  '503',
  '内容过滤',
  '连不上',
  '等不到响应头',
  '说到一半断开',
  '说到一半报错',
  '说到一半报 401，又断开',
])('几家都失败：%s', (name) => {
  it('最后一家照现在的规矩，写出每一家的原因', async () => {
    const { failure, kind } = cases[name]!;
    const { requests, detail, reason } = lastOnes[name]!;
    const maxRetries = maxRetriesOf(name);
    const main = await startSource('主网关', failsAt(2, refuses(402, { message: '欠费' })));
    const backup = await startSource('备用', failsAt(1, failure));
    const result = await reply([main, backup], { maxRetries });
    const alone = await reply([await startSource('备用', failsAt(1, failure))], { maxRetries });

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

it('最后一家到了不许调用工具的那一步仍要调：算它失败，写出每一家的原因；只有一家时照写原来的那句', async () => {
  const main = await startSource('主网关', () => refuses(401));
  const backup = await startSource('备用', () => callsTool);
  const result = await reply([main, backup], { maxSteps: 2 });
  const alone = await reply([await startSource('备用', () => callsTool)], { maxSteps: 2 });

  const said = 'Model response contained a tool call even though tool choice was none.';
  expect(outline(alone.chunks)).toEqual(['工具', `出错：${said}`]);
  expect(alone.notices).toEqual([{ reason: '模型输出中断', detail: said }]);
  expect(outline(result.chunks).at(-1)).toBe(`出错：主网关：API key 无效或无权限；备用：${said}`);
  expect(result.notices[0]!.sources).toEqual([
    { name: '主网关', reason: 'API key 无效或无权限（401）', detail: '说明 401' },
    { name: '备用', reason: '模型输出中断', detail: said },
  ]);
  expect(result.reported).toEqual(['主网关 auth', '备用 ok', '备用 interrupted']);
  expect(alone.reported).toEqual(['备用 ok', '备用 interrupted']);
  expect([result.rings(), alone.rings()]).toEqual([1, 1]);
  expect(backup.received).toHaveLength(2);
});

/** 收到的助手消息的 reasoning_content，没有这一项时是 undefined */
const reasoningOf = ({ messages }: Received) =>
  messages.filter(({ role }) => role === 'assistant').map((message) => message.reasoning_content);

describe('最后一家以内容过滤结束：有什么用什么，不算失败，和只有一家时一样', () => {
  it.each(['说到一半', '调了工具却'])('%s', async (how) => {
    const answers = ({ step }: Received): Respond =>
      step === 1 ? cases[`${how}以内容过滤结束`]!.failure : says('说完了');
    const alone = await startSource('主网关', answers);
    const single = await reply([alone]);
    const main = await startSource('主网关', () => refuses(401));
    const last = await startSource('备用', ({ step }) => answers({ step } as Received));
    const both = await reply([main, last]);

    const [switched, ...rest] = outline(both.chunks);
    expect(switched).toBe('「主网关」的 API key 无效或无权限，已改用「备用」');
    // 调了工具时：没有思考的工具调用，换过来源的才补，两边都接着做下去
    expect(rest).toEqual(outline(single.chunks));
    expect(outline(single.chunks).some((line) => line.startsWith('出错'))).toBe(false);
    expect(both.saved).toBe(single.saved);
    expect(single.saved.startsWith('半截')).toBe(true);
    expect(both.rings()).toBe(single.rings());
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

  it('旧的一轮不补；下一次回复又从第一家用起', async () => {
    let broken = false;
    const main = await startSource('主网关', (call) =>
      broken ? refuses(401) : works('铃响了')(call),
    );
    const backup = await startSource('备用', () => says('在'));
    const { ask } = open([main, backup]);
    await ask('摇一下铃');
    broken = true;
    await ask('在吗');
    await ask('还在吗');

    expect(main.received).toHaveLength(4);
    expect(backup.received.map(reasoningOf)).toEqual([
      [undefined, undefined],
      [undefined, undefined, undefined],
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
    ready: () => boolean,
    options: Options = {},
  ) {
    const controller = new AbortController();
    const result = reply(started, {
      timeouts: { firstChunkMs: 60_000, chunkMs: 60_000 },
      ...options,
      abortSignal: controller.signal,
    });
    await until(ready);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const at = performance.now();
    controller.abort();
    const { chunks, calls, saved, notices } = await result;
    expect(performance.now() - at).toBeLessThan(500);
    expect(chunks.at(-1)).toEqual(expect.objectContaining({ type: 'abort' }));
    expect(calls).toMatchObject([{ outcome: 'aborted' }]);
    expect(notices).toEqual([]);
    return { chunks, saved, calls };
  }

  it('在第一家等着重试', async () => {
    const slow = refuses(429, { message: 'busy' }, { 'retry-after-ms': '30000' });
    const main = await startSource('主网关', failsAt(2, slow));
    const backup = await startSource('备用', works('不该请求'));
    const { calls } = await abortWhen([main, backup], () => main.received.length === 2);
    expect([main, backup].map(({ received }) => received.length)).toEqual([2, 0]);
    expect(calls[0]!.attempts).toBe(2);
  });

  it('第一家还没有回应：断开发给它的请求', async () => {
    let closed = false;
    const main = await startSource('主网关', () => (response) => {
      response.on('close', () => (closed = true));
    });
    const backup = await startSource('备用', works('不该请求'));
    await abortWhen([main, backup], () => main.received.length === 1);
    await until(() => closed);
    expect(backup.received).toHaveLength(0);
  });

  it('换到的那家还没有回应', async () => {
    const main = await startSource('主网关', failsAt(2, refuses(401)));
    const backup = await startSource('备用', () => () => {});
    const third = await startSource('第三家', works('不该请求'));
    await abortWhen([main, backup, third], () => backup.received.length === 1);
    expect([main, backup, third].map(({ received }) => received.length)).toEqual([2, 1, 0]);
  });

  it('第一家的半截作废了，换到的那家说到一半：只留下换到的那家说的', async () => {
    const main = await startSource('主网关', failsAt(1, half(reports(filter))));
    const backup = await startSource('备用', () => (_response, send) => {
      send(delta({ content: '备用说的' }));
    });
    const third = await startSource('第三家', works('不该请求'));
    const { saved } = await abortWhen([main, backup, third], () => backup.received.length === 1);
    expect(saved).toBe('备用说的');
    expect(third.received).toHaveLength(0);
  });
});

describe('别的几种用途', () => {
  it('整理记忆的第 2 步换家，做过的工具不重做；接着的摘要又从第一家用起', async () => {
    const main = await startSource(
      '主网关',
      inTurn(says('在'), callsTool, refuses(401), says('摘要写好了')),
    );
    const backup = await startSource('备用', inTurn(says('整理好了')));
    const { conversation, store, ask, rings, entries } = open([main, backup]);
    await ask('在吗');

    expect((await conversation.compact({ by: alice })).result).toBe('compacted');
    expect(rings()).toBe(1);
    expect(backup.received.map(reasoningOf)).toEqual([[undefined, '']]);
    expect((await store.calls()).map((call) => [call.purpose, call.outcome, call.model])).toEqual([
      ['reply', 'completed', 'model-a'],
      ['curate', 'completed', 'model-b'],
      ['summary', 'completed', 'model-a'],
    ]);
    expect(logsOf(entries, 'model.switch').map(({ fields }) => fields.purpose)).toEqual(['curate']);
  });

  it('摘要：第一家总是调工具，不许它调时仍调，算输出中断；试满再换', async () => {
    const main = await startSource('主网关', inTurn(says('在'), says('不用整理'), callsTool));
    const backup = await startSource('备用', inTurn(says('摘要写好了')));
    const { conversation, store, ask, rings, entries } = open([main, backup]);
    await ask('在吗');

    expect((await conversation.compact({ by: alice })).result).toBe('compacted');
    expect((await store.currentSegment()).priorSummary).toBe('摘要写好了');
    // 回复、整理各 1 次；摘要 1 次，不许调工具的 3 次
    expect(main.received).toHaveLength(6);
    expect(backup.received).toHaveLength(1);
    expect(rings()).toBe(0);
    expect(logsOf(entries, 'model.switch').map(({ fields }) => fields)).toEqual([
      expect.objectContaining({ purpose: 'summary', failure: 'interrupted' }),
    ]);
  });

  it('worker：第 2 步换家，做过的工具不重做', async () => {
    const main = await startSource('主网关', failsAt(2, refuses(401)));
    const backup = await startSource('备用', works('甲是乙'));
    const { result, rings, calls } = await work([main, backup]);

    expect(result).toMatchObject({ outcome: 'completed', conclusion: '甲是乙' });
    expect(rings()).toBe(1);
    expect(backup.received.map(reasoningOf)).toEqual([['']]);
    expect(calls).toMatchObject([{ outcome: 'completed', model: 'model-b' }]);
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

  it('worker：几家都不是断了：直接失败，给模型看的原因不带来源的名称', async () => {
    const main = await startSource('主网关', () => refuses(402));
    const backup = await startSource('备用', () => refuses(401));
    const { result, entries } = await work([main, backup]);

    expect(result).toMatchObject({ outcome: 'failed', reason: '请求模型失败（状态码 401）' });
    expect([main, backup].map(({ received }) => received.length)).toEqual([1, 1]);
    expect(logsOf(entries, 'worker.interrupted')).toHaveLength(0);
  });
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
  const notices = (chunks: readonly MessageChunk[]) =>
    outline(chunks).filter((line) => !line.startsWith('重试'));

  it('提示、几家都失败的原因里都带上模型；只有一次的不带', async () => {
    const main = await startSource('主网关', () => refuses(403));
    const backup = await startSource('备用', () => refuses(402));
    const mini = miniOf(main);
    const { chunks, notices } = await reply([mini, backup, main]);
    expect(outline(chunks)).toEqual([
      '「主网关 · demo-mini」的 API key 无效或无权限，已改用「备用」',
      '「备用」余额不足，已改用「主网关 · model-a」',
      '出错：主网关 · demo-mini：API key 无效或无权限；备用：模型服务余额不足；主网关 · model-a：API key 无效或无权限',
    ]);
    expect(notices[0]!.sources!.map(({ name }) => name)).toEqual([
      '主网关 · demo-mini',
      '备用',
      '主网关 · model-a',
    ]);
  });

  it.each(['连不上', '401', '余额不足'])(
    '整个来源用不了（%s）：这一次里跳过它后面的那一项，不占行、不写原因；下一次调用照旧从第一家来',
    async (name) => {
      const { failure, requests } = cases[name]!;
      const main = await startSource('主网关', () => failure);
      const backup = await startSource('备用', () => refuses(503));
      const third = await startSource('第三家', () => says('好了'));
      const { ask, store } = open([miniOf(main), backup, main, third], {
        maxRetries: requests > 1 ? requests - 1 : 0,
      });
      const switched = notices(await ask('在吗')).filter((line) => line.includes('已改用'));
      expect(switched).toEqual([
        expect.stringMatching(/「主网关 · demo-mini」.*已改用「备用」$/),
        '「备用」出错（503），已改用「第三家」',
      ]);
      expect(modelsOf(main)).toEqual(Array.from({ length: requests }, () => 'demo-mini'));
      const [call] = await store.calls();
      expect(call!.sources!.map(({ sourceId }) => sourceId)).toEqual(['id-a', 'id-b', 'id-c']);
      await ask('还在吗');
      expect(modelsOf(main)).toHaveLength(2 * requests);
    },
  );

  it.each(['403', '503'])('只是这一个模型的失败（%s）：照样试它的另一个模型', async (name) => {
    const { failure } = cases[name]!;
    let count = 0;
    const main = await startSource('主网关', () => (count++ === 0 ? failure : says('好了')));
    const { chunks } = await reply([miniOf(main), main], { maxRetries: 0 });
    expect(outline(chunks).at(-1)).toBe('「好了」');
    expect(modelsOf(main)).toEqual(['demo-mini', 'model-a']);
  });

  it('都失败时原因里没有跳过的那一项；后面全是它的就当没有下一家：不再多试，原因不带名称', async () => {
    const main = await startSource('主网关', () => cases.连不上!.failure);
    const backup = await startSource('备用', () => refuses(402));
    const three = await reply([miniOf(main), backup, main], { maxRetries: 1 });
    expect(outline(three.chunks).at(-1)).toBe(
      '出错：主网关 · demo-mini：无法连接模型服务；备用：模型服务余额不足',
    );
    expect(three.notices[0]!.sources).toHaveLength(2);

    main.received.length = 0;
    const alone = await reply([miniOf(main), main], { maxRetries: 1 });
    expect(outline(alone.chunks)).toEqual(['重试 request 1', '出错：无法连接模型服务']);
    expect(alone.notices[0]).not.toHaveProperty('sources');
    expect(modelsOf(main)).toEqual(['demo-mini', 'demo-mini']);
    expect(alone.calls[0]!.attempts).toBe(2);

    // 说到一半才报的也一样
    const broken = await startSource('主网关', () => cases['说到一半报 401，又断开']!.failure);
    const half = await reply([miniOf(broken), broken], { maxRetries: 1 });
    expect(outline(half.chunks).at(-1)).toBe('出错：API key 无效或无权限');
    expect(modelsOf(broken)).toEqual(['demo-mini']);
  });

  it('后面只剩跳过的：这一家照最后一家的规矩，内容过滤照「最多重试」再试，超时直接失败', async () => {
    const main = await startSource('主网关', () => refuses(401));
    const backup = await startSource(
      '备用',
      inTurn(cases.内容过滤!.failure, says('好了'), cases.等不到响应头!.failure),
    );
    const { ask } = open([miniOf(main), backup, main], { maxRetries: 1 });
    expect(outline(await ask('在吗')).at(-1)).toBe('「好了」');
    expect(backup.received).toHaveLength(2);
    expect(outline(await ask('还在吗')).at(-1)).toMatch(
      /^出错：主网关 · demo-mini：API key 无效或无权限；备用：[^；]*$/,
    );
    expect(backup.received).toHaveLength(3);
    expect(modelsOf(main)).toEqual(['demo-mini', 'demo-mini']);
  });

  it('worker 断了接着做：从第一家重新来，上一遍跳过的也重新试', async () => {
    const main = await startSource(
      '主网关',
      inTurn(callsTool, refuses(401), refuses(403), says('甲是乙')),
    );
    const backup = await startSource('备用', () => cases.连不上!.failure);
    const { result } = await work([miniOf(main), backup, main]);
    expect(result).toMatchObject({ outcome: 'completed', conclusion: '甲是乙' });
    expect(modelsOf(main)).toEqual(['demo-mini', 'demo-mini', 'demo-mini', 'model-a']);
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
