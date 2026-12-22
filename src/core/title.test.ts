import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it } from 'vitest';
import {
  createMemoryFileStore,
  createMemoryStorage,
  createModel,
  createRequestRecorder,
  createSecrets,
  generateTitle,
  openRequestLog,
  silentLogger,
  type TitleMessage,
  type TitleSettings,
} from './index.js';
import { fixture, testPrompts } from './test-prompts.js';
import {
  answer,
  hangUntilAbort,
  httpError,
  logsOf,
  promptOf,
  recordingLogger,
  until,
  usage,
  type StreamPart,
} from './test-kit.js';

// 标题：另开的请求的样子、模型的输出怎么整理、拒收后重发、超时和中止、记账和日志

const prompts = testPrompts('你是测试助手');
const talk: TitleMessage[] = [
  { role: 'user', text: '明天去北京，要带伞吗' },
  { role: 'assistant', text: '后天有小雨，带一把折叠伞' },
];

/** 依次照 replies 回的模型；'hang' 是一直不回，到请求被中止 */
function titleModel(...replies: Array<StreamPart[] | Error | 'hang'>): MockLanguageModelV4 {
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

/** 新建一个会话，对 messages 生成一次标题（不重试） */
async function run(
  model: TitleSettings['model'],
  messages: readonly TitleMessage[] = talk,
  options: Partial<Pick<Parameters<typeof generateTitle>[0], 'prompts' | 'timeoutMs'>> & {
    abortSignal?: AbortSignal;
  } = {},
) {
  const storage = createMemoryStorage();
  const id = await storage.createConversation({ platform: 'web' });
  const store = await storage.openConversation(id);
  const { logger, entries } = recordingLogger();
  const result = await generateTitle({
    conversationId: id,
    store,
    messages,
    prompts,
    settings: { model, maxRetries: 0 },
    logger,
    ...options,
  });
  return { id, storage, result, calls: await store.calls(), entries };
}

describe('请求', () => {
  it('instructions 是标题的提示词，只有一条 user 消息：每条写明谁说的、空一行隔开，最多取前 1000 个字；没有工具、关思考、最多输出 1000 token', async () => {
    const model = titleModel(answer('标题'));
    // 表情是两个码元，按码点数正好 1000 个；第三条多一个字
    const full = '😀'.repeat(1000);
    await run(model, [
      { role: 'user', text: '第一句\n第二行' },
      { role: 'assistant', text: full },
      { role: 'user', text: `${full}多` },
    ]);

    expect(model.doStreamCalls).toHaveLength(1);
    expect(promptOf(model, 0)).toEqual([
      { role: 'system', text: fixture('title.md') },
      { role: 'user', text: `用户：第一句\n第二行\n\n助手：${full}\n\n用户：${full}…` },
    ]);
    const call = model.doStreamCalls[0]!;
    expect(call.tools).toBeUndefined();
    expect(call.providerOptions).toEqual({ openaiCompatible: { thinking: { type: 'disabled' } } });
    expect(call.maxOutputTokens).toBe(1000);
  });

  it('不发请求、不记模型调用：对话一条都没有时当作没有主题；提示词有误时算失败', async () => {
    const empty = await run(titleModel(), []);
    expect(empty).toMatchObject({ result: { outcome: 'no-topic' }, calls: [] });

    const broken = await run(titleModel(), talk, {
      prompts: { load: () => Promise.reject(new Error('提示词文件有误')) },
    });
    expect(broken).toMatchObject({ result: { outcome: 'failed' }, calls: [] });
    expect(broken.entries).toMatchObject([
      { level: 'warn', msg: 'title.prompt_failed', fields: { conversationId: broken.id } },
    ]);
  });
});

describe('模型的输出', () => {
  const titled = (title: string) => ({ outcome: 'titled', title });
  const noTopic = { outcome: 'no-topic' };
  const failed = { outcome: 'failed' };
  it.each<[what: string, output: string, result: object]>([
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
    ['空的', ' \n ', failed],
    ['整理以后是空的', '「」。', failed],
  ])('%s', async (_, output, expected) => {
    const { result, calls, entries } = await run(titleModel(answer(output)));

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
    const model = titleModel(rejected, answer('北京周末天气'));
    const { result, calls } = await run(model);
    expect(result).toEqual({ outcome: 'titled', title: '北京周末天气' });
    expect(model.doStreamCalls[1]?.providerOptions).toBeUndefined();
    expect(promptOf(model, 1)).toEqual(promptOf(model, 0));
    expect(calls).toMatchObject([{ purpose: 'title', attempts: 2, outcome: 'completed' }]);

    const again = await run(titleModel(rejected, rejected));
    expect(again.result).toEqual({ outcome: 'failed' });
    expect(again.calls).toMatchObject([
      { purpose: 'title', attempts: 2, outcome: 'failed', error: 'APICallError 400' },
    ]);
  });

  it('到了时限算失败；调用方中止算被中止', async () => {
    const late = await run(titleModel('hang'), talk, { timeoutMs: 20 });
    expect(late.result).toEqual({ outcome: 'failed' });
    expect(late.calls).toMatchObject([
      { purpose: 'title', outcome: 'failed', error: 'TimeoutError' },
    ]);

    const controller = new AbortController();
    const model = titleModel('hang');
    const running = run(model, talk, { abortSignal: controller.signal });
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

it('记账和日志：模型调用表一行，token 算在生成标题里；开始、结束各一行，不写对话和标题的内容', async () => {
  const model = titleModel(answer('北京周末天气', usage({ input: 120, output: 5 })));
  const { id, storage, calls, entries } = await run(model);

  expect(calls).toMatchObject([
    { purpose: 'title', attempts: 1, steps: 1, toolCalls: 0, inputTokens: 120, outputTokens: 5 },
  ]);
  const { tokensByPurpose } = await storage.callSummary('2000-01-01T00:00:00.000Z');
  expect(tokensByPurpose.title).toEqual({ inputTokens: 120, cacheReadTokens: 0, outputTokens: 5 });

  const same = { conversationId: id, modelId: 'mock-model-id' };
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

  expect(result).toEqual({ outcome: 'titled', title: '标题' });
  const same = { conversationId: id, purpose: 'title', replyId: undefined, step: undefined };
  expect(records).toMatchObject([
    { ...same, attempt: 1, outcome: 'failed', body: { thinking: { type: 'disabled' } } },
    { ...same, attempt: 2, outcome: 'completed' },
  ]);
  expect(records[1]!.body).not.toHaveProperty('thinking');
});
