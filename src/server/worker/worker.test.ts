import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { APICallError, simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createMemoryFileStore,
  defineTool,
  openRequestLog,
  type Message,
  type ReplyOptions,
  type ToolContext,
  type ToolDefinition,
  type Trigger,
} from '../../core/index.js';
import { closeAll } from '../../net/test-server.js';
import { fixture } from '../../core/test-prompts.js';
import { declarePlugin } from '../plugin-host/declaration.js';
import { fakeService } from '../services/test-services.js';
import type { SettingsResponse } from '../types.js';
import {
  assembleTools,
  finish,
  gate,
  readAll,
  testConfig,
  testPluginDeps,
  testPlugins,
  testService,
  waitUntil,
  type StreamPart,
} from '../test-kit.js';

// 分派 worker（run_worker）：经真的服务装配（testService，接法同 main.ts）、mock 模型。同一个 mock 模型既是洛璃也是
// worker，照请求的 system 分开写脚本。看的是模型收到的请求、历史、记账、任务和记忆

const cleanups: Array<() => Promise<unknown> | unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await closeAll();
});

type CallOptions = MockLanguageModelV4['doStreamCalls'][number];

const alice: Trigger = { author: { id: 'u-alice', name: 'Alice' }, messageId: 'm1' };
const bob: Trigger = { author: { id: 'u-bob', name: 'Bob' }, messageId: 'm2' };

/** worker 的指令（固定副本，填好字数）：请求的 system 是它的就是 worker 的 */
const workerSystem = fixture('worker.md').replace('{{maxChars}}', '2000');
const systemOf = ({ prompt }: CallOptions) =>
  prompt[0]?.role === 'system' ? prompt[0].content : '';
const isWorker = (options: CallOptions) => systemOf(options) === workerSystem;
const namesOf = (options: CallOptions | undefined) =>
  (options?.tools ?? []).map(({ name }) => name);

// ---- 模型的输出 ----

const say = (text: string): StreamPart[] => [
  { type: 'text-start', id: 't' },
  { type: 'text-delta', id: 't', delta: text },
  { type: 'text-end', id: 't' },
  finish(),
];
let callIds = 0;
const call = (...list: Array<[tool: string, input: unknown]>): StreamPart[] => [
  ...list.map(([toolName, input]): StreamPart => ({
    type: 'tool-call',
    toolCallId: `call-${++callIds}`,
    toolName,
    input: JSON.stringify(input),
  })),
  finish('tool-calls'),
];
const dispatch = (...inputs: Array<{ instructions: string; requested_by?: string }>) =>
  call(...inputs.map((input): [string, unknown] => ['run_worker', input]));

type Step = StreamPart[] | Error;

/**
 * 洛璃照 main 依次回（用完了回答「好」），worker 照工作说明从 workers 里找它的脚本依次回（用完了、没写的回答
 * 「做完了」）；脚本里的函数在请求到的时候调用
 */
function scripted({
  main,
  workers = {},
}: {
  main: Step[];
  workers?: Record<string, Array<Step | (() => Step | Promise<Step>)>>;
}) {
  let index = 0;
  const taken = new Map<string, number>();
  return new MockLanguageModelV4({
    doStream: async (options) => {
      let step: Step;
      if (isWorker(options)) {
        const text = JSON.stringify(options.prompt[1]);
        const key = Object.keys(workers).find((name) => text.includes(name));
        const at = key === undefined ? 0 : (taken.get(key) ?? 0);
        if (key !== undefined) taken.set(key, at + 1);
        const next = (key === undefined ? undefined : workers[key]![at]) ?? say('做完了');
        step = typeof next === 'function' ? await next() : next;
      } else {
        step = main[index++] ?? say('好');
      }
      if (step instanceof Error) throw step;
      return { stream: simulateReadableStream({ chunks: step }) };
    },
  });
}

const refused = (statusCode: number) =>
  new APICallError({
    message: '服务端说的话',
    url: 'https://example.invalid/v1',
    requestBodyValues: {},
    statusCode,
    isRetryable: false,
  });

// ---- 装一套 ----

const plain = (name: string, run: (ctx: ToolContext) => unknown = () => `${name} 的结果`) =>
  defineTool({
    name,
    description: `工具 ${name}`,
    input: z.object({}),
    execute: async (_input, ctx) => run(ctx),
  });

/** 照 main.ts 装一套：一个插件带着 tools，开关默认开着；removeTools 是回复前的钩子去掉的工具 */
async function setup({
  model,
  tools = [plain('alpha'), plain('beta')],
  env = {},
  removeTools,
}: {
  model: MockLanguageModelV4;
  tools?: ToolDefinition[];
  env?: Record<string, string>;
  removeTools?: string[];
}) {
  const dir = mkdtempSync(join(tmpdir(), 'luoli-worker-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const prepared = testPlugins([declarePlugin({ name: 'fake', tools })]);
  const parsed = testConfig({
    dir,
    env: { LUOLI_WORKER: 'on', LUOLI_MAX_RETRIES: '0', ...env },
    pluginSettings: prepared.settings,
  });
  const service = await testService({
    model,
    settings: { current: parsed.settings, startup: parsed.startup },
    plugins: { prepared, env: parsed.env, ...testPluginDeps() },
  });
  cleanups.push(() => service.sessions!.close(0, 300));
  cleanups.push(() => service.tasks!.stop());
  const id = await service.storage.createConversation({ platform: 'web', title: '读书会' });
  const conversation = await service.sessions!.open(id);
  const store = await service.storage.openConversation(id);
  /** 记一条消息，回复到结束；返回写进历史的那条回复 */
  const round = async (options: ReplyOptions = { triggers: [alice] }) => {
    await conversation.append({ author: alice.author, text: '帮我查查' });
    await readAll(
      conversation.reply({
        ...options,
        ...(removeTools ? { prepare: async () => ({ removeTools }) } : {}),
      }),
    );
    return (await store.list()).at(-1)!;
  };
  const requests = () => ({
    main: model.doStreamCalls.filter((options) => !isWorker(options)),
    workers: model.doStreamCalls.filter(isWorker),
  });
  const patch = async (values: Record<string, unknown>) => {
    const response = await service.request('/api/settings', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ values }),
    });
    expect(response.status).toBe(200);
  };
  return { service, id, conversation, store, round, requests, patch };
}

/** 一条回复里各次工具调用的结果或报错，按先后 */
const outputsOf = (message: Message) =>
  message.parts.flatMap((part) =>
    'toolCallId' in part
      ? [part.state === 'output-available' ? part.output : 'errorText' in part && part.errorText]
      : [],
  );

/** 拿到的结论：第一行是说明，后面是结论 */
const concluded = (text: string) =>
  expect.stringMatching(new RegExp(`^说明：.+\\n${text}$`)) as string;

describe('派一个 worker', () => {
  it('worker 只看得到工作说明；结论前加一行说明交给她，全文进历史；她接着回答', async () => {
    const model = scripted({
      main: [dispatch({ instructions: '查甲' }), say('甲是乙')],
      workers: { 查甲: [call(['alpha', {}]), say('结论：甲是乙')] },
    });
    const { round, requests } = await setup({ model });

    const reply = await round();

    const { main, workers } = requests();
    expect(main).toHaveLength(2);
    expect(workers).toHaveLength(2);
    expect(workers[0]!.prompt).toHaveLength(2);
    expect(JSON.stringify(workers[0]!.prompt)).toContain('查甲');
    expect(JSON.stringify(workers[0]!.prompt)).not.toContain('帮我查查');
    expect(JSON.stringify(workers[0]!.prompt)).not.toContain('读书会');
    expect(outputsOf(reply)).toEqual([concluded('结论：甲是乙')]);
    expect(JSON.stringify(main[1]!.prompt.at(-1))).toContain('结论：甲是乙');
    expect(reply.parts.at(-1)).toMatchObject({ type: 'text', text: '甲是乙' });
  });

  it('同一步里派三个：同时执行，各自拿到自己的结论；一个失败不影响别的', async () => {
    const all = gate();
    let running = 0;
    const together = (step: Step) => async () => {
      if (++running === 3) all.open();
      await all.promise;
      return step;
    };
    const model = scripted({
      main: [
        dispatch({ instructions: '查甲' }, { instructions: '查乙' }, { instructions: '查丙' }),
      ],
      workers: {
        查甲: [together(say('甲的结论'))],
        查乙: [together(refused(500))],
        查丙: [together(say('丙的结论'))],
      },
    });
    const { round, store } = await setup({ model });

    const reply = await round();

    expect(outputsOf(reply)).toEqual([
      concluded('甲的结论'),
      expect.stringContaining('500') as string,
      concluded('丙的结论'),
    ]);
    const rows = (await store.calls()).filter(({ purpose }) => purpose === 'worker');
    expect(rows.map(({ outcome }) => outcome).sort()).toEqual(['completed', 'completed', 'failed']);
    expect(new Set(rows.map(({ replyId }) => replyId)).size).toBe(3);
  });

  it('工作说明超过 4000 字、是空的：报错，不派', async () => {
    const model = scripted({
      main: [dispatch({ instructions: '😀'.repeat(4012) }, { instructions: ' \n' })],
    });
    const { round, requests } = await setup({ model });

    const [tooLong, empty] = outputsOf(await round());
    expect(tooLong).toContain('4012');
    expect(tooLong).toContain('12 字');
    expect(empty).toBe('工作说明不能为空');
    expect(requests().workers).toHaveLength(0);
  });

  it('界面上的摘要是工作说明的开头', async () => {
    const model = scripted({ main: [dispatch({ instructions: '查甲\n第二行' })] });
    const { round, service, id } = await setup({ model });
    await round();

    const response = await service.request(`/api/conversations/${id}/messages`);
    expect(JSON.stringify(await response.json())).toContain('"summary":"查甲 第二行"');
  });
});

describe('worker 的工具', () => {
  const withheld = ['run_worker', 'send_file', 'send_text_file'];

  it('她此刻能用的，去掉分派 worker 和两个发送文件的；次序照旧', async () => {
    const model = scripted({ main: [dispatch({ instructions: '查甲' })] });
    const { round, requests } = await setup({ model });
    await round();

    const { main, workers } = requests();
    expect(namesOf(main[0])).toEqual(expect.arrayContaining([...withheld, 'alpha', 'add_memory']));
    expect(namesOf(main[0]).at(-1)).toBe('run_worker');
    expect(namesOf(workers[0])).toEqual(
      namesOf(main[0]).filter((name) => !withheld.includes(name)),
    );
  });

  it('开关关着的、记忆和图像描述生成的总开关关着时它们的工具、回复前的钩子去掉的，worker 也没有', async () => {
    const model = scripted({ main: [dispatch({ instructions: '查甲' })] });
    const { round, requests } = await setup({
      model,
      tools: [plain('alpha'), plain('beta'), plain('gamma')],
      env: {
        LUOLI_TOOL_ALPHA: 'off',
        LUOLI_MEMORY: 'off',
        LUOLI_IMAGE_CAPTIONS: 'off',
      },
      removeTools: ['beta', 'list_tasks'],
    });
    await round();

    expect(namesOf(requests().workers[0])).toEqual([
      'gamma',
      'create_task',
      'cancel_task',
      'update_task',
    ]);
  });
});

describe('开关 LUOLI_WORKER', () => {
  it('默认关：没有这个工具，别的照旧；运行中打开，下一次回复就有，排在最后；关上又没有', async () => {
    const model = scripted({ main: [] });
    const { round, requests, patch, service } = await setup({ model, env: { LUOLI_WORKER: '' } });
    await round();
    await patch({ LUOLI_WORKER: true });
    await round();
    await patch({ LUOLI_WORKER: null });
    await round();

    const [off, on, again] = requests().main;
    expect(namesOf(off)).not.toContain('run_worker');
    expect(namesOf(on)).toEqual([...namesOf(off), 'run_worker']);
    expect(on!.tools!.slice(0, -1)).toEqual(off!.tools);
    expect(again!.tools).toEqual(off!.tools);

    const settings = (await (await service.request('/api/settings')).json()) as SettingsResponse;
    expect(settings.items.find(({ name }) => name === 'LUOLI_WORKER')).toMatchObject({
      kind: 'switch',
      value: false,
      default: false,
    });
  });

  it('总开关开着，它自己的开关关着：没有这个工具', async () => {
    const model = scripted({ main: [] });
    const { round, requests } = await setup({ model, env: { LUOLI_TOOL_RUN_WORKER: 'off' } });
    await round();

    expect(namesOf(requests().main[0])).not.toContain('run_worker');
  });
});

describe('工具的说明', () => {
  const descriptionOf = (tools: ReturnType<typeof assembleTools>['tools']) =>
    tools!.find(({ definition }) => definition.name === 'run_worker')!.definition.description;

  it('有服务安装着时末尾列出它们和简介，用在什么时候多两条；一个都没有时都没有', () => {
    const without = descriptionOf(assembleTools([]).tools).split('\n');
    const service = declarePlugin({ name: 'a', services: [fakeService()] });
    const lines = descriptionOf(assembleTools([service]).tools).split('\n');

    expect(lines.at(-1)).toBe('- demo（示例服务）：测试用的假服务');
    const items = (list: string[]) => list.filter((line) => line.startsWith('- ')).length;
    // 多出来的是两条用法和一个服务
    expect(items(lines)).toBe(items(without) + 3);
    expect(without.join('\n')).not.toMatch(/服务|监听/);
    expect(without.every((line) => lines.includes(line))).toBe(true);
  });
});

describe('中止', () => {
  it('回复被中止：它派的 worker 跟着中止，执行中的工具收到中止；settled 等到 worker 记完账', async () => {
    let seen: ToolContext | undefined;
    const stuck = plain('stuck', (ctx) => {
      seen = ctx;
      return new Promise(() => {});
    });
    const model = scripted({
      main: [dispatch({ instructions: '查甲' })],
      workers: { 查甲: [call(['stuck', {}])] },
    });
    const { round, store, service } = await setup({ model, tools: [stuck] });
    const controller = new AbortController();
    const replying = round({ triggers: [alice], abortSignal: controller.signal });
    await waitUntil(() => seen !== undefined);
    controller.abort();

    const reply = await replying;
    expect(reply.metadata).toMatchObject({ aborted: true });
    expect(seen!.abortSignal.aborted).toBe(true);
    await service.workers!.settled();
    const rows = await store.calls();
    expect(rows.map(({ purpose, outcome }) => [purpose, outcome]).sort()).toEqual([
      ['reply', 'aborted'],
      ['worker', 'aborted'],
    ]);
  });
});

describe('记账', () => {
  it('worker 的调用记在它自己的 id 下；她的消息里两份用量分开；回复数、耗时不算 worker，今日的总数算上', async () => {
    const model = scripted({
      main: [dispatch({ instructions: '查甲' }, { instructions: '查乙' })],
      workers: { 查甲: [call(['alpha', {}]), say('甲')], 查乙: [refused(500)] },
    });
    const { round, store, service } = await setup({ model });

    const reply = await round();

    // mock 模型每次请求报输入 10、输出 2（test-kit 的 finish）；失败的那个没有结论，不算进去
    const calls = await store.calls();
    const own = calls.find(({ purpose }) => purpose === 'reply')!;
    const done = calls.find((row) => row.purpose === 'worker' && row.outcome === 'completed')!;
    expect(own.replyId).toBe(reply.id);
    expect(done.replyId).not.toBe(reply.id);
    expect(done).toMatchObject({ steps: 2, toolCalls: 1 });
    expect(reply.metadata!.usage).toMatchObject({
      input: own.inputTokens,
      output: own.outputTokens,
    });
    expect(reply.metadata!.toolUsage).toMatchObject({
      input: done.inputTokens,
      output: done.outputTokens,
    });
    expect((await store.toolCalls()).map(({ replyId, tool }) => [replyId, tool]).sort()).toEqual(
      [
        [reply.id, 'run_worker'],
        [reply.id, 'run_worker'],
        [done.replyId, 'alpha'],
      ].sort(),
    );

    const summary = await service.storage.callSummary('2000-01-01T00:00:00.000Z');
    expect(summary).toMatchObject({
      replies: 1,
      failedReplies: 0,
      inputTokens: own.inputTokens! + done.inputTokens!,
      tokensByPurpose: { worker: { inputTokens: done.inputTokens } },
    });
  });

  it('请求记录：worker 的请求用途是 worker，回复 id 是它自己的，步数从 1 数', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'luoli-worker-log-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const requestsPath = join(dir, 'requests.db');
    const event = (delta: object, reason: string | null = null) =>
      `data: ${JSON.stringify({
        id: 'x',
        object: 'chat.completion.chunk',
        created: 0,
        model: 'm',
        choices: [{ index: 0, delta, finish_reason: reason }],
      })}\n\n`;
    const respond = (...events: string[]) =>
      new Response(`${events.join('')}data: [DONE]\n\n`, {
        headers: { 'content-type': 'text/event-stream' },
      });
    const endpoint = (async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as {
        messages: Array<{ role: string; content: string }>;
      };
      const first = body.messages[0]!.content !== workerSystem && body.messages.at(-1)!.role;
      return first === 'user'
        ? respond(
            event({
              role: 'assistant',
              tool_calls: [
                {
                  index: 0,
                  id: 'c1',
                  type: 'function',
                  function: { name: 'run_worker', arguments: '{"instructions":"查甲"}' },
                },
              ],
            }),
            event({}, 'tool_calls'),
          )
        : respond(event({ role: 'assistant', content: '好' }), event({}, 'stop'));
    }) as typeof globalThis.fetch;
    const prepared = testPlugins([]);
    const parsed = testConfig({
      dir,
      env: { LUOLI_WORKER: 'on', LUOLI_MEMORY: 'off' },
      pluginSettings: prepared.settings,
    });
    const service = await testService({
      settings: { current: parsed.settings, endpoint, requestLog: { path: requestsPath } },
      plugins: { prepared, env: parsed.env, ...testPluginDeps() },
    });
    cleanups.push(() => service.tasks!.stop());
    const id = await service.storage.createConversation({ platform: 'web' });
    const conversation = await service.sessions!.open(id);
    await conversation.append({ author: alice.author, text: '查查' });
    await readAll(conversation.reply({ triggers: [alice] }));
    await service.sessions!.close(0, 300);
    await service.requestLogging!.close();

    const store = await service.storage.openConversation(id);
    const workerId = (await store.calls()).find(({ purpose }) => purpose === 'worker')!.replyId;
    const log = openRequestLog({
      path: requestsPath,
      fileStore: createMemoryFileStore(),
      readOnly: true,
    });
    const rows = await log.list();
    log.close();
    const replyId = (await store.list()).at(-1)!.id;
    expect(
      rows
        .map(({ conversationId, purpose, replyId: owner, step }) => [
          conversationId,
          purpose,
          owner,
          step,
        ])
        .sort(),
    ).toEqual(
      [
        [id, 'reply', replyId, 1],
        [id, 'reply', replyId, 2],
        [id, 'worker', workerId, 1],
      ].sort(),
    );
  });
});

describe('上限合在一起算', () => {
  const add = (from: number, count: number) =>
    call(
      ...Array.from({ length: count }, (_, i): [string, unknown] => [
        'add_memory',
        { content: `第 ${from + i} 条` },
      ]),
    );

  it('一次回复最多改 10 条记忆：她改了 6 条，worker 再改 5 条，第 11 条被拒', async () => {
    const model = scripted({
      main: [add(1, 6), dispatch({ instructions: '记住这些' })],
      workers: { 记住这些: [add(7, 5)] },
    });
    const { round, service, id, store } = await setup({ model });
    await round();

    expect(await service.storage.listMemories(id)).toHaveLength(10);
    const rows = await store.toolCalls();
    expect(rows.filter(({ tool }) => tool === 'add_memory').map(({ outcome }) => outcome)).toEqual([
      ...Array<string>(10).fill('completed'),
      'failed',
    ]);
  });

  it('两个 worker 同时改记忆：合起来不超', async () => {
    const model = scripted({
      main: [dispatch({ instructions: '查甲' }, { instructions: '查乙' })],
      workers: { 查甲: [add(1, 7)], 查乙: [add(11, 7)] },
    });
    const { round, service, id } = await setup({ model });
    await round();

    expect(await service.storage.listMemories(id)).toHaveLength(10);
  });
});

describe('是谁要求的', () => {
  // 明天（本机时区）的一次性任务
  const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const [month, day] = [tomorrow.getMonth() + 1, tomorrow.getDate()].map((n) =>
    String(n).padStart(2, '0'),
  );
  const at = `${tomorrow.getFullYear()}-${month}-${day} 23:59`;
  const task = { action: '提醒交周报', kind: 'once', at };

  it('worker 里创建的任务，创建人是触发这次回复的人', async () => {
    const model = scripted({
      main: [dispatch({ instructions: '建任务' })],
      workers: { 建任务: [call(['create_task', task])] },
    });
    const { round, service, id, store } = await setup({ model });
    await round();

    expect((await store.toolCalls()).find(({ tool }) => tool === 'create_task')).toMatchObject({
      outcome: 'completed',
    });
    const [created] = await service.storage.listTasks({ conversationId: id });
    expect(created).toMatchObject({ source: { author: alice.author, messageId: 'm1' } });
  });

  it('几个人一起触发：requested_by 写了谁，就只把谁的交给 worker；uid、名字都认', async () => {
    const model = scripted({
      main: [
        dispatch(
          { instructions: '建任务甲', requested_by: 'u-bob' },
          { instructions: '建任务乙', requested_by: 'Alice' },
        ),
      ],
      workers: {
        建任务甲: [call(['create_task', { ...task, action: '甲' }])],
        建任务乙: [call(['create_task', { ...task, action: '乙' }])],
      },
    });
    const { round, service, id } = await setup({ model });
    await round({ triggers: [alice, bob] });

    const tasks = await service.storage.listTasks({ conversationId: id });
    expect(
      Object.fromEntries(tasks.map(({ action, source }) => [action, source.author.name])),
    ).toEqual({ 甲: 'Bob', 乙: 'Alice' });
  });

  it('没写时全部交下去；写了认不出的人：报错，不派', async () => {
    let triggers: readonly Trigger[] | undefined;
    const alpha = plain('alpha', (ctx) => {
      triggers = ctx.triggers;
      return '好';
    });
    const model = scripted({
      main: [
        dispatch({ instructions: '查甲' }),
        dispatch({ instructions: '查乙', requested_by: 'Carol' }),
      ],
      workers: { 查甲: [call(['alpha', {}])] },
    });
    const { round, requests } = await setup({ model, tools: [alpha] });
    const reply = await round({ triggers: [alice, bob] });

    expect(triggers).toEqual([alice, bob]);
    expect(outputsOf(reply)[1]).toBe(
      'requested_by 与本次触发的人不匹配：Alice（uid u-alice）、Bob（uid u-bob）',
    );
    expect(requests().workers).toHaveLength(2);
  });
});
