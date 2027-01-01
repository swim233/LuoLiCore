import { MockLanguageModelV4 } from 'ai/test';
import { afterAll, afterEach, beforeAll, expect, vi } from 'vitest';
import {
  silentLogger,
  ToolError,
  type Message,
  type Storage,
  type ToolContext,
  type ToolDefinition,
  type Trigger,
} from '../../core/index.js';
import { createRequester } from '../../net/index.js';
import { closeAll, onClose, onlyLoopback, serve, type Handler } from '../../net/test-server.js';
import type { ServiceDefinition } from '../../plugin-api.js';
import { openFeedsDb, type FeedsDb } from '../feeds-db.js';
import { plainCredentials } from '../credentials.js';
import { installServices } from '../services/install.js';
import { createServiceLayer, type ServiceLayer } from '../services/layer.js';
import { fakeService } from '../services/test-services.js';
import { createServiceTools } from '../services/tools.js';
import type { SessionEvents } from '../session-events.js';
import type { TaskService } from '../tasks/service.js';
import type { TaskDue } from '../tasks/due.js';
import { createTaskTools } from '../tasks/tools.js';
import { fakeClock, testService } from '../test-kit.js';
import type { LiveEvent } from '../types.js';
import { createMonitorDoc } from './docs.js';
import { createReadFeedTool, createTryMonitorTool } from './tools.js';

// 监听的测试用的东西：真的服务层（请求器只放行 127.0.0.1，feeds.db 在内存里），本地 HTTP 服务当假的
// 外部服务，都在 closeAll（src/net/test-server.ts）时关掉；带监听的核心服务（假时钟、mock 模型），
// 和几个测试共用的小工具

/** 装上这些服务，建服务层 */
export function layerFor(definitions: ServiceDefinition[]) {
  const installed = installServices(definitions, plainCredentials({}), {
    logger: silentLogger,
    report: () => {},
  });
  if (!installed.ok) throw new Error(installed.error);
  const feeds = openFeedsDb(':memory:');
  const requester = createRequester({ isBlocked: onlyLoopback });
  onClose(async () => {
    await requester.close();
    feeds.close();
  });
  const layer = createServiceLayer({
    services: installed.services,
    feeds,
    requester,
    logger: silentLogger,
  });
  return { layer, feeds };
}

/**
 * 起一个本地服务，所有路径都回 200 和 body（手写的 JSON 原文，或者每次现算）；返回服务层和收到的请求。
 * 服务就是 fakeService 那个 demo（接口 item、search，最短间隔 60 秒），overrides 覆盖它的声明
 */
export async function serving(
  body: string | (() => string),
  {
    contentType = 'application/json',
    overrides = {},
  }: { contentType?: string; overrides?: Partial<ServiceDefinition> } = {},
) {
  const handler: Handler = (_request, response) => {
    response.writeHead(200, { 'content-type': contentType });
    response.end(typeof body === 'string' ? body : body());
  };
  return servingWith(handler, overrides);
}

/** 同 serving，由 handler 决定怎么回 */
export async function servingWith(handler: Handler, overrides: Partial<ServiceDefinition> = {}) {
  const server = await serve(handler);
  const { layer, feeds } = layerFor([fakeService({ baseUrl: server.origin, ...overrides })]);
  return { layer, feeds, server };
}

// ─── 带监听的核心服务 ───────────────────────────────────────────────────

/** 假时钟的起点：上海 2026-11-09 21:30（周一） */
export const start = '2026-11-09T13:30:00.000Z';
export const minute = 60_000;

/** 这个测试文件里时间按上海（UTC+8），跑完改回原来的 TZ。在测试文件的最外层调 */
export function useShanghaiTime(): void {
  let originalTz: string | undefined;
  beforeAll(() => {
    originalTz = process.env.TZ;
    process.env.TZ = 'Asia/Shanghai';
  });
  afterAll(() => {
    if (originalTz === undefined) delete process.env.TZ;
    else process.env.TZ = originalTz;
  });
}

/**
 * 每条用例结束时要做的清理：用例（和 monitorService）往返回的数组里放，结束时倒着做完，再关掉本地服务
 * （closeAll）。在测试文件的最外层调
 */
export function cleanupAfterEach(): Array<() => unknown> {
  const cleanups: Array<() => unknown> = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
    await closeAll();
  });
  return cleanups;
}

export const alice = { id: 'u-alice', name: 'Alice' };
/** Alice 的一条消息（默认是 m-src）：让建任务的触发者 */
export const trigger = (messageId = 'm-src'): Trigger => ({ author: alice, messageId });

type StreamResult = Awaited<ReturnType<MockLanguageModelV4['doStream']>>;
export type StreamPart = StreamResult['stream'] extends ReadableStream<infer P> ? P : never;

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 2, text: 2, reasoning: undefined },
};

/** 模型回一句话的那几段 */
export const answer = (text: string): StreamPart[] => [
  { type: 'text-start', id: 't' },
  { type: 'text-delta', id: 't', delta: text },
  { type: 'text-end', id: 't' },
  { type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage },
];

/** 每次请求都回一句话 */
export function replying(text = '好的'): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    doStream: async () => ({
      stream: new ReadableStream<StreamPart>({
        start(controller) {
          for (const part of answer(text)) controller.enqueue(part);
          controller.close();
        },
      }),
    }),
  });
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function waitUntil(
  check: () => boolean,
  what = '条件',
  timeoutMs = 3000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`等待${what}超时`);
    await sleep(5);
  }
}

/** 一条消息的文字 */
export const textOf = (message: Message) =>
  message.parts.map((part) => (part.type === 'text' ? part.text : '')).join('');

/**
 * 起一个带监听的核心服务（testService：任务工具开着，任务服务的时钟是从 at 起的假时钟，服务层和 feeds.db 用给的），
 * 退出时的清理放进 cleanups。另外给出：
 * - call、run、refused、summary：直接调工具、看界面摘要（工具照服务装配的那几个造：服务的两个工具、任务工具、
 *   try_monitor、read_feed），ctx 照核心给的样子，触发者默认是 Alice 的一条消息；
 * - advance：往前走 ms，等定时器、查的请求、处理都做完；
 * - messages、kinds：会话里的消息（核心存的原样）、各条的种类（事件写类型，其余写角色）；
 * - lives：推给面板的 live 事件（broadcast 被 spy 着，照常推出去）
 */
export async function monitorService({
  model,
  layer,
  feeds,
  storage,
  at = start,
  cleanups,
}: {
  model: MockLanguageModelV4;
  layer: ServiceLayer;
  feeds: FeedsDb;
  storage?: Storage;
  at?: string;
  cleanups: Array<() => unknown>;
}) {
  const clock = fakeClock(at);
  const service = await testService({
    model,
    taskTools: true,
    clock,
    now: () => clock.now(),
    monitors: { layer, feeds },
    ...(storage ? { storage } : {}),
  });
  const tasks = service.tasks!;
  cleanups.push(() => service.sessions!.close(0, 300));
  cleanups.push(() => tasks.stop());
  const tools: Record<string, ToolDefinition> = Object.fromEntries(
    [
      ...createServiceTools(layer, { monitorDoc: createMonitorDoc() }),
      ...createTaskTools(() => tasks, { monitors: { services: layer.services } }),
      createTryMonitorTool({ layer, checkConversation: (id) => tasks.allows(id) }),
      createReadFeedTool({ tasks: () => tasks }),
    ].map((tool) => [tool.name, tool]),
  );
  async function call(
    tool: ToolDefinition,
    input: unknown,
    conversationId: string,
    triggers: Trigger[] = [trigger()],
  ): Promise<string> {
    const ctx: ToolContext = {
      conversation: { id: conversationId },
      replyId: 'r1',
      triggers,
      abortSignal: new AbortController().signal,
      logger: silentLogger,
      env: {},
    };
    return (await tool.execute(tool.input.parse(input), ctx)) as string;
  }
  const run = (name: string, input: unknown, conversationId: string, triggers?: Trigger[]) =>
    call(tools[name]!, input, conversationId, triggers);
  /** 调工具，应当以错误结果（ToolError）结束：返回错误的文字 */
  async function refused(...args: Parameters<typeof run>): Promise<string> {
    try {
      await run(...args);
    } catch (error) {
      expect(error).toBeInstanceOf(ToolError);
      return (error as ToolError).message;
    }
    throw new Error('应当以错误结果结束');
  }
  /** 工具的界面摘要（ADR-0019） */
  function summary(name: string, input: unknown, output?: unknown): string | undefined {
    const tool = tools[name]!;
    return tool.summary!({ input: tool.input.parse(input), output });
  }
  async function advance(ms: number): Promise<void> {
    clock.advance(ms);
    await tasks.settled();
  }
  async function messages(conversationId: string): Promise<Message[]> {
    return (await service.storage.openConversation(conversationId)).list();
  }
  async function kinds(conversationId: string) {
    return (await messages(conversationId)).map((m) => m.metadata?.event?.type ?? m.role);
  }
  const broadcast = vi.spyOn(service.events, 'broadcast');
  const lives = () =>
    broadcast.mock.calls.flatMap(([name, data]) => (name === 'live' ? [data as LiveEvent] : []));
  return {
    ...service,
    tasks,
    clock,
    model,
    call,
    run,
    refused,
    summary,
    advance,
    messages,
    kinds,
    lives,
  };
}

/** Telegram 还没连上：它的会话里查到的先放着。返回 connect：连上，等放着的说完；交给它的都在 delivered 里 */
export function notConnected({
  tasks,
  sessionEvents,
}: {
  tasks: TaskService;
  sessionEvents: SessionEvents;
}) {
  const delivered: TaskDue[] = [];
  sessionEvents.expect('telegram');
  return {
    delivered,
    async connect(): Promise<void> {
      sessionEvents.register('telegram', {
        deliver: (due) => void delivered.push(due),
        accepts: () => true,
      });
      await tasks.settled();
    },
  };
}
