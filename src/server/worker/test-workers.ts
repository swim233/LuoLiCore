import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { APICallError, simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { expect } from 'vitest';
import { z } from 'zod';
import {
  defineTool,
  silentLogger,
  type Message,
  type ReplyOptions,
  type Storage,
  type ToolContext,
  type ToolDefinition,
  type Trigger,
} from '../../core/index.js';
import { fixture } from '../../core/test-prompts.js';
import { closeAll } from '../../net/test-server.js';
import type { ServiceDefinition } from '../../plugin-api.js';
import { createHistoryIndex, type HistoryIndex } from '../history/indexer.js';
import { openSearchDb } from '../history/search-db.js';
import type { LocationDb } from '../location/location-db.js';
import type { AddressSource } from '../location/service.js';
import { declarePlugin } from '../plugin-host/declaration.js';
import { formatShort } from '../tasks/schedule.js';
import {
  fakeClock,
  finish,
  gate,
  readAll,
  testConfig,
  testPluginDeps,
  testPlugins,
  testService,
  testStorage,
  waitUntil,
  type StreamPart,
} from '../test-kit.js';
import type { WorkersDb } from './workers-db.js';

// worker 的测试共用的：经真的服务装配（testService，接法同 main.ts）、mock 模型。同一个 mock 模型既是洛璃也是 worker，照
// 请求的 system 分开写脚本。看的是模型收到的请求、历史、记账、任务和记忆

const cleanups: Array<() => Promise<unknown> | unknown> = [];

/** 登记一件测试结束时要做的（倒着做） */
export function onCleanup(cleanup: () => Promise<unknown> | unknown): void {
  cleanups.push(cleanup);
}

/** 在 afterEach 里调用：收掉这个测试装的服务、临时目录、本地 HTTP 服务 */
export async function cleanUp(): Promise<void> {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await closeAll();
}

export type CallOptions = MockLanguageModelV4['doStreamCalls'][number];

export const alice: Trigger = { author: { id: 'u-alice', name: 'Alice' }, messageId: 'm1' };
export const bob: Trigger = { author: { id: 'u-bob', name: 'Bob' }, messageId: 'm2' };

/** worker 的指令（固定副本，填好字数）：请求的 system 以它开头的就是 worker 的（能存文本文件时末尾多一句） */
export const workerSystem = fixture('worker.md').replace('{{maxChars}}', '2000');
const systemOf = ({ prompt }: CallOptions) =>
  prompt[0]?.role === 'system' ? prompt[0].content : '';
export const isWorker = (options: CallOptions) => systemOf(options).startsWith(workerSystem);
export const namesOf = (options: CallOptions | undefined) =>
  (options?.tools ?? []).map(({ name }) => name);

// ---- 模型的输出 ----

export const say = (text: string): StreamPart[] => [
  { type: 'text-start', id: 't' },
  { type: 'text-delta', id: 't', delta: text },
  { type: 'text-end', id: 't' },
  finish(),
];
let callIds = 0;
export const call = (...list: Array<[tool: string, input: unknown]>): StreamPart[] => [
  ...list.map(([toolName, input]): StreamPart => ({
    type: 'tool-call',
    toolCallId: `call-${++callIds}`,
    toolName,
    input: JSON.stringify(input),
  })),
  finish('tool-calls'),
];
export const dispatch = (...inputs: Array<{ instructions: string; requested_by?: string }>) =>
  call(...inputs.map((input): [string, unknown] => ['run_worker', input]));

export type Step = StreamPart[] | Error;

/**
 * 洛璃照 main 依次回（用完了回答「好」），worker 照工作说明从 workers 里找它的脚本依次回（用完了、没写的回答
 * 「做完了」）；脚本里的函数在请求到的时候调用，拿得到这次请求
 */
export function scripted({
  main,
  workers = {},
}: {
  main: Array<Step | ((options: CallOptions) => Step)>;
  workers?: Record<string, Array<Step | ((options: CallOptions) => Step | Promise<Step>)>>;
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
        step = typeof next === 'function' ? await next(options) : next;
      } else {
        const next = main[index++] ?? say('好');
        step = typeof next === 'function' ? next(options) : next;
      }
      if (step instanceof Error) throw step;
      return { stream: simulateReadableStream({ chunks: step }) };
    },
  });
}

export const refused = (statusCode: number) =>
  new APICallError({
    message: '服务端说的话',
    url: 'https://example.invalid/v1',
    requestBodyValues: {},
    statusCode,
    isRetryable: false,
  });

// ---- 装一套 ----

export const plain = (name: string, run: (ctx: ToolContext) => unknown = () => `${name} 的结果`) =>
  defineTool({
    name,
    description: `工具 ${name}`,
    input: z.object({}),
    execute: async (_input, ctx) => run(ctx),
  });

/**
 * 照 main.ts 装一套：一个插件带着 tools、services，worker 的开关默认开着；removeTools 是回复前的钩子去掉的工具，hook 是
 * 自己写的钩子；history 时装上检索历史消息的索引（没有语义）；clock 是任务服务、worker 那一层用的假时钟；gists 是生成标题、
 * 摘要用的模型，不给时不生成。storage、workersDb、webDbPath、workerFilesDir、conversationId 给了时接着用（当作核心服务
 * 重启），否则都是新的
 */
export async function setup({
  model,
  tools = [plain('alpha'), plain('beta')],
  services = [],
  env = {},
  removeTools,
  hook = removeTools && (async () => ({ removeTools })),
  history = false,
  clock,
  storage = testStorage(),
  gists,
  workersDb,
  webDbPath,
  workerFilesDir,
  platform = 'web',
  conversationId,
  locationDb,
  address,
}: {
  model: MockLanguageModelV4;
  tools?: ToolDefinition[];
  services?: ServiceDefinition[];
  env?: Record<string, string>;
  removeTools?: string[];
  hook?: ReplyOptions['prepare'];
  history?: boolean;
  clock?: ReturnType<typeof fakeClock>;
  storage?: Storage;
  gists?: MockLanguageModelV4;
  workersDb?: WorkersDb;
  webDbPath?: string;
  workerFilesDir?: string;
  platform?: string;
  conversationId?: string;
  locationDb?: LocationDb;
  address?: AddressSource;
}) {
  const dir = mkdtempSync(join(tmpdir(), 'luoli-worker-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const prepared = testPlugins([declarePlugin({ name: 'fake', tools, services })]);
  const parsed = testConfig({
    dir,
    env: { LUOLI_MAX_RETRIES: '0', ...env },
    pluginSettings: prepared.settings,
  });
  let index: HistoryIndex | undefined;
  if (history) {
    index = createHistoryIndex({
      db: openSearchDb(join(dir, 'search.db')),
      storage,
      logger: silentLogger,
    });
    cleanups.push(() => index!.close());
  }
  const deps = testPluginDeps();
  const service = await testService({
    model,
    storage,
    settings: { current: parsed.settings, startup: parsed.startup },
    plugins: { prepared, env: parsed.env, ...deps },
    sendFiles: { requester: deps.requester },
    workerFilesDir: workerFilesDir ?? join(dir, 'worker-files'),
    ...(index ? { history: { index } } : {}),
    ...(clock ? { clock, now: () => clock.now() } : {}),
    ...(gists ? { gists } : {}),
    ...(workersDb ? { workersDb } : {}),
    ...(webDbPath ? { webDbPath } : {}),
    ...(locationDb ? { locationDb } : {}),
    ...(address ? { address } : {}),
  });
  cleanups.push(() => service.gists?.close());
  cleanups.push(() => service.sessions!.close(0, 300));
  cleanups.push(() => service.tasks!.stop());
  const id =
    conversationId ?? (await service.storage.createConversation({ platform, title: '读书会' }));
  const conversation = await service.sessions!.open(id);
  const store = await service.storage.openConversation(id);
  /** 记一条消息，回复到结束；返回写进历史的那条回复 */
  const round = async (options: ReplyOptions = { triggers: [alice] }) => {
    await conversation.append({ author: alice.author, text: '帮我查查' });
    await readAll(
      conversation.reply({
        ...options,
        ...(hook ? { prepare: hook } : {}),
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
  return {
    service,
    settings: parsed.settings,
    id,
    conversation,
    store,
    index,
    round,
    requests,
    patch,
  };
}

/** 一条回复里各次工具调用的结果或报错，按先后 */
export const outputsOf = (message: Message) =>
  message.parts.flatMap((part) =>
    'toolCallId' in part
      ? [part.state === 'output-available' ? part.output : 'errorText' in part && part.errorText]
      : [],
  );

/** 一次请求里出现过的 worker 存的文件的编号（带 #），按先后、不重复 */
export const refsIn = (options: CallOptions) => [
  ...new Set(JSON.stringify(options.prompt).match(/#[0-9a-f]{6}(?= |：[^\\n]+（)/g)),
];

/** 拿到的结论：第一行是说明，后面是结论 */
export const concluded = (text: string) =>
  expect.stringMatching(new RegExp(`^说明：.+\\n${text}$`)) as string;

// ---- 转到后台：回复经网页会话的接口，时间是假时钟 ----

export const start = '2026-12-22T08:40:00.000Z';
export const seconds = 1000;
export const minutes = 60 * seconds;

/** 做到放行为止的一步 */
export function held(step: Step = say('做完了')) {
  const { promise, open } = gate();
  let reached = false;
  return {
    step: async () => {
      reached = true;
      await promise;
      return step;
    },
    open,
    reached: () => reached,
  };
}

export type BackgroundOptions = Omit<Parameters<typeof setup>[0], 'model' | 'clock'> & {
  clock?: ReturnType<typeof fakeClock>;
};

/** 装一套，回复都经网页会话的接口；workers 是每个 worker 的脚本，照工作说明认 */
export async function background(
  script: Parameters<typeof scripted>[0],
  options: BackgroundOptions = {},
) {
  const clock = options.clock ?? fakeClock(start);
  const model = scripted(script);
  const s = await setup({
    model,
    ...options,
    clock,
    env: { LUOLI_WEB_NAME: '小明', ...options.env },
  });
  const workers = s.service.workers!;
  onCleanup(() => {
    workers.close();
    return workers.settled();
  });
  const open = (text = '帮我查查') =>
    s.service.request('/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ conversationId: s.id, text }),
    });
  const list = () => s.store.list();
  const events = async () =>
    (await list()).filter(({ metadata }) => metadata?.event?.type.startsWith('worker'));
  const idle = () => !s.service.chats!.busy(s.id);
  return {
    ...s,
    model,
    clock,
    workers,
    list,
    events,
    idle,
    /** 发一条消息，等这次回复结束 */
    async chat(text?: string) {
      const response = await open(text);
      expect(response.status).toBe(200);
      await response.text();
      await waitUntil(idle);
      return (await list()).at(-1)!;
    },
    /** 发一条消息，不等 */
    open,
    /** 等到有 count 条事件、说最后一条的回复也结束 */
    async told(count = 1) {
      await waitUntil(async () => (await events()).length >= count);
      const ref = refIn(textOf((await events()).at(-1)));
      await waitUntil(() =>
        s.requests().main.some(({ prompt }) => eventsIn({ prompt }).some((t) => t.includes(ref))),
      );
      await waitUntil(idle);
      return (await list()).at(-1)!;
    },
    /** 往前走，等定时器引起的事做完 */
    async advance(ms: number) {
      clock.advance(ms);
      await s.service.tasks!.settled();
    },
  };
}

export const textOf = (message: Message | undefined) =>
  (message?.parts ?? []).map((part) => (part.type === 'text' ? part.text : '')).join('');
/** 请求里的各条事件（<event>…</event>，转义以后的） */
export const eventsIn = ({ prompt }: { prompt: unknown }) =>
  JSON.stringify(prompt).match(/<event type=\\"worker\\".*?<\/event>/g) ?? [];
export const promptText = (options: { prompt: unknown } | undefined) =>
  JSON.stringify(options?.prompt);
/** 转到后台的那句结果里的编号 */
export const refIn = (output: unknown) => /#[0-9a-f]{6}/.exec(String(output))![0];
export const short = (iso: string | undefined) => formatShort(new Date(iso!));

export type Running = Awaited<ReturnType<typeof background>>;

/** 发一条消息、派出这几个，都转到后台；返回她那次回复和各个编号 */
export async function toBackground(s: Running, count: number, text?: string) {
  const before = s.requests().workers.length;
  const replying = s.chat(text);
  await waitUntil(() => s.requests().workers.length === before + count);
  await s.advance(60 * seconds);
  const reply = await replying;
  return { reply, refs: outputsOf(reply).map(refIn) };
}

/** 照 main.ts 退出的次序 */
export async function quit(s: Running) {
  s.workers.close();
  await s.service.tasks!.stop();
  s.service.chats!.close();
  await s.service.sessions!.close(0, 300);
  await s.workers.settled();
}
