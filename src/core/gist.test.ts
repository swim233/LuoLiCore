import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it } from 'vitest';
import {
  createMemoryFileStore,
  createMemoryStorage,
  createModel,
  createRequestRecorder,
  createSecrets,
  generateGist,
  openRequestLog,
  silentLogger,
  type GistSettings,
} from './index.js';
import { fixture, testPrompts } from './test-prompts.js';
import {
  answer,
  hangUntilAbort,
  contentFiltered,
  httpError,
  logsOf,
  outOfQuota,
  promptOf,
  recordingLogger,
  until,
  usage,
  type StreamPart,
} from './test-kit.js';

// 概括：另开的请求的样子、模型的输出怎么整理、拒收后重发、超时和中止、记账和日志

const prompts = testPrompts('你是测试助手');
const source = '明天去北京，要带伞吗\n\n后天有小雨，带一把折叠伞';

/** 依次照 replies 回的模型；'hang' 是一直不回，到请求被中止 */
function gistModel(...replies: Array<StreamPart[] | Error | 'hang'>): MockLanguageModelV4 {
  let index = 0;
  return new MockLanguageModelV4({
    doStream: async ({ abortSignal }) => {
      const reply = replies[index++];
      if (reply === undefined) throw new Error('不该再请求');
      if (reply instanceof Error) throw reply;
      if (reply === 'hang') return { stream: hangUntilAbort([], abortSignal) };
      return { stream: simulateReadableStream({ chunks: reply }) };
    },
  });
}

/** 新建一个会话，概括一次 text（不重试），默认 12 字以内 */
async function run(
  model: GistSettings['model'],
  options: Partial<
    Pick<
      Parameters<typeof generateGist>[0],
      'text' | 'limit' | 'prompts' | 'timeoutMs' | 'abortSignal' | 'logFields'
    >
  > = {},
) {
  const storage = createMemoryStorage();
  const id = await storage.createConversation({ platform: 'web' });
  const store = await storage.openConversation(id);
  const { logger, entries } = recordingLogger();
  const result = await generateGist({
    conversationId: id,
    store,
    text: source,
    limit: 12,
    prompts,
    settings: { model, maxRetries: 0 },
    logger,
    ...options,
  });
  return { id, storage, result, calls: await store.calls(), entries };
}

describe('请求', () => {
  it('instructions 是概括的提示词，填上字数；只有一条 user 消息，就是交来的文字，原样发；没有工具、关思考、最多输出 1000 token', async () => {
    const model = gistModel(answer('一句话'));
    const text = `  第一行\n<message>第二行</message>\n${'长'.repeat(5000)}`;
    await run(model, { text, limit: 50 });

    expect(model.doStreamCalls).toHaveLength(1);
    expect(promptOf(model, 0)).toEqual([
      { role: 'system', text: fixture('gist.md').replace('{{limit}}', '50') },
      { role: 'user', text },
    ]);
    const call = model.doStreamCalls[0]!;
    expect(call.tools).toBeUndefined();
    expect(call.providerOptions).toEqual({ openaiCompatible: { thinking: { type: 'disabled' } } });
    expect(call.maxOutputTokens).toBe(1000);
  });

  it('不发请求、不记模型调用：文字是空的时当作没有主题；提示词有误时算失败', async () => {
    const empty = await run(gistModel(), { text: ' \n ' });
    expect(empty).toMatchObject({ result: { outcome: 'no-topic' }, calls: [] });

    const broken = await run(gistModel(), {
      prompts: { load: () => Promise.reject(new Error('提示词文件有误')) },
    });
    expect(broken).toMatchObject({ result: { outcome: 'failed' }, calls: [] });
    expect(broken.entries).toMatchObject([
      { level: 'warn', msg: 'title.prompt_failed', fields: { conversationId: broken.id } },
    ]);
  });
});

describe('模型的输出', () => {
  const titled = (text: string) => ({ outcome: 'titled', text });
  const noTopic = { outcome: 'no-topic' };
  const failed = { outcome: 'failed' };
  it.each<[what: string, output: string, result: object, limit?: number]>([
    ['原样', '北京周末天气', titled('北京周末天气')],
    [
      '取第一个不是空白的行，空白合成一个',
      '\n  \n Node  端口\t占用 \n说明',
      titled('Node 端口 占用'),
    ],
    ['去掉引号，句号在外面', '「北京周末天气」。', titled('北京周末天气')],
    ['去掉引号，句号在里面', '"北京周末天气."', titled('北京周末天气')],
    ['首尾的引号不是一对', '《三体》和《球状闪电》', titled('《三体》和《球状闪电》')],
    ['没有主题', '「无」。', noTopic],
    ['12 字以上、40 字以内的照收', '😀'.repeat(40), titled('😀'.repeat(40))],
    ['超过 40 字', '字'.repeat(41), failed],
    // 真模型写过的两句：50 个字符、71 个字符
    [
      '英文、数字按半个字算，不到 40 字的照收',
      'Kubernetes HPA release notes 的 breaking changes 检查',
      titled('Kubernetes HPA release notes 的 breaking changes 检查'),
    ],
    [
      '英文、数字按半个字算，仍超过 40 字',
      '建三个定时任务：每天8点看天气、周五17点整理群内推荐书目并选共读、周一10点查Kubernetes HPA新breaking changes',
      failed,
    ],
    ['上限大时照三倍放宽', '字'.repeat(150), titled('字'.repeat(150)), 50],
    ['超过三倍', '字'.repeat(151), failed, 50],
    ['空的', ' \n ', failed],
    ['整理以后是空的', '「」。', failed],
  ])('%s', async (_, output, expected, limit = 12) => {
    const { result, calls, entries } = await run(gistModel(answer(output)), { limit });

    expect(result).toEqual(expected);
    expect(calls).toMatchObject([
      { purpose: 'title', outcome: expected === failed ? 'empty' : 'completed' },
    ]);
    expect(logsOf(entries, 'title.end')).toMatchObject([
      { level: expected === failed ? 'warn' : 'info', fields: { outcome: result.outcome } },
    ]);
  });
});

describe('拒收、超时、中止', () => {
  it('拒收后去掉关思考的参数再发一次，算同一次调用；仍被拒收算失败', async () => {
    const rejected = httpError(400, { retryable: false });
    const model = gistModel(rejected, answer('北京周末天气'));
    const { result, calls } = await run(model);
    expect(result).toEqual({ outcome: 'titled', text: '北京周末天气' });
    expect(model.doStreamCalls[1]?.providerOptions).toBeUndefined();
    expect(promptOf(model, 1)).toEqual(promptOf(model, 0));
    expect(calls).toMatchObject([{ purpose: 'title', attempts: 2, outcome: 'completed' }]);

    const again = await run(gistModel(rejected, rejected));
    expect(again.result).toEqual({ outcome: 'failed' });
    expect(again.calls).toMatchObject([
      { purpose: 'title', attempts: 2, outcome: 'failed', error: 'APICallError 400' },
    ]);
  });

  it.each([
    ['内容过滤', contentFiltered()],
    ['余额不足回的 400', outOfQuota(400)],
  ])('%s不算拒收：不去掉参数重发，算失败', async (_name, refused) => {
    const { result, calls } = await run(gistModel(refused));
    expect(result).toEqual({ outcome: 'failed' });
    expect(calls).toMatchObject([{ purpose: 'title', attempts: 1, outcome: 'failed' }]);
  });

  it('到了时限算失败；调用方中止算被中止', async () => {
    const late = await run(gistModel('hang'), { timeoutMs: 20 });
    expect(late.result).toEqual({ outcome: 'failed' });
    expect(late.calls).toMatchObject([
      { purpose: 'title', outcome: 'failed', error: 'TimeoutError' },
    ]);

    const controller = new AbortController();
    const model = gistModel('hang');
    const running = run(model, { abortSignal: controller.signal });
    await until(() => model.doStreamCalls.length === 1);
    controller.abort();
    const stopped = await running;
    expect(stopped.result).toEqual({ outcome: 'aborted' });
    expect(stopped.calls).toMatchObject([{ purpose: 'title', outcome: 'aborted' }]);
    expect(logsOf(stopped.entries, 'title.end')).toMatchObject([
      { level: 'info', fields: { outcome: 'aborted' } },
    ]);
  });
});

it('记账和日志：模型调用表一行，用途是 title；开始、结束各一行，带着调用方另给的几项，不写文字和概括的内容', async () => {
  const model = gistModel(answer('北京周末天气', usage({ input: 120, output: 5 })));
  const { id, storage, calls, entries } = await run(model, { logFields: { taskId: 3 } });

  expect(calls).toMatchObject([
    { purpose: 'title', attempts: 1, steps: 1, toolCalls: 0, inputTokens: 120, outputTokens: 5 },
  ]);
  const { tokensByPurpose } = await storage.callSummary('2000-01-01T00:00:00.000Z');
  expect(tokensByPurpose.title).toEqual({ inputTokens: 120, cacheReadTokens: 0, outputTokens: 5 });

  const same = { conversationId: id, taskId: 3, modelId: 'mock-model-id' };
  expect(logsOf(entries, 'title.start').map(({ fields }) => fields)).toEqual([same]);
  expect(logsOf(entries, 'title.end').map(({ fields }) => fields)).toEqual([
    {
      ...same,
      durationMs: expect.any(Number),
      attempts: 1,
      usage: { input: 120, output: 5, total: 125 },
      finishReason: 'stop',
      outcome: 'titled',
    },
  ]);
  expect(JSON.stringify(entries)).not.toMatch(/北京|伞/);
});

it('请求记录：拒收的、重发的各一条，用途是 title，不记第几步', async () => {
  const requestLog = openRequestLog({
    path: ':memory:',
    fileStore: createMemoryFileStore(),
    retentionDays: 0,
  });
  const chunk = { choices: [{ index: 0, delta: { content: '标题' }, finish_reason: 'stop' }] };
  const responses = [
    new Response('{}', { status: 400 }),
    new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
      headers: { 'content-type': 'text/event-stream' },
    }),
  ];
  const recorder = createRequestRecorder({
    log: requestLog,
    logger: silentLogger,
    secrets: createSecrets([]),
    fetch: () => Promise.resolve(responses.shift()!),
  });
  const { id, result } = await run(
    createModel({ baseURL: 'http://fake.test/v1', modelId: 'm', fetch: recorder.fetch }),
  );
  await recorder.flush();
  const records = await requestLog.list({}, {});
  await requestLog.close();

  expect(result).toEqual({ outcome: 'titled', text: '标题' });
  const same = { conversationId: id, purpose: 'title', replyId: undefined, step: undefined };
  expect(records).toMatchObject([
    { ...same, attempt: 1, outcome: 'failed', body: { thinking: { type: 'disabled' } } },
    { ...same, attempt: 2, outcome: 'completed' },
  ]);
  expect(records[1]!.body).not.toHaveProperty('thinking');
});
