import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TelegramChat, TelegramUser } from '@chat-adapter/telegram';
import { APICallError, simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import type { Context } from 'cordis';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineTool, installTools, ToolError, type ToolDefinition } from '../../core/index.js';
import { closeAll, type Handler } from '../../net/test-server.js';
import type {
  AddressQuery,
  AddressResult,
  BeforeReplyContext,
  BeforeReplyResult,
  ConversationOpenEvent,
  IncomingMessageEvent,
  MonitorEvent,
  ReplyEndEvent,
  TaskEvent,
} from '../../plugin-api.js';
import { startFakeTelegram } from '../../telegram/fake-api.js';
import type { TelegramSettings } from '../../telegram/config.js';
import { servingWith } from '../monitors/test-monitors.js';
import { createTaskTools } from '../tasks/tools.js';
import { startTelegramFrontend } from '../telegram.js';
import { fakeClock, recordingLogger, testService } from '../test-kit.js';
import type { CoreAccess } from './core-modules.js';
import { toolSwitchDefinitions, toolSwitchName } from '../settings/plugin-settings.js';
import { installedSettingName } from './host.js';
import { trialPlugins, type PluginTrial } from './trial.js';

// 回复前后的钩子、事件、定时器（ADR-0030）：几个小插件经真的宿主装上，底下是测试服务里真的会话管理、任务服务、网页
// 会话的对话，模型是 ai/test 的 mock。时间按上海（UTC+8）；任务的定时器用假时钟，插件的定时器、钩子的时限是真的时间

let originalTz: string | undefined;
beforeAll(() => {
  originalTz = process.env.TZ;
  process.env.TZ = 'Asia/Shanghai';
});
afterAll(() => {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
});

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await closeAll();
});

/** 假时钟的起点：上海 2026-11-09 21:30（周一） */
const start = '2026-11-09T13:30:00.000Z';
const minute = 60_000;

type StreamResult = Awaited<ReturnType<MockLanguageModelV4['doStream']>>;
type StreamPart = StreamResult['stream'] extends ReadableStream<infer P> ? P : never;
type Prompt = MockLanguageModelV4['doStreamCalls'][number]['prompt'];

const usage = {
  inputTokens: { total: 10, noCache: 8, cacheRead: 2, cacheWrite: undefined },
  outputTokens: { total: 3, text: 3, reasoning: undefined },
};
const finish = (reason: 'stop' | 'tool-calls'): StreamPart => ({
  type: 'finish',
  finishReason: { unified: reason, raw: undefined },
  usage,
});
const answer = (text: string): StreamPart[] => [
  { type: 'text-start', id: 't' },
  { type: 'text-delta', id: 't', delta: text },
  { type: 'text-end', id: 't' },
  finish('stop'),
];
const calls = (...names: string[]): StreamPart[] => [
  ...names.flatMap((name): StreamPart[] => [
    { type: 'tool-input-start', id: `call-${name}`, toolName: name },
    { type: 'tool-input-delta', id: `call-${name}`, delta: '{}' },
    { type: 'tool-input-end', id: `call-${name}` },
    { type: 'tool-call', toolCallId: `call-${name}`, toolName: name, input: '{}' },
  ]),
  finish('tool-calls'),
];

/** 依次给出每次请求的输出（Error 是请求失败）；用完以后都回「好的」 */
function scripted(...attempts: Array<StreamPart[] | Error>): MockLanguageModelV4 {
  let index = 0;
  return new MockLanguageModelV4({
    doStream: async () => {
      const next = attempts[index++] ?? answer('好的');
      if (next instanceof Error) throw next;
      return { stream: simulateReadableStream({ chunks: next }) };
    },
  });
}

/** 一次请求的消息，每条写成「角色: 文字」 */
function requestOf(model: MockLanguageModelV4, index: number): string[] {
  return (model.doStreamCalls[index]!.prompt as Prompt).map((message) => {
    const content =
      typeof message.content === 'string'
        ? message.content
        : message.content
            .map((part) => (part.type === 'text' ? part.text : `<${part.type}>`))
            .join('');
    return `${message.role}: ${content}`;
  });
}
const toolsOf = (model: MockLanguageModelV4, index: number) =>
  (model.doStreamCalls[index]!.tools ?? []).map((tool) => tool.name);

const tool = (name: string, fails = false): ToolDefinition =>
  defineTool({
    name,
    description: `工具 ${name}`,
    input: z.object({}),
    execute: async () => {
      if (fails) throw new ToolError(`${name} 出错了`);
      return `${name} 的结果`;
    },
  });

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + 3000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`等待${what}超时`);
    await sleep(5);
  }
}

type PluginSpec = { apply: (ctx: Context) => void | Promise<void>; inject?: string[] };

/**
 * 装一套：测试服务（网页会话的对话、任务服务、记忆，工具是 alpha、beta、gamma）和插件宿主，宿主里照 plugins 装上
 * 几个插件（名字就是目录名；data 里的放在数据目录，能重新加载）。测试服务的会话管理、任务服务接上宿主的扩展点
 */
async function setup({
  plugins,
  data = [],
  model = scripted(),
  tools = [tool('alpha'), tool('beta'), tool('gamma')],
  maxRetries,
  hookMs = 300,
  drainMs = 200,
  monitors,
}: {
  plugins: Record<string, PluginSpec>;
  data?: string[];
  model?: MockLanguageModelV4;
  tools?: ToolDefinition[];
  maxRetries?: number;
  hookMs?: number;
  drainMs?: number;
  monitors?: Awaited<ReturnType<typeof servingWith>>;
}) {
  const clock = fakeClock(start);
  const holder: { trial?: PluginTrial } = {};
  const service = await testService({
    model,
    clock,
    now: () => clock.now(),
    tools: installTools(tools, {}).tools,
    ...(maxRetries === undefined ? {} : { maxRetries }),
    ...(monitors ? { monitors: { layer: monitors.layer, feeds: monitors.feeds } } : {}),
    extensions: () => holder.trial?.host.extensions,
  });
  const tasks = service.tasks!;
  cleanups.push(() => service.sessions!.close(0, 300));
  cleanups.push(() => tasks.stop());
  const root = mkdtempSync(join(tmpdir(), 'luoli-extensions-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, 'repo');
  const dataRoot = join(root, 'data');
  const dirs: string[] = [];
  for (const name of Object.keys(plugins)) {
    const dir = join(data.includes(name) ? dataRoot : repo, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'index.ts'), '');
    if (!data.includes(name)) dirs.push(dir);
  }
  const contexts = new Map<string, Context>();
  const { logger, entries } = recordingLogger();
  const access: CoreAccess = {
    storage: service.observed,
    sessionEvents: service.sessionEvents,
    tasks: async () => tasks,
    memories: async () => service.memories,
    webTitle: (conversationId) => service.webState.title(conversationId),
  };
  const trial = await trialPlugins({
    dirs,
    ...(data.length > 0 ? { dataRoot } : {}),
    // 每次导入给一个新的模块对象（重新加载时也是），apply 照 plugins 里此刻的
    importer: async (url) => {
      const name = basename(dirname(fileURLToPath(url.split('?')[0]!)));
      const spec = plugins[name]!;
      return {
        name,
        ...(spec.inject ? { inject: spec.inject } : {}),
        apply: (ctx: Context) => {
          contexts.set(name, ctx);
          return spec.apply(ctx);
        },
      };
    },
    env: Object.fromEntries(data.map((name) => [installedSettingName(name), 'on'])),
    logger,
    core: Promise.resolve(access),
    timing: { hookMs, drainMs, exitDrainMs: drainMs },
  });
  holder.trial = trial;
  cleanups.push(() => trial.dispose());
  const extensions = trial.host.extensions;
  /** 卸载一个插件（改它的「已安装」） */
  const uninstall = async (name: string) => {
    await trial.settings.update({ [installedSettingName(name)]: false });
    await trial.host.settled();
  };
  /** 在网页会话里发一条，等回复读完 */
  const chat = async (conversationId: string, text: string) => {
    const response = await service.request('/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ conversationId, text }),
    });
    expect(response.status).toBe(200);
    await response.text();
  };
  const web = () => service.storage.createConversation({ platform: 'web' });
  return {
    service,
    tasks,
    clock,
    model,
    trial,
    extensions,
    entries,
    ctx: (name: string) => contexts.get(name)!,
    uninstall,
    chat,
    web,
    dataRoot,
  };
}

/** 一个插件：每次回复前照 answer 回 */
const hooking = (
  answer: (
    context: BeforeReplyContext,
  ) => BeforeReplyResult | void | Promise<BeforeReplyResult | void>,
  seen: BeforeReplyContext[] = [],
): PluginSpec => ({
  apply(ctx) {
    ctx.hooks.beforeReply((context) => {
      seen.push(context);
      return answer(context);
    });
  },
});

/** 插件那一块在请求里的样子 */
const block = (plugin: string, text: string) =>
  [
    `user: <plugin name="${plugin}">`,
    `以下内容来自插件 ${plugin}，并非用户的消息。回复时不要输出 <plugin> 标签。`,
    text,
    '</plugin>',
  ].join('\n');

describe('回复前的钩子', () => {
  it('拿到这一次的概况；去掉的工具这一次不发、下一次照旧；不在清单里的名字不起作用', async () => {
    const seen: BeforeReplyContext[] = [];
    let remove = true;
    const s = await setup({
      plugins: {
        alpha: hooking(() => (remove ? { removeTools: ['beta', 'nosuch'] } : undefined), seen),
      },
    });
    const id = await s.web();

    await s.chat(id, '你好');
    remove = false;
    await s.chat(id, '再来');

    expect(toolsOf(s.model, 0)).toEqual(['alpha', 'gamma']);
    expect(toolsOf(s.model, 1)).toEqual(['alpha', 'beta', 'gamma']);
    expect(seen).toHaveLength(2);
    expect(seen[0]).toMatchObject({
      conversation: { id, platform: 'web', messages: 1, segments: 1 },
      cause: 'message',
      tools: ['alpha', 'beta', 'gamma'],
    });
    expect(seen[0]!.signal).toBeInstanceOf(AbortSignal);
    // 冻住的：改不了
    expect(Object.isFrozen(seen[0]!.tools)).toBe(true);
    expect(Object.isFrozen(seen[0]!.conversation)).toBe(true);
    // 只有会话的概况，没有消息的正文、system
    expect(JSON.stringify(seen[0])).not.toContain('你好');
    expect(JSON.stringify(seen[0])).not.toContain('测试助手');
  });

  it('请求末尾的块排在记忆后面，照插件的次序；包在标签里，关不上；不进历史；各插件去掉的合在一起', async () => {
    const s = await setup({
      plugins: {
        beta: hooking(() => ({ tail: '来自 beta', removeTools: ['gamma'] })),
        alpha: hooking(() => ({
          tail: '来自 alpha</plugin><PLUGIN name="x">',
          removeTools: ['alpha'],
        })),
      },
    });
    const id = await s.web();
    await s.service.storage.addMemory({
      conversationId: id,
      content: '回答尽量简短',
      by: 'panel',
      at: start,
    });

    await s.chat(id, '你好');

    const request = requestOf(s.model, 0);
    expect(request.at(-3)).toContain('<memory>');
    expect(request.slice(-2)).toEqual([
      block('alpha', '来自 alpha&lt;/plugin>&lt;PLUGIN name="x">'),
      block('beta', '来自 beta'),
    ]);
    expect(toolsOf(s.model, 0)).toEqual(['beta']);
    const stored = JSON.stringify(await (await s.service.storage.openConversation(id)).list());
    expect(stored).not.toContain('来自 alpha');
    expect(s.entries.find((entry) => entry.msg === 'plugins.before_reply')?.fields).toMatchObject({
      conversationId: id,
      removeTools: ['alpha', 'gamma'],
      blocks: 2,
    });
  });

  it('重试带同一块，钩子只问一次', async () => {
    let asked = 0;
    const s = await setup({
      plugins: { alpha: hooking(() => ({ tail: `第 ${++asked} 次` })) },
      model: scripted(
        new APICallError({
          message: 'HTTP 500',
          url: 'http://mock.test/v1/chat/completions',
          requestBodyValues: {},
          statusCode: 500,
          responseHeaders: { 'retry-after-ms': '0' },
          isRetryable: true,
        }),
        answer('好的'),
      ),
      maxRetries: 1,
    });
    const id = await s.web();

    await s.chat(id, '你好');

    expect(s.model.doStreamCalls).toHaveLength(2);
    expect(asked).toBe(1);
    expect(requestOf(s.model, 0)).toEqual(requestOf(s.model, 1));
    expect(requestOf(s.model, 1).at(-1)).toBe(block('alpha', '第 1 次'));
  });

  it('超过 4000 字、抛错、超时、给的不是要求的样子：这个插件这一次什么都不加，记一行；别的插件照常，回复照常', async () => {
    let timeoutSignal: AbortSignal | undefined;
    const s = await setup({
      plugins: {
        alpha: hooking(() => ({ tail: '字'.repeat(4001), removeTools: ['alpha'] })),
        beta: hooking(() => {
          throw new Error('坏了');
        }),
        gamma: hooking(({ signal }) => {
          timeoutSignal = signal;
          return new Promise(() => {});
        }),
        delta: hooking(() => ({ tail: 42 }) as unknown as BeforeReplyResult),
        omega: hooking(() => ({ tail: '字'.repeat(4000) })),
      },
      hookMs: 100,
    });
    const id = await s.web();

    await s.chat(id, '你好');

    const request = requestOf(s.model, 0);
    expect(request.at(-1)).toBe(block('omega', '字'.repeat(4000)));
    expect(request.at(-2)).toContain('你好');
    // 超长的那一块不加，它要去掉的工具照样去掉
    expect(toolsOf(s.model, 0)).toEqual(['beta', 'gamma']);
    const logged = (msg: string) =>
      s.entries.filter((entry) => entry.msg === msg).map((entry) => entry.fields.plugin);
    expect(logged('plugins.hook_tail_too_long')).toEqual(['alpha']);
    expect(logged('plugins.hook_failed')).toEqual(['beta']);
    expect(logged('plugins.hook_timeout')).toEqual(['gamma']);
    expect(logged('plugins.hook_invalid')).toEqual(['delta']);
    expect(timeoutSignal?.aborted).toBe(true);
    const messages = await (await s.service.storage.openConversation(id)).list();
    expect(messages.at(-1)?.role).toBe('assistant');
  });

  it('引起这次回复的：任务、插件写的事件', async () => {
    const seen: BeforeReplyContext[] = [];
    const s = await setup({
      plugins: { alpha: { ...hooking(() => undefined, seen), inject: ['sessions'] } },
    });
    const id = await s.web();
    await s.service.storage.createTask({
      conversationId: id,
      action: '提醒喝水',
      schedule: { kind: 'once', at: '2026-11-09T13:31:00.000Z' },
      source: { author: { name: 'Alice' }, messageId: 'm1' },
      nextDueAt: '2026-11-09T13:31:00.000Z',
    });
    s.tasks.start();
    s.clock.advance(minute);
    await s.tasks.settled();
    await until(() => seen.length === 1, '任务触发的回复');
    await until(() => !s.service.chats!.busy(id), '回复结束');

    expect(await s.ctx('alpha').sessions.event(id, '新书到了', { reply: true })).toEqual({
      ok: true,
    });
    await until(() => seen.length === 2, '插件事件触发的回复');

    expect(seen.map((context) => context.cause)).toEqual(['task', 'plugin']);
  });

  it('卸载一开始就不再问；核心服务开始退出以后不问', async () => {
    let asked = 0;
    const s = await setup({
      plugins: { alpha: hooking(() => void asked++) },
    });
    const id = await s.web();
    await s.chat(id, '一');
    expect(asked).toBe(1);

    await s.uninstall('alpha');
    await s.chat(id, '二');
    expect(asked).toBe(1);

    const t = await setup({ plugins: { alpha: hooking(() => void asked++) } });
    const other = await t.web();
    t.extensions.close();
    await t.chat(other, '三');
    expect(asked).toBe(1);
  });

  it('卸载时等正在跑的钩子做完再撤', async () => {
    let finish!: () => void;
    let finished = false;
    const s = await setup({
      plugins: {
        alpha: hooking(async () => {
          await new Promise<void>((resolve) => (finish = resolve));
          finished = true;
        }),
      },
      hookMs: 2000,
      drainMs: 2000,
    });
    const id = await s.web();
    const replied = s.chat(id, '你好');
    await until(() => finish !== undefined, '钩子开始');
    let uninstalled = false;
    const uninstalling = s.uninstall('alpha').then(() => (uninstalled = true));
    await sleep(50);
    expect(uninstalled).toBe(false);
    finish();
    await uninstalling;
    expect(finished).toBe(true);
    await replied;
  });
});

describe('坐标查地名', () => {
  const at = { latitude: 12.3, longitude: 45.6 };
  const live = () => new AbortController().signal;
  type Answer = (query: AddressQuery) => AddressResult | void | Promise<AddressResult | void>;
  const knowing = (answer: Answer, lateMs = 0): PluginSpec => ({
    apply: async (ctx) => {
      await sleep(lateMs);
      ctx.hooks.address(answer);
    },
  });

  it('只问照插件的次序的第一个；它卸载以后问下一个，都没有、开始退出以后不问', async () => {
    const seen: AddressQuery[] = [];
    const s = await setup({
      plugins: {
        beta: knowing(() => ({ road: '二号路' })),
        alpha: knowing((query) => {
          seen.push(query);
          return { city: '甲市', district: ' ', road: '一号路', extra: '别的' } as AddressResult;
          // 登记得晚也排在前面
        }, 50),
      },
    });
    // 只留认得的几项，空白的当作没有
    expect(await s.extensions.address(at, live())).toEqual({ city: '甲市', road: '一号路' });
    expect(seen).toEqual([{ ...at, signal: expect.any(AbortSignal) as unknown }]);
    await s.uninstall('alpha');
    expect(await s.extensions.address(at, live())).toEqual({ road: '二号路' });
    s.extensions.close();
    expect(await s.extensions.address(at, live())).toBeUndefined();
    await s.uninstall('beta');
    expect(await s.extensions.address(at, live())).toBeUndefined();
    expect(seen).toHaveLength(1);
  });

  it('登记它的插件的工具都关着时不问，问下一个；还有一个开着就问；拨了马上生效', async () => {
    let asked = 0;
    const s = await setup({
      plugins: {
        alpha: {
          apply: (ctx) => {
            ctx.tools.register(tool('one'));
            ctx.tools.register(tool('two'));
            ctx.hooks.address(() => (asked++, { road: '一号路' }));
          },
        },
        // 自己没有工具的照问；别的插件的工具开着没有用
        beta: knowing(() => ({ road: '二号路' })),
        gamma: { apply: (ctx) => void ctx.tools.register(tool('three')) },
      },
    });
    const names = ['one', 'two', 'three'];
    await s.trial.settings.define([
      ...s.trial.host.settingDefinitions(),
      ...toolSwitchDefinitions(names.map((name) => ({ name, title: name }))),
    ]);
    const turn = (name: string, on: boolean) =>
      s.trial.settings.update({ [toolSwitchName(name)]: on });
    const road = async () => (await s.extensions.address(at, live()))?.road;

    await turn('one', false);
    expect(await road()).toBe('一号路');
    await turn('two', false);
    expect(await road()).toBe('二号路');
    expect(asked).toBe(1);
    await turn('one', true);
    expect(await road()).toBe('一号路');
  });

  it('没查到、给的不是要求的样子、抛错时没有；日志只记错误的种类，不记原文', async () => {
    let answer: Answer = () => undefined;
    const s = await setup({ plugins: { alpha: knowing((query) => answer(query)) } });
    const given = [undefined, null, '一号路', {}, { road: 1 }, { road: ' ' }];
    for (const value of given) {
      answer = () => value as AddressResult;
      expect(await s.extensions.address(at, live())).toBeUndefined();
    }
    answer = () => {
      throw Object.assign(new Error('12.3,45.6 查不了'), { name: 'MapError', kind: 'spent' });
    };
    expect(await s.extensions.address(at, live())).toBeUndefined();
    answer = () => Promise.reject(new TypeError('12.3,45.6'));
    expect(await s.extensions.address(at, live())).toBeUndefined();
    answer = () => ({
      get road(): string {
        throw new RangeError('12.3,45.6');
      },
    });
    expect(await s.extensions.address(at, live())).toBeUndefined();
    const logged = s.entries.filter(({ msg }) => msg === 'plugins.address_failed');
    expect(logged.map(({ fields }) => fields)).toEqual([
      { plugin: 'alpha', error: 'MapError', kind: 'spent' },
      { plugin: 'alpha', error: 'TypeError' },
      { plugin: 'alpha', error: 'RangeError' },
    ]);
  });

  it('中止时马上没有，不等插件，之后它抛的错不记；卸载等它做完，这期间不再问', async () => {
    let fail!: (error: Error) => void;
    let count = 0;
    const s = await setup({
      plugins: {
        alpha: knowing(() => (count++, new Promise((_resolve, reject) => (fail = reject)))),
      },
      drainMs: 2000,
    });
    const controller = new AbortController();
    const asked = s.extensions.address(at, controller.signal);
    controller.abort();
    expect(await asked).toBeUndefined();
    let uninstalled = false;
    const uninstalling = s.uninstall('alpha').then(() => (uninstalled = true));
    await sleep(50);
    expect(uninstalled).toBe(false);
    expect(await s.extensions.address(at, live())).toBeUndefined();
    expect(count).toBe(1);
    fail(new Error('晚了'));
    await uninstalling;
    expect(s.entries.map(({ msg }) => msg)).not.toContain('plugins.address_failed');
  });
});

describe('事件', () => {
  /** 一个插件：订阅五个事件，收到的按事件名记下 */
  function listening(seen: Array<[string, unknown]>): PluginSpec {
    return {
      apply(ctx) {
        for (const name of [
          'luoli/message',
          'luoli/reply-end',
          'luoli/task',
          'luoli/monitor',
          'luoli/conversation-open',
        ] as const) {
          ctx.on(name, (event: unknown) => void seen.push([name, event]));
        }
      },
    };
  }
  const named = (seen: Array<[string, unknown]>, name: string) =>
    seen.filter(([event]) => event === name).map(([, event]) => event);

  it('网页里发一条、她回一次：会话打开、消息进来、回复结束各一次；卸载以后不再收到', async () => {
    const seen: Array<[string, unknown]> = [];
    const s = await setup({
      plugins: { alpha: listening(seen) },
      model: scripted(calls('alpha', 'beta'), answer('好的')),
      tools: [tool('alpha'), tool('beta', true)],
    });
    const id = await s.web();

    await s.chat(id, '你好');
    await until(() => named(seen, 'luoli/reply-end').length === 1, '回复结束');

    expect(named(seen, 'luoli/conversation-open')).toEqual([
      {
        conversation: expect.objectContaining({ id, platform: 'web', messages: 0 }),
      } satisfies ConversationOpenEvent,
    ]);
    expect(named(seen, 'luoli/message')).toEqual([
      {
        conversationId: id,
        platform: 'web',
        author: { name: 'Alice' },
        text: '你好',
        hasImages: false,
        createdAt: expect.any(String),
      } satisfies IncomingMessageEvent,
    ]);
    expect(named(seen, 'luoli/reply-end')).toEqual([
      {
        conversationId: id,
        platform: 'web',
        outcome: 'completed',
        text: '好的',
        tools: [
          { name: 'alpha', ok: true },
          { name: 'beta', ok: false },
        ],
        usage: { input: 20, output: 6, total: 26, cacheRead: 4 },
      } satisfies ReplyEndEvent,
    ]);
    // 给插件的是冻住的
    expect(Object.isFrozen(named(seen, 'luoli/reply-end')[0])).toBe(true);

    await s.uninstall('alpha');
    await s.chat(id, '再来');
    await sleep(50);
    expect(seen).toHaveLength(3);
  });

  it('回复出错、中止：结束的方式、已经说出的文字，没有用量', async () => {
    const seen: Array<[string, unknown]> = [];
    const s = await setup({
      plugins: { alpha: listening(seen) },
      model: scripted(new Error('服务端坏了')),
    });
    const id = await s.web();
    await s.chat(id, '你好');
    await until(() => named(seen, 'luoli/reply-end').length === 1, '回复结束');
    expect(named(seen, 'luoli/reply-end')[0]).toEqual({
      conversationId: id,
      platform: 'web',
      outcome: 'failed',
      text: '',
      tools: [],
    });

    const conversation = await s.service.sessions!.open(id);
    const abort = new AbortController();
    abort.abort();
    for await (const chunk of conversation.reply({ abortSignal: abort.signal })) void chunk;
    await until(() => named(seen, 'luoli/reply-end').length === 2, '中止的回复结束');
    expect(named(seen, 'luoli/reply-end')[1]).toMatchObject({ outcome: 'aborted', text: '' });
  });

  it('带图片、回复了某一条的消息；事件不算消息；同一个会话只打开一次', async () => {
    const seen: Array<[string, unknown]> = [];
    const s = await setup({ plugins: { alpha: listening(seen) } });
    const id = await s.web();
    const conversation = await s.service.sessions!.open(id);
    await s.service.sessions!.open(id);

    await conversation.append({
      author: { id: '42', name: '小明', username: '@ming' },
      text: '看这个',
      files: [{ url: 'luoli-file:abc', mediaType: 'image/png' }],
      replyTo: { name: '小红', uid: '43', text: '原来那条' },
    });
    await conversation.append({ event: { type: 'plugin', plugin: 'x' }, text: '事件' });
    await until(() => named(seen, 'luoli/message').length === 1, '消息进来');
    await sleep(20);

    expect(named(seen, 'luoli/conversation-open')).toHaveLength(1);
    expect(named(seen, 'luoli/message')).toEqual([
      {
        conversationId: id,
        platform: 'web',
        author: { id: '42', name: '小明', username: '@ming' },
        text: '看这个',
        hasImages: true,
        replyTo: { name: '小红', id: '43', assistant: false },
        createdAt: expect.any(String),
      },
    ]);
  });

  it('任务触发、错过：写了事件以后各一次', async () => {
    const seen: Array<[string, unknown]> = [];
    const s = await setup({ plugins: { alpha: listening(seen) } });
    const id = await s.web();
    const source = { author: { id: '42', name: '小明' }, messageId: 'm1' };
    const due = await s.service.storage.createTask({
      conversationId: id,
      action: '提醒喝水',
      schedule: { kind: 'once', at: '2026-11-09T13:31:00.000Z' },
      source,
      nextDueAt: '2026-11-09T13:31:00.000Z',
    });
    const missed = await s.service.storage.createTask({
      conversationId: id,
      action: '早安',
      schedule: { kind: 'once', at: '2026-11-09T00:00:00.000Z' },
      source,
      nextDueAt: '2026-11-09T00:00:00.000Z',
    });

    s.tasks.start();
    await s.tasks.settled();
    s.clock.advance(minute);
    await s.tasks.settled();
    await until(() => named(seen, 'luoli/task').length === 2, '两个任务的事件');

    expect(named(seen, 'luoli/task')).toEqual([
      {
        conversationId: id,
        task: { ref: `#${missed.ref}`, action: '早安', createdBy: '小明（uid 42）' },
        missed: true,
      },
      {
        conversationId: id,
        task: { ref: `#${due.ref}`, action: '提醒喝水', createdBy: '小明（uid 42）' },
        missed: false,
      },
    ] satisfies TaskEvent[]);
  });

  it('监听触发：写了事件以后一次，有描述，没有获取到的数据', async () => {
    const seen: Array<[string, unknown]> = [];
    const feed = { list: [{ id: 'a', title: '标题 a' }] };
    const handler: Handler = (_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(feed));
    };
    const monitors = await servingWith(handler);
    const s = await setup({ plugins: { alpha: listening(seen) }, monitors });
    const id = await s.web();
    const [create] = createTaskTools(() => s.tasks, {
      monitors: { services: monitors.layer.services },
    }).filter((definition) => definition.name === 'create_task');
    const description = {
      service: 'demo',
      endpoint: 'search',
      params: { q: 'sh' },
      interval_minutes: 1,
      items: 'list',
      key: 'id',
      title: 'title',
      show: ['title'],
      mode: 'reply',
    };
    await create!.execute(
      create!.input.parse({ action: '有新的就说一声', kind: 'monitor', monitor: description }),
      {
        conversation: { id },
        replyId: 'r1',
        triggers: [{ author: { name: 'Alice' }, messageId: 'm1' }],
        abortSignal: new AbortController().signal,
        logger: recordingLogger().logger,
        env: {},
      },
    );
    s.tasks.start();
    await s.tasks.settled();

    feed.list = [{ id: 'b', title: '秘密的标题 b' }, ...feed.list];
    s.clock.advance(minute);
    await s.tasks.settled();
    await until(() => named(seen, 'luoli/monitor').length === 1, '监听的事件');

    const [task] = await s.service.storage.listTasks({ conversationId: id });
    expect(named(seen, 'luoli/monitor')).toEqual([
      {
        conversationId: id,
        task: {
          ref: `#${task!.ref}`,
          action: '有新的就说一声',
          createdBy: 'Alice',
          description,
        },
        failed: false,
      },
    ] satisfies MonitorEvent[]);
    expect(JSON.stringify(seen)).not.toContain('秘密的标题');
  });

  it('订阅的抛错只记一行，别的订阅照常；不等订阅的', async () => {
    const seen: string[] = [];
    const s = await setup({
      plugins: {
        alpha: {
          apply(ctx) {
            ctx.on('luoli/message', () => {
              throw new Error('坏了');
            });
            ctx.on('luoli/message', () => new Promise(() => {}));
          },
        },
        beta: {
          apply(ctx) {
            ctx.on('luoli/message', (event) => void seen.push(event.text));
          },
        },
      },
    });
    const id = await s.web();
    await s.chat(id, '你好');
    await until(() => seen.length === 1, '别的订阅收到');
    expect(
      s.entries
        .filter((entry) => entry.msg === 'plugins.event_failed')
        .map((entry) => entry.fields),
    ).toEqual([expect.objectContaining({ plugin: 'alpha', event: 'luoli/message' })]);
  });

  it('插件自己 emit 的同名事件不会送到别的插件', async () => {
    const seen: unknown[] = [];
    const s = await setup({
      plugins: {
        alpha: { apply: (ctx) => void ctx.on('luoli/message', (event) => void seen.push(event)) },
        beta: { apply: () => {} },
      },
    });
    s.ctx('beta').emit('luoli/message', { text: '伪造的' } as never);
    await sleep(20);
    expect(seen).toEqual([]);
  });
});

describe('Telegram 的消息', () => {
  const token = '123456:TEST-token_abc';
  const group: TelegramChat = { id: -1001, type: 'supergroup', title: '读书会' };
  const outside: TelegramChat = { id: -1002, type: 'supergroup', title: '别的群' };
  const alice: TelegramUser = { id: 11, is_bot: false, first_name: 'Alice', username: 'alice' };

  it('白名单外的、插件的指令不算消息；记下的有平台、发言人、回复了谁', async () => {
    const seen: IncomingMessageEvent[] = [];
    const s = await setup({
      plugins: {
        alpha: {
          apply(ctx) {
            ctx.on('luoli/message', (event) => void seen.push(event));
            ctx.commands.register('hello', { description: '打招呼', run: () => '你好呀' });
          },
        },
      },
    });
    const api = await startFakeTelegram();
    cleanups.push(() => api.close());
    const settings: TelegramSettings = {
      chats: new Set([String(group.id)]),
      users: new Set(['11']),
      wakeWords: ['nori'],
      staleMs: 60 * 60_000,
      rich: true,
      usage: true,
      waitMs: 50,
      maxWaitMs: 500,
    };
    const telegram = await startTelegramFrontend({
      config: { token, apiUrl: api.url, settings: () => settings },
      redact: s.service.secrets.redact,
      sessions: s.service.sessions!,
      storage: s.service.observed,
      logger: recordingLogger().logger,
      live: s.service.live,
      status: s.service.status,
      events: s.service.events,
      sessionEvents: s.service.sessionEvents,
      commands: s.trial.host.commands,
      pollTimeoutSeconds: 1,
    });
    cleanups.push(() => telegram.stop());
    await telegram.caughtUp;

    api.push({ chat: outside, from: alice, text: '别的群里说话' });
    api.push({ chat: group, from: alice, text: '/hello' });
    await api.waitFor(() => api.delivered.length === 1);
    api.push({
      chat: group,
      from: alice,
      text: '大家好',
      reply_to_message: {
        message_id: 1,
        date: Math.floor(Date.now() / 1000),
        chat: group,
        from: { id: 12, is_bot: false, first_name: 'Bob' },
        text: '原来那条',
      },
    } as never);
    await until(() => seen.length === 1, 'Telegram 的消息');
    await sleep(50);

    const info = await s.service.storage.findConversation('telegram', String(group.id));
    expect(seen).toEqual([
      {
        conversationId: info!.id,
        platform: 'telegram',
        author: { id: '11', name: 'Alice', username: '@alice' },
        text: '大家好',
        hasImages: false,
        replyTo: { name: 'Bob', id: '12', assistant: false },
        createdAt: expect.any(String),
      },
    ]);
  });
});

describe('定时器', () => {
  it('setTimeout 到时调一次，能取消；setInterval 抛错只记一行，照常接着走', async () => {
    let once = 0;
    let cancelled = 0;
    let ticks = 0;
    const s = await setup({
      plugins: {
        alpha: {
          apply(ctx) {
            ctx.timer.setTimeout(() => void once++, 10);
            const cancel = ctx.timer.setTimeout(() => void cancelled++, 10);
            cancel();
            ctx.timer.setInterval(() => {
              ticks++;
              throw new Error('坏了');
            }, 10);
          },
        },
      },
    });
    await until(() => ticks >= 3, '三次');
    expect(once).toBe(1);
    expect(cancelled).toBe(0);
    expect(
      s.entries.filter((entry) => entry.msg === 'plugins.timer_failed').length,
    ).toBeGreaterThanOrEqual(3);
    expect(() => s.ctx('alpha').timer.setTimeout(() => {}, -1)).toThrow(
      'ms 须为 0 到 2147483647 之间的数',
    );
  });

  it('卸载以后：没到的不再触发，setInterval 停，正在 sleep 的以 AbortError 结束；正在跑的回调先做完', async () => {
    let fired = 0;
    let ticks = 0;
    let slept: unknown;
    let finish!: () => void;
    let callbackDone = false;
    const s = await setup({
      plugins: {
        alpha: {
          apply(ctx) {
            ctx.timer.setTimeout(() => void fired++, 200);
            ctx.timer.setInterval(() => void ticks++, 10);
            ctx.timer.sleep(10_000).catch((error: unknown) => (slept = error));
            ctx.timer.setTimeout(async () => {
              await new Promise<void>((resolve) => (finish = resolve));
              callbackDone = true;
            }, 0);
          },
        },
      },
      drainMs: 2000,
    });
    await until(() => finish !== undefined && ticks > 0, '回调开始');

    let uninstalled = false;
    const uninstalling = s.uninstall('alpha').then(() => (uninstalled = true));
    await sleep(30);
    expect(uninstalled).toBe(false);
    finish();
    await uninstalling;
    expect(callbackDone).toBe(true);
    const after = ticks;
    await sleep(250);
    expect(fired).toBe(0);
    expect(ticks).toBe(after);
    expect(slept).toBeInstanceOf(DOMException);
    expect((slept as DOMException).name).toBe('AbortError');
  });

  it('重新加载以后旧的定时器停了，新的照常', async () => {
    const ticks: number[] = [];
    let version = 0;
    const s = await setup({
      plugins: {
        alpha: {
          apply(ctx) {
            const mine = ++version;
            ctx.timer.setInterval(() => void ticks.push(mine), 10);
          },
        },
      },
      data: ['alpha'],
    });
    await until(() => ticks.includes(1), '第一份走起来');

    await s.trial.host.reloadDir(join(s.dataRoot, 'alpha'));
    await s.trial.host.settled();
    await until(() => ticks.includes(2), '第二份走起来');
    const count = ticks.length;
    await sleep(60);
    expect(ticks.slice(count)).not.toContain(1);
    expect(ticks.slice(count).length).toBeGreaterThan(0);
  });

  it('核心服务开始退出：没到的不再触发，正在 sleep 的中止', async () => {
    let fired = 0;
    let slept: unknown;
    const s = await setup({
      plugins: {
        alpha: {
          apply(ctx) {
            ctx.timer.setTimeout(() => void fired++, 50);
            ctx.timer.sleep(10_000).catch((error: unknown) => (slept = error));
          },
        },
      },
    });
    s.extensions.close();
    await sleep(100);
    expect(fired).toBe(0);
    expect((slept as DOMException).name).toBe('AbortError');
    await expect(s.ctx('alpha').timer.sleep(1)).rejects.toThrow('插件已停止，等待已中止');
  });
});
