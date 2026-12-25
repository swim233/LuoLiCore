import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TelegramChat } from '@chat-adapter/telegram';
import { MockLanguageModelV4 } from 'ai/test';
import type { Context } from 'cordis';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  silentLogger,
  type Message,
  type StickerMark,
  type ToolContext,
} from '../../core/index.js';
import { FetchError, type Requester } from '../../net/index.js';
import { closeAll, serve } from '../../net/test-server.js';
import { startFakeTelegram } from '../../telegram/fake-api.js';
import type { TelegramSettings } from '../../telegram/config.js';
import type { MemberRequest } from '../../telegram/members.js';
import type { DeleteRequest } from '../../telegram/messages.js';
import { layerFor } from '../monitors/test-monitors.js';
import { createTaskService } from '../tasks/service.js';
import { addSource, orderSources, patchSource } from '../settings/model-sources.js';
import { startTelegramFrontend } from '../telegram.js';
import { fakeClock, recordingLogger, testService } from '../test-kit.js';
import type { LiveEvent, LiveTask, MemoriesResponse, TasksResponse } from '../types.js';
import type { PluginTaskInput } from '../../plugin-api.js';
import { coreModuleNames, type CoreAccess, type TelegramAccess } from './core-modules.js';
import { trialPlugins, type PluginTrial } from './trial.js';

// 挂到 ctx 上的核心服务模块（ADR-0030）：一个小插件经真的宿主装上，拿它的 ctx 调各个模块；底下是测试服务里真的
// 存储（内存）、任务服务、记忆的服务、会话管理、网页会话的对话。Telegram 用本地假的 Bot API。时间按上海（UTC+8）；
// 任务的定时器用假时钟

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

/** 每次请求都回「好的」 */
function replying(): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    doStream: async () => ({
      stream: new ReadableStream<StreamPart>({
        start(controller) {
          for (const part of [
            { type: 'text-start', id: 't' },
            { type: 'text-delta', id: 't', delta: '好的' },
            { type: 'text-end', id: 't' },
            {
              type: 'finish',
              finishReason: { unified: 'stop', raw: undefined },
              usage: {
                inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
                outputTokens: { total: 1, text: 1, reasoning: undefined },
              },
            },
          ] as StreamPart[]) {
            controller.enqueue(part);
          }
          controller.close();
        },
      }),
    }),
  });
}

/** 一次请求送给模型的文字（各条消息的文字段连起来） */
function promptText(model: MockLanguageModelV4, call: number): string {
  const prompt = model.doStreamCalls[call]!.prompt;
  return prompt
    .flatMap((message) =>
      typeof message.content === 'string'
        ? [message.content]
        : message.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])),
    )
    .join('\n');
}

async function until(check: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + 3000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`等待${what}超时`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/**
 * 装一套：测试服务（网页会话的对话、任务服务、记忆）和插件宿主，宿主里装一个插件 helper（inject 默认是八个模块），
 * 它的 ctx 交出来给测试调。core 不给时照服务的接法用测试服务里的；telegram 是 ctx.telegram 用的前端
 */
async function setup({
  inject = [...coreModuleNames],
  env = {},
  core,
  telegram,
  createRequester,
  monitors,
  config,
  onApply,
  data = false,
}: {
  inject?: string[];
  env?: Record<string, string>;
  core?: Promise<CoreAccess>;
  telegram?: () => TelegramAccess | undefined;
  createRequester?: () => Requester;
  monitors?: ReturnType<typeof layerFor>;
  /** 插件的 Config */
  config?: z.ZodObject;
  /** apply 里另外做的（如注册指令） */
  onApply?: (ctx: Context) => void;
  /** 放在数据目录（能重新加载），「已安装」打开 */
  data?: boolean;
} = {}) {
  const clock = fakeClock(start);
  const model = replying();
  const service = await testService({
    model,
    clock,
    now: () => clock.now(),
    ...(monitors ? { monitors } : {}),
  });
  const tasks = service.tasks!;
  cleanups.push(() => service.sessions!.close(0, 300));
  cleanups.push(() => tasks.stop());
  const contexts: Context[] = [];
  const module = {
    name: 'helper',
    inject,
    ...(config ? { Config: config } : {}),
    apply(ctx: Context) {
      contexts.push(ctx);
      onApply?.(ctx);
    },
  };
  const root = mkdtempSync(join(tmpdir(), 'luoli-core-modules-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'helper');
  mkdirSync(dir);
  writeFileSync(join(dir, 'index.ts'), '');
  const { logger, entries } = recordingLogger();
  const access: CoreAccess = {
    storage: service.observed,
    tasks,
    memories: service.memories,
    webTitle: (conversationId) => service.webState.title(conversationId),
  };
  const trial: PluginTrial = await trialPlugins({
    ...(data ? { dirs: [], dataRoot: root } : { dirs: [dir] }),
    importer: async () => module,
    env: data ? { LUOLI_PLUGIN_HELPER: 'on', ...env } : env,
    logger,
    core: core ?? Promise.resolve(access),
    ...(telegram ? { telegram } : {}),
    ...(createRequester ? { createRequester } : {}),
  });
  cleanups.push(() => trial.dispose());
  const ctx = () => contexts.at(-1)!;
  /** 卸载 helper（改它的「已安装」） */
  const uninstall = async () => {
    await trial.settings.update({ LUOLI_PLUGIN_HELPER: false });
    await trial.host.settled();
  };
  /** 会话里存的消息 */
  const messages = async (conversationId: string): Promise<Message[]> =>
    (await service.storage.openConversation(conversationId)).list();
  /** 往前走 ms，等定时器把这次要做的做完 */
  const advance = async (ms: number) => {
    clock.advance(ms);
    await tasks.settled();
  };
  return { service, model, trial, ctx, uninstall, messages, advance, entries, access, dir };
}

const at = (minutes: number) => new Date(Date.parse(start) + minutes * minute).toISOString();

describe('总的规矩', () => {
  it('inject 里没写的模块调用时抛错；卸载以后再调抛错（留着的模块对象也是）', async () => {
    const { ctx, uninstall, service } = await setup({ inject: ['conversations'] });
    const web = await service.storage.createConversation({ platform: 'web' });
    const helper = ctx();
    await expect(helper.tasks.list(web)).rejects.toThrow('插件 helper 未在 inject 中声明 tasks');
    expect(() => helper.settings.get('LUOLI_NAME')).toThrow(
      '插件 helper 未在 inject 中声明 settings',
    );
    const conversations = helper.conversations;
    expect((await conversations.get(web))?.id).toBe(web);

    await uninstall();
    // 卸载以后 cordis 自己就不让从 ctx 上取；先取出来留着的，调用时抛错
    expect(() => helper.conversations).toThrow();
    await expect(conversations.get(web)).rejects.toThrow('插件 helper 已卸载');
  });

  it('存储、任务、记忆还没准备好时，调用等它们准备好再做', async () => {
    let ready!: (access: CoreAccess) => void;
    const core = new Promise<CoreAccess>((resolve) => (ready = resolve));
    const { ctx, service } = await setup({ core });
    const web = await service.storage.createConversation({ platform: 'web' });
    let done = false;
    const pending = ctx()
      .conversations.get(web)
      .then((info) => {
        done = true;
        return info;
      });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(done).toBe(false);
    ready({ storage: service.observed, tasks: service.tasks!, memories: service.memories });
    expect((await pending)?.id).toBe(web);
  });

  it('会话管理还没建好时，写事件在任务的那一串外面等：同时建任务、取消任务的不跟着等', async () => {
    // 照核心服务的接法：任务服务写事件要用会话管理，会话管理在插件装好以后才建（openReady 那时兑现）
    let provide!: (access: CoreAccess) => void;
    const core = new Promise<CoreAccess>((resolve) => (provide = resolve));
    const { ctx, service, messages } = await setup({ core });
    let ready!: () => void;
    const openReady = new Promise<void>((resolve) => (ready = resolve));
    const tasks = createTaskService({
      storage: service.observed,
      open: async (conversationId) => {
        await openReady;
        return service.sessions!.open(conversationId);
      },
      openReady,
      logger: silentLogger,
    });
    provide({ storage: service.observed, tasks, memories: service.memories });
    const web = await service.storage.createConversation({ platform: 'web' });

    let written = false;
    const event = ctx()
      .sessions.event(web, '新书到了')
      .then((result) => {
        written = true;
        return result;
      });
    const created = await ctx().tasks.create(web, { action: '早安', kind: 'daily', time: '08:00' });
    expect(created.ok).toBe(true);
    expect(await ctx().tasks.cancel(web, created.ok ? created.task.ref : '')).toMatchObject({
      ok: true,
    });
    expect(written).toBe(false);

    ready();
    expect(await event).toEqual({ ok: true });
    expect((await messages(web)).map((message) => message.metadata?.event)).toEqual([
      { type: 'plugin', plugin: 'helper' },
    ]);
  });

  it('写下记录的操作记一行日志，带插件名、模块、做了什么、成没成', async () => {
    const { ctx, service, entries } = await setup();
    const web = await service.storage.createConversation({ platform: 'web' });
    await ctx().memories.add(web, '喜欢猫');
    await ctx().sessions.event('nosuch', '你好');
    const lines = entries.filter((entry) => entry.msg === 'plugins.module');
    expect(lines.map((entry) => entry.fields)).toEqual([
      expect.objectContaining({
        plugin: 'helper',
        module: 'memories',
        action: 'add',
        conversationId: web,
        ok: true,
      }),
      expect.objectContaining({
        plugin: 'helper',
        module: 'sessions',
        action: 'event',
        conversationId: 'nosuch',
        ok: false,
        error: '会话不存在',
      }),
    ]);
  });
});

describe('卸载、重新加载时正在执行的调用', () => {
  /** helper 注册一条指令 /slowadd：等 gate 放行，再经 ctx.memories 新增一条，回编号或原因 */
  function slowAdd() {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const onApply = (ctx: Context) => {
      ctx.commands.register('slowadd', {
        description: '慢慢记',
        run: async ({ conversationId }) => {
          await gate;
          const added = await ctx.memories.add(conversationId!, '慢慢记下的一条');
          return added.ok ? added.memory.ref : added.error;
        },
      });
    };
    return { release, onApply };
  }

  it('卸载时宿主等着做完的指令里照常能用模块；撤掉以后留着的模块对象再调抛错', async () => {
    const { release, onApply } = slowAdd();
    const s = await setup({ inject: [...coreModuleNames, 'commands'], onApply });
    const web = await s.service.storage.createConversation({ platform: 'web' });
    const memories = s.ctx().memories;

    const running = s.trial.host.commands.run('slowadd', {
      conversationId: web,
      platform: 'cli',
      author: 'Alice',
      args: '',
      isOwner: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    let uninstalled = false;
    const uninstalling = s.uninstall().then(() => (uninstalled = true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(uninstalled).toBe(false);
    release();

    expect(await running).toEqual({ ok: true, text: expect.stringMatching(/^#[0-9a-f]{6}$/) });
    await uninstalling;
    expect((await s.service.storage.listMemories(web)).map((memory) => memory.content)).toEqual([
      '慢慢记下的一条',
    ]);
    await expect(memories.add(web, '又一条')).rejects.toThrow('插件 helper 已卸载');
  });

  it('重新加载时宿主等着做完的指令里照常能用模块；新的一份照常用', async () => {
    const { release, onApply } = slowAdd();
    const s = await setup({ inject: [...coreModuleNames, 'commands'], onApply, data: true });
    const web = await s.service.storage.createConversation({ platform: 'web' });
    const old = s.ctx();

    const running = s.trial.host.commands.run('slowadd', {
      conversationId: web,
      platform: 'cli',
      author: 'Alice',
      args: '',
      isOwner: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    const reloading = s.trial.host.reloadDir(s.dir);
    await new Promise((resolve) => setTimeout(resolve, 20));
    release();

    expect(await running).toEqual({ ok: true, text: expect.stringMatching(/^#[0-9a-f]{6}$/) });
    await reloading;
    expect(s.ctx()).not.toBe(old);
    expect(await s.ctx().memories.add(web, '新的一份记的')).toMatchObject({ ok: true });
    expect(await s.service.storage.listMemories(web)).toHaveLength(2);
  });
});

describe('参数', () => {
  it('类型写错时：返回结果的方法以失败返回，说清是哪个参数；只读的方法抛错', async () => {
    const { ctx, service } = await setup();
    const web = await service.storage.createConversation({ platform: 'web' });
    const helper = ctx();
    const loose = helper as unknown as {
      tasks: {
        create(...args: unknown[]): Promise<unknown>;
        cancel(...args: unknown[]): Promise<unknown>;
      };
      sessions: { event(...args: unknown[]): Promise<unknown> };
      memories: { add(...args: unknown[]): Promise<unknown> };
      feeds: { read(...args: unknown[]): Promise<unknown> };
      telegram: {
        send(...args: unknown[]): Promise<unknown>;
        delete(...args: unknown[]): Promise<unknown>;
      };
      conversations: {
        get(...args: unknown[]): Promise<unknown>;
        messages(...args: unknown[]): Promise<unknown>;
      };
      settings: { get(...args: unknown[]): unknown; subscribe(...args: unknown[]): unknown };
    };

    expect(await loose.tasks.create(web, { action: '喝水', kind: 'daily', time: 800 })).toEqual({
      ok: false,
      error: 'time 须为字符串',
    });
    expect(
      await loose.tasks.create(web, {
        action: '喝水',
        kind: 'weekly',
        time: '08:00',
        weekday: '1',
      }),
    ).toEqual({
      ok: false,
      error: 'weekday 须为整数',
    });
    expect(await loose.tasks.create(web, null)).toEqual({ ok: false, error: 'input 须为对象' });
    expect(await loose.tasks.cancel(web, 7)).toEqual({ ok: false, error: 'ref 须为字符串' });
    expect(await loose.sessions.event(web, 42)).toEqual({ ok: false, error: 'text 须为字符串' });
    expect(await loose.sessions.event(web, '你好', { reply: 'yes' })).toEqual({
      ok: false,
      error: 'reply 须为布尔值',
    });
    expect(await loose.memories.add(1, '喜欢猫')).toEqual({
      ok: false,
      error: 'conversationId 须为字符串',
    });
    expect(await loose.feeds.read(web, 3)).toEqual({ ok: false, error: 'task 须为字符串' });
    expect(await loose.telegram.send('abc', '你好')).toEqual({
      ok: false,
      error: 'chatId 须为整数或数字字符串',
    });
    expect(await loose.telegram.delete(-1001, 1.5)).toEqual({
      ok: false,
      error: 'messageId 须为正整数',
    });
    await expect(loose.conversations.get(5)).rejects.toThrow('conversationId 须为字符串');
    await expect(loose.conversations.messages(web, { limit: '10' })).rejects.toThrow(
      'limit 须为数字',
    );
    expect(() => loose.settings.get(1)).toThrow('name 须为字符串');
    expect(() => loose.settings.subscribe('x')).toThrow('listener 须为函数');
    // 什么都没写进去
    expect(await service.storage.listTasks({ conversationId: web })).toEqual([]);
    expect(await service.storage.listMemories(web)).toEqual([]);
  });

  it('不是插件的代码调用时抛错', async () => {
    const { trial, service } = await setup();
    const web = await service.storage.createConversation({ platform: 'web' });
    await expect(trial.host.root.conversations.get(web)).rejects.toThrow(
      '仅插件可以调用核心服务的模块',
    );
  });
});

describe('conversations', () => {
  it('概况：标题、平台、Telegram 的聊天 id、条数、段数、时间；网页会话的标题取 web.db；没有的是 undefined', async () => {
    const { ctx, service } = await setup();
    const group = await service.storage.createConversation({
      platform: 'telegram',
      platformConversationId: '-1001',
      title: '读书会',
    });
    const store = await service.storage.openConversation(group);
    await store.add({
      id: 'm1',
      role: 'user',
      metadata: { author: { name: 'Alice' }, createdAt: '2026-11-09T13:00:00.000Z' },
      parts: [{ type: 'text', text: '早' }],
    });
    const web = await service.storage.createConversation({ platform: 'web' });
    service.webState.setTitle(web, '读书笔记');
    const cli = await service.storage.createConversation({ platform: 'cli' });
    service.webState.setTitle(cli, '部署脚本报错');

    const info = await ctx().conversations.get(group);
    expect(info).toEqual({
      id: group,
      platform: 'telegram',
      title: '读书会',
      chatId: '-1001',
      messages: 1,
      segments: 1,
      createdAt: expect.any(String),
      lastMessageAt: '2026-11-09T13:00:00.000Z',
    });
    expect(await ctx().conversations.get(web)).toEqual({
      id: web,
      platform: 'web',
      title: '读书笔记',
      messages: 0,
      segments: 1,
      createdAt: expect.any(String),
    });
    expect(await ctx().conversations.get(cli)).toMatchObject({ title: '部署脚本报错' });
    expect(await ctx().conversations.get('nosuch')).toBeUndefined();

    const all = await ctx().conversations.list();
    expect(all.map((entry) => entry.id)).toEqual([group, web, cli]);
    expect((await ctx().conversations.list({ platform: 'web' })).map((entry) => entry.id)).toEqual([
      web,
    ]);
  });

  it('消息：文字和发言人，图片只给占位，她的回复只有文字；往前翻，每次最多 200 条', async () => {
    const { ctx, service } = await setup();
    const id = await service.storage.createConversation({ platform: 'web' });
    const store = await service.storage.openConversation(id);
    await store.add({
      id: 'u1',
      role: 'user',
      metadata: {
        author: { name: 'Alice', id: '11', username: 'alice' },
        createdAt: '2026-11-09T13:00:00.000Z',
      },
      parts: [
        { type: 'text', text: '看这个' },
        { type: 'file', mediaType: 'image/png', url: 'luoli-file:abc' },
      ],
    });
    await store.add({
      id: 'a1',
      role: 'assistant',
      metadata: { createdAt: '2026-11-09T13:00:05.000Z' },
      parts: [
        { type: 'step-start' },
        { type: 'reasoning', text: '想一想' },
        { type: 'text', text: '是一只猫' },
      ],
    } as Message);
    await store.add({
      id: 'e1',
      role: 'user',
      metadata: {
        event: { type: 'plugin', plugin: 'helper' },
        createdAt: '2026-11-09T13:01:00.000Z',
      },
      parts: [{ type: 'text', text: '来自插件 helper：提醒' }],
    });

    const page = await ctx().conversations.messages(id);
    expect(page).toEqual({
      messages: [
        {
          seq: 1,
          kind: 'user',
          author: { name: 'Alice', id: '11', username: 'alice' },
          text: '看这个\n[图片]',
          createdAt: '2026-11-09T13:00:00.000Z',
        },
        { seq: 2, kind: 'assistant', text: '是一只猫', createdAt: '2026-11-09T13:00:05.000Z' },
        {
          seq: 3,
          kind: 'event',
          event: 'plugin',
          text: '来自插件 helper：提醒',
          createdAt: '2026-11-09T13:01:00.000Z',
        },
      ],
      hasMore: false,
    });
    const older = await ctx().conversations.messages(id, { before: 3, limit: 1 });
    expect(older?.messages.map((message) => message.seq)).toEqual([2]);
    expect(older?.hasMore).toBe(true);
    expect(await ctx().conversations.messages('nosuch')).toBeUndefined();

    for (let index = 0; index < 205; index++) {
      await store.add({
        id: `x${index}`,
        role: 'user',
        metadata: { author: { name: 'Bob' }, createdAt: '2026-11-09T13:02:00.000Z' },
        parts: [{ type: 'text', text: String(index) }],
      });
    }
    expect((await ctx().conversations.messages(id))?.messages).toHaveLength(50);
    expect((await ctx().conversations.messages(id, { limit: 1000 }))?.messages).toHaveLength(200);
    expect((await ctx().conversations.messages(id, { limit: 0 }))?.messages).toHaveLength(1);

    // 移出了上下文的不给，也不占条数：最近两条移除了，要两条时给它们前面的两条
    const dismissed = { at: '2026-11-09T14:00:00.000Z', by: { name: 'Alice' } };
    const dismiss = (message: Message) =>
      store.update(message.id, (stored) => ({
        ...stored,
        metadata: { ...stored.metadata!, dismissed },
      }));
    const newest = (await store.page({ limit: 4 })).entries;
    for (const { message } of newest.slice(-2)) await dismiss(message);
    const seen = await ctx().conversations.messages(id, { limit: 2 });
    expect(seen?.messages.map((message) => message.seq)).toEqual(
      newest.slice(0, 2).map(({ seq }) => seq),
    );
    expect(seen?.hasMore).toBe(true);
    // 助手的回复（第 2 条）移除了也一样
    await dismiss((await store.page({ before: 3, limit: 1 })).entries[0]!.message);
    const first = await ctx().conversations.messages(id, { before: 3, limit: 1 });
    expect(first?.messages.map((message) => message.seq)).toEqual([1]);
    expect(first?.hasMore).toBe(false);
  });
});

describe('conversations 里的图片', () => {
  it('贴纸写「[贴纸 😂]」、没有 emoji 时「[贴纸]」，照片写「[图片]」；以前只记了占位的照原文，首尾的空白留着', async () => {
    const { ctx, service } = await setup();
    const id = await service.storage.createConversation({ platform: 'telegram' });
    const store = await service.storage.openConversation(id);
    const image = (name: string) => ({
      type: 'file' as const,
      mediaType: 'image/webp',
      url: `luoli-file:${name}`,
    });
    const add = (name: string, parts: Message['parts'], stickers?: StickerMark[]) =>
      store.add({
        id: name,
        role: 'user',
        metadata: { createdAt: '2026-11-09T13:00:00.000Z', ...(stickers ? { stickers } : {}) },
        parts,
      });
    await add('静态', [image('s1')], [{ url: 'luoli-file:s1', emoji: '😂' }]);
    await add(
      '动态',
      [image('s2')],
      [{ url: 'luoli-file:s2', emoji: '👋', motion: 'luoli-file:m' }],
    );
    await add('没有 emoji', [image('s3')], [{ url: 'luoli-file:s3' }]);
    await add('照片', [{ type: 'text', text: '看' }, image('p')]);
    await add('旧的', [{ type: 'text', text: '[贴纸 😀]' }]);
    await add('空白', [{ type: 'text', text: ' 前后有空白 \n' }]);

    const page = await ctx().conversations.messages(id);
    expect(page?.messages.map(({ text }) => text)).toEqual([
      '[贴纸 😂]',
      '[贴纸 👋]',
      '[贴纸]',
      '看\n[图片]',
      '[贴纸 😀]',
      ' 前后有空白 \n',
    ]);
  });
});

describe('sessions', () => {
  it('写一条事件，正文开头写明来自哪个插件；让她回一次时网页会话照任务触发的路回复', async () => {
    const { ctx, service, model, messages } = await setup();
    const web = await service.storage.createConversation({ platform: 'web' });

    expect(await ctx().sessions.event(web, '  今天有新书到了  ')).toEqual({ ok: true });
    const [quiet] = await messages(web);
    expect(quiet!.metadata?.event).toEqual({ type: 'plugin', plugin: 'helper' });
    expect(quiet!.parts).toEqual([{ type: 'text', text: '来自插件 helper：今天有新书到了' }]);
    expect(model.doStreamCalls).toHaveLength(0);

    expect(await ctx().sessions.event(web, '提醒大家交书评', { reply: true })).toEqual({
      ok: true,
    });
    await until(
      async () => (await messages(web)).some((message) => message.role === 'assistant'),
      '她的回复',
    );
    expect(model.doStreamCalls).toHaveLength(1);
    const sent = promptText(model, 0);
    expect(sent).toContain('<event type="plugin" time=');
    expect(sent).toContain('来自插件 helper：提醒大家交书评');
    expect(sent).not.toContain('task=');
  });

  it('让她回的事件在「此刻」里标出是哪个插件写的，id 是负数、每条不同；正文不带前缀', async () => {
    const { ctx, service, messages } = await setup();
    const web = await service.storage.createConversation({ platform: 'web' });
    // 回复开始的实时事件里的 tasks，和那一刻现场里这条回复的 tasks
    const started: (LiveTask[] | undefined)[] = [];
    const inSnapshot: (LiveTask[] | undefined)[] = [];
    const broadcast = service.events.broadcast.bind(service.events);
    vi.spyOn(service.events, 'broadcast').mockImplementation((name, data) => {
      broadcast(name, data);
      const event = data as LiveEvent;
      if (name !== 'live' || event.type !== 'start') return;
      started.push(event.tasks);
      inSnapshot.push(service.live.snapshot().replies.find((r) => r.conversationId === web)?.tasks);
    });
    const replies = async () =>
      (await messages(web)).filter((message) => message.role === 'assistant').length;

    for (const [index, text] of ['提醒大家交书评\n第二行', '今天有新书到了'].entries()) {
      expect(await ctx().sessions.event(web, text, { reply: true })).toEqual({ ok: true });
      await until(async () => (await replies()) === index + 1, '她的回复');
    }

    const expected = [
      [
        {
          id: expect.any(Number),
          ref: '',
          action: '提醒大家交书评',
          event: 'plugin',
          plugin: 'helper',
        },
      ],
      [
        {
          id: expect.any(Number),
          ref: '',
          action: '今天有新书到了',
          event: 'plugin',
          plugin: 'helper',
        },
      ],
    ];
    expect(started).toEqual(expected);
    expect(inSnapshot).toEqual(started);
    const [first, second] = started.map((tasks) => tasks![0]!.id);
    expect(first).toBeLessThan(0);
    expect(second).toBeLessThan(0);
    expect(first).not.toBe(second);
  });

  it('会话不存在、正文为空或过长时失败，不写；CLI 会话能写，不能让她回', async () => {
    const { ctx, service, messages } = await setup();
    const cli = await service.storage.createConversation({ platform: 'cli' });

    expect(await ctx().sessions.event('nosuch', '你好')).toEqual({
      ok: false,
      error: '会话不存在',
    });
    expect(await ctx().sessions.event(cli, '   ')).toEqual({
      ok: false,
      error: '事件正文不能为空',
    });
    expect(await ctx().sessions.event(cli, '字'.repeat(4001))).toEqual({
      ok: false,
      error: '事件正文超过 4000 字',
    });
    expect(await ctx().sessions.event(cli, '你好', { reply: true })).toEqual({
      ok: false,
      error: '此会话无法触发回复',
    });
    expect(await messages(cli)).toEqual([]);
    expect(await ctx().sessions.event(cli, '你好')).toEqual({ ok: true });
    expect(await messages(cli)).toHaveLength(1);
  });
});

describe('tasks', () => {
  it('创建定时任务记作由插件创建：列出、面板、触发时的事件都写明；能取消', async () => {
    const { ctx, service, advance, messages } = await setup();
    const web = await service.storage.createConversation({ platform: 'web' });

    const created = await ctx().tasks.create(web, {
      action: '提醒大家喝水',
      kind: 'once',
      at: '2026-11-09 21:31',
    });
    expect(created).toEqual({
      ok: true,
      task: {
        ref: expect.stringMatching(/^#[0-9a-f]{6}$/),
        action: '提醒大家喝水',
        kind: 'once',
        schedule: '一次性',
        nextDueAt: '2026-11-09T13:31:00.000Z',
        createdBy: '插件 helper',
        plugin: 'helper',
        createdAt: at(0),
      },
    });
    const listed = await ctx().tasks.list(web);
    expect(listed.ok && listed.tasks.map((task) => task.action)).toEqual(['提醒大家喝水']);
    const stored = await service.storage.listTasks({ conversationId: web });
    expect(stored[0]!.plugin).toBe('helper');

    const rows = (await (await service.request('/api/tasks')).json()) as TasksResponse;
    expect(rows.tasks[0]).toMatchObject({
      requestedBy: { name: '插件 helper' },
      plugin: 'helper',
    });

    service.tasks!.start();
    await advance(minute);
    const [event] = await messages(web);
    const text = event!.parts[0]!.type === 'text' ? event!.parts[0]!.text : '';
    expect(text).toContain('由插件 helper 于 ');
    expect(text).toContain(' 创建，一次性任务。');

    const daily = await ctx().tasks.create(web, { action: '早安', kind: 'daily', time: '08:00' });
    expect(daily.ok).toBe(true);
    const ref = daily.ok ? daily.task.ref : '';
    expect(await ctx().tasks.cancel(web, ref)).toMatchObject({ ok: true, task: { ref } });
    expect(await ctx().tasks.cancel(web, ref)).toEqual({ ok: false, error: '此任务已取消' });
  });

  it('插件建的任务只有触发回复：给了 mode 也不存，触发时的事件里没有自行决定的那一句', async () => {
    const { ctx, service, advance, messages } = await setup();
    const web = await service.storage.createConversation({ platform: 'web' });

    const input = { action: '提醒大家喝水', kind: 'once', at: '2026-11-09 21:31', mode: 'decide' };
    const created = await ctx().tasks.create(web, input as PluginTaskInput);
    expect(created.ok).toBe(true);
    const [stored] = await service.storage.listTasks({ conversationId: web });
    expect(stored!.schedule).toStrictEqual({ kind: 'once', at: '2026-11-09T13:31:00.000Z' });

    service.tasks!.start();
    await advance(minute);
    const [event] = await messages(web);
    const text = event!.parts[0]!.type === 'text' ? event!.parts[0]!.text : '';
    expect(text.split('\n')).toHaveLength(1);
    expect(text).not.toContain('自行决定');
  });

  it('检查同任务工具：CLI 会话不能建、时间的写法、每个会话 20 个；不能建监听任务；别的会话的任务算不存在', async () => {
    const { ctx, service } = await setup();
    const web = await service.storage.createConversation({ platform: 'web' });
    const other = await service.storage.createConversation({ platform: 'web' });
    const cli = await service.storage.createConversation({ platform: 'cli' });

    expect(await ctx().tasks.create(cli, { action: '喝水', kind: 'daily', time: '08:00' })).toEqual(
      { ok: false, error: 'CLI 会话不能创建任务' },
    );
    expect(
      await ctx().tasks.create('nosuch', { action: '喝水', kind: 'daily', time: '08:00' }),
    ).toEqual({ ok: false, error: '会话不存在' });
    const late = await ctx().tasks.create(web, { action: '喝水', kind: 'daily', time: '25:00' });
    expect(late.ok).toBe(false);
    expect(
      await ctx().tasks.create(web, { action: '喝水', kind: 'monitor' as 'daily', time: '08:00' }),
    ).toEqual({ ok: false, error: 'kind 须为 once、daily、weekdays、weekly、monthly 之一' });
    expect(await ctx().tasks.create(web, { action: '  ', kind: 'daily', time: '08:00' })).toEqual({
      ok: false,
      error: 'action 不能为空：写明触发时要做什么',
    });

    for (let index = 0; index < 20; index++) {
      const result = await ctx().tasks.create(web, {
        action: `第 ${index} 个`,
        kind: 'daily',
        time: '08:00',
      });
      expect(result.ok).toBe(true);
    }
    expect(
      await ctx().tasks.create(web, { action: '多一个', kind: 'daily', time: '08:00' }),
    ).toEqual({ ok: false, error: '此会话的任务已达上限，请先取消几个' });

    const listed = await ctx().tasks.list(web);
    const ref = listed.ok ? listed.tasks[0]!.ref : '';
    expect(await ctx().tasks.cancel(other, ref)).toEqual({ ok: false, error: '任务不存在' });
    // 列出照常：CLI 会话没有任务
    expect(await ctx().tasks.list(cli)).toEqual({ ok: true, tasks: [] });
    expect(await ctx().tasks.list('nosuch')).toEqual({ ok: false, error: '会话不存在' });
  });
});

describe('tasks：会话收不收', () => {
  it('开始盯着到点以后，没有到点入口的平台（没启动的 Telegram）不建；启动过程中前端还没起来、之后还没连上，不查', async () => {
    const { ctx, service } = await setup();
    const group = await service.storage.createConversation({
      platform: 'telegram',
      platformConversationId: '-1001',
    });
    const web = await service.storage.createConversation({ platform: 'web' });
    const daily = { action: '早安', kind: 'daily', time: '08:00' } as const;

    expect((await ctx().tasks.create(group, daily)).ok).toBe(true);
    service.tasks!.start();
    expect(await ctx().tasks.create(group, daily)).toEqual({
      ok: false,
      error: '此会话不接收任务',
    });
    // 网页会话有到点的入口
    expect((await ctx().tasks.create(web, daily)).ok).toBe(true);
    service.tasks!.expectEntrance('telegram');
    expect((await ctx().tasks.create(group, daily)).ok).toBe(true);
  });
});

describe('memories', () => {
  it('新增记作由插件新增（面板的接口里看得出）；内容、重复、日期的检查同记忆的工具；不受一次回复的上限', async () => {
    const { ctx, service } = await setup();
    const web = await service.storage.createConversation({ platform: 'web' });

    const added = await ctx().memories.add(web, '  Alice   喜欢猫 ');
    expect(added).toEqual({
      ok: true,
      memory: {
        ref: expect.stringMatching(/^#[0-9a-f]{6}$/),
        content: 'Alice 喜欢猫',
        createdAt: expect.any(String),
        updatedAt: expect.any(String),
        createdBy: 'plugin:helper',
      },
    });
    const ref = added.ok ? added.memory.ref : '';
    expect(await ctx().memories.add(web, 'Alice 喜欢猫')).toEqual({
      ok: false,
      error: `已有内容相同的记忆 ${ref}`,
    });
    expect(await ctx().memories.add(web, '  ')).toEqual({ ok: false, error: '记忆内容不能为空' });
    expect(await ctx().memories.add(web, '字'.repeat(201))).toEqual({
      ok: false,
      error: '记忆内容超过 200 字（当前 201 字），请缩短',
    });
    expect(await ctx().memories.add(web, '2026-11-09（周二）读书会')).toEqual({
      ok: false,
      error: '内容中的日期与星期不一致：2026-11-09 是周一，不是周二，请核对后重新填写',
    });
    expect(await ctx().memories.add('nosuch', '你好')).toEqual({ ok: false, error: '会话不存在' });

    // 一次回复最多改 10 条那一条只管回复里的工具
    for (let index = 0; index < 11; index++) {
      expect((await ctx().memories.add(web, `第 ${index} 条`)).ok).toBe(true);
    }
    const listed = await ctx().memories.list(web);
    expect(listed.ok && listed.memories.length).toBe(12);

    const panel = (await (
      await service.request(`/api/conversations/${web}/memories`)
    ).json()) as MemoriesResponse;
    expect(panel.memories[0]).toMatchObject({
      createdBy: 'plugin:helper',
      updatedBy: 'plugin:helper',
    });
  });

  it('每个会话最多 100 条', async () => {
    const { ctx, service } = await setup();
    const web = await service.storage.createConversation({ platform: 'web' });
    for (let index = 0; index < 100; index++) {
      expect((await ctx().memories.add(web, `第 ${index} 条`)).ok).toBe(true);
    }
    expect(await ctx().memories.add(web, '多一条')).toEqual({
      ok: false,
      error: '此会话的记忆已达上限（100 条），请先删除或合并几条',
    });
  });

  it('往事（合并成的）不在列出的里面，不占 100 条', async () => {
    const { ctx, service } = await setup();
    const web = await service.storage.createConversation({ platform: 'web' });
    await service.storage.mergeMemories({
      conversationId: web,
      digest: '往事',
      updates: [],
      deletes: [],
      expected: { memories: [], digest: undefined },
      by: 'merge',
    });
    expect(await ctx().memories.list(web)).toEqual({ ok: true, memories: [] });
    for (let index = 0; index < 100; index++) {
      expect((await ctx().memories.add(web, `第 ${index} 条`)).ok).toBe(true);
    }
    const listed = await ctx().memories.list(web);
    expect(listed.ok && listed.memories.length).toBe(100);
    expect((await service.storage.memoryDigest(web))?.content).toBe('往事');
  });

  it('记忆功能关着时列出、新增都失败', async () => {
    const { ctx, service } = await setup({ env: { LUOLI_MEMORY: 'off' } });
    const web = await service.storage.createConversation({ platform: 'web' });
    expect(await ctx().memories.add(web, '喜欢猫')).toEqual({
      ok: false,
      error: '记忆功能已关闭',
    });
    expect(await ctx().memories.list(web)).toEqual({ ok: false, error: '记忆功能已关闭' });
    expect(await service.storage.listMemories(web)).toEqual([]);
  });
});

describe('feeds', () => {
  /** 描述：盯 demo 的 search（q=sh），认 id，标题 title */
  const description = {
    service: 'demo',
    endpoint: 'search',
    params: { q: 'sh' },
    interval_minutes: 1,
    items: 'list',
    key: 'id',
    title: 'title',
    show: [],
  };

  it('只认这个会话的监听任务，结果同 read_feed；条数的上限照旧；定时任务、别的会话的不给', async () => {
    const monitors = layerFor([]);
    const { ctx, service } = await setup({ monitors });
    const web = await service.storage.createConversation({ platform: 'web' });
    const other = await service.storage.createConversation({ platform: 'web' });
    const trigger = { author: { name: 'Alice' }, messageId: 'm1' };
    const task = await service.storage.createTask({
      conversationId: web,
      action: '有新条目时说一声',
      schedule: { kind: 'monitor', monitor: description },
      source: trigger,
    });
    const scheduled = await service.storage.createTask({
      conversationId: web,
      action: '早安',
      schedule: { kind: 'daily', time: '08:00' },
      source: trigger,
      nextDueAt: at(60),
    });
    const source = monitors.feeds.ensureSource(
      { service: 'demo', endpoint: 'search', params: { q: 'sh' }, items: 'list', key: 'id' },
      at(0),
    );
    monitors.feeds.storeItems(
      source.id,
      ['a', 'b', 'c'].map((id) => ({ key: id, data: JSON.stringify({ id, title: `标题 ${id}` }) })),
      at(0),
    );

    const read = await ctx().feeds.read(web, `#${task.ref}`, { limit: 2 });
    expect(read.ok).toBe(true);
    const text = read.ok ? read.text : '';
    expect(text).toContain(`监听任务 #${task.ref} 已保存 3 条。以下为最新的 2 条，由新到旧。`);
    expect(text).toContain('标题 c');
    expect(text).toContain('标题 b');
    expect(text).not.toContain('标题 a');

    expect(await ctx().feeds.read(other, `#${task.ref}`)).toEqual({
      ok: false,
      error: '任务不存在',
    });
    expect(await ctx().feeds.read(web, `#${scheduled.ref}`)).toEqual({
      ok: false,
      error: '此任务为定时任务，没有保存的条目',
    });
    expect(await ctx().feeds.read(web, `#${task.ref}`, { limit: 21 })).toEqual({
      ok: false,
      error: 'limit 须为 1 到 20 的整数',
    });
  });
});

describe('settings', () => {
  it('读核心服务自己的设置，密钥和插件的项读不到；变了时通知，卸载以后不再通知', async () => {
    const { ctx, trial, uninstall } = await setup({ env: { LUOLI_API_KEY: 'sk-secret' } });
    const helper = ctx();
    expect(helper.settings.get('LUOLI_NAME')).toBe('洛璃');
    expect(helper.settings.get('LUOLI_WAKE_WORDS')).toEqual(['nori']);
    expect(helper.settings.get('LUOLI_API_KEY')).toBeUndefined();
    expect(helper.settings.get('LUOLI_PLUGIN_HELPER')).toBeUndefined();
    const values = helper.settings.values();
    expect(values.LUOLI_NAME).toBe('洛璃');
    expect(Object.keys(values)).not.toContain('LUOLI_API_KEY');
    expect(Object.keys(values)).not.toContain('LUOLI_PLUGIN_HELPER');
    expect(JSON.stringify(values)).not.toContain('sk-secret');

    const changes: string[][] = [];
    helper.settings.subscribe(({ changed }) => void changes.push([...changed]));
    await trial.settings.update({ LUOLI_NAME: '小璃' });
    // 模型的接口那几项照第一个来源；密钥变了不通知
    const { updateModelSources } = trial.settings;
    expect(helper.settings.get('LUOLI_MODEL')).toBe('test');
    await updateModelSources(patchSource('default', { apiKey: 'sk-other' }));
    expect(changes).toEqual([['LUOLI_NAME']]);
    const added = await updateModelSources(
      addSource({ name: '备用', baseURL: 'http://b.test/v1', models: [{ id: 'model-b' }] }),
    );
    if (!added.ok) throw new Error('应当加得上');
    expect(helper.settings.get('LUOLI_BASE_URL')).toBe('http://127.0.0.1:9/v1');
    expect(changes).toHaveLength(1);
    await updateModelSources(orderSources({ ids: [added.result.id, 'default'] }));
    expect(helper.settings.get('LUOLI_BASE_URL')).toBe('http://b.test/v1');
    expect(helper.settings.values().LUOLI_MODEL).toBe('model-b');
    expect(changes.splice(1).map((names) => names.sort())).toEqual([
      ['LUOLI_BASE_URL', 'LUOLI_MODEL', 'LUOLI_SESSION_HEADER'],
    ]);

    await uninstall();
    await trial.settings.update({ LUOLI_NAME: '洛璃' });
    expect(changes).toEqual([['LUOLI_NAME']]);
  });

  it('订阅者出错不影响设置的修改', async () => {
    const { ctx, trial } = await setup();
    ctx().settings.subscribe(() => {
      throw new Error('坏了');
    });
    ctx().settings.subscribe(async () => {
      throw new Error('也坏了');
    });
    const result = await trial.settings.update({ LUOLI_NAME: '小璃' });
    expect(result.ok).toBe(true);
    expect(trial.settings.values().LUOLI_NAME).toBe('小璃');
  });
});

describe('http', () => {
  it('建的请求器不连本机的地址', async () => {
    const { ctx } = await setup();
    const server = await serve((_request, response) => response.end('ok'));
    const requester = ctx().http.requester();
    const error = await requester.get(server.origin).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(FetchError);
    expect((error as FetchError).kind).toBe('blocked');
  });

  it('插件卸载时关掉它建的请求器', async () => {
    const closed: number[] = [];
    let count = 0;
    const createRequester = (): Requester => {
      const id = ++count;
      return {
        get: () => Promise.reject(new Error('不发')),
        post: () => Promise.reject(new Error('不发')),
        close: async () => void closed.push(id),
      };
    };
    const { ctx, uninstall } = await setup({ createRequester });
    ctx().http.requester();
    ctx().http.requester();
    expect(closed).toEqual([]);
    await uninstall();
    expect(closed.sort()).toEqual([1, 2]);
  });
});

describe('telegram', () => {
  const token = '123456:TEST-token_abc';
  const group: TelegramChat = { id: -1001, type: 'supergroup', title: '读书会' };

  /** 接上 Telegram 前端（本地假 Bot API）：白名单里只有 group 和私聊的 11 */
  async function withTelegram(s: Awaited<ReturnType<typeof setup>>) {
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
      tasks: s.service.tasks,
      pollTimeoutSeconds: 1,
    });
    cleanups.push(() => telegram.stop());
    await telegram.caughtUp;
    return { api, telegram, settings };
  }

  it('没启动 Telegram 时返回失败', async () => {
    const { ctx } = await setup();
    expect(await ctx().telegram.send(group.id, '你好')).toEqual({
      ok: false,
      error: 'Telegram 未启动',
    });
  });

  it('发到白名单里的群：排版同她的回复，能回复某一条；不进历史；白名单外的失败', async () => {
    const bot: { access?: TelegramAccess } = {};
    const s = await setup({ telegram: () => bot.access });
    const { api, telegram } = await withTelegram(s);
    bot.access = telegram.bot;

    const sent = await s.ctx().telegram.send(group.id, '**新书** 到了');
    expect(sent).toEqual({ ok: true, messageIds: [expect.any(Number)] });
    expect(api.delivered).toHaveLength(1);
    expect(api.delivered[0]).toMatchObject({ kind: 'rich', chatId: String(group.id) });

    const first = sent.ok ? sent.messageIds[0]! : 0;
    const replied = await s.ctx().telegram.send(String(group.id), '补充一句', { replyTo: first });
    expect(replied.ok).toBe(true);
    expect(api.delivered[1]).toMatchObject({ replyTo: first });

    expect(await s.ctx().telegram.send(-1002, '你好')).toEqual({
      ok: false,
      error: '此聊天不在白名单中',
    });
    expect(await s.ctx().telegram.send(22, '你好')).toEqual({
      ok: false,
      error: '此聊天不在白名单中',
    });
    expect(await s.ctx().telegram.send(11, '私聊你好')).toMatchObject({ ok: true });
    expect(await s.ctx().telegram.send(group.id, '  ')).toEqual({
      ok: false,
      error: '消息内容不能为空',
    });
    // 不进历史：发过以后这个群也没有会话
    expect(await s.service.storage.listConversations('telegram')).toEqual([]);
  });

  describe('管理成员、删除消息（ADR-0048；整条链见 src/server/telegram-members.test.ts、telegram-messages.test.ts）', () => {
    /** 一次由 owner（11）在群里要求的工具调用；front 收到的要求记在 requests、deletions 里 */
    async function managing(options: Parameters<typeof setup>[0] = {}) {
      const requests: MemberRequest[] = [];
      const deletions: DeleteRequest[] = [];
      const front = {
        deleteMessages: async (request: DeleteRequest) => {
          deletions.push(request);
          return { ok: true, text: '好' };
        },
        manageMember: async (request: MemberRequest) => {
          requests.push(request);
          return { ok: true, text: '好' };
        },
      } as unknown as TelegramAccess;
      const s = await setup({
        telegram: () => front,
        ...options,
        env: { LUOLI_TELEGRAM_OWNER: '11', ...options.env },
      });
      const id = await s.service.storage.createConversation({
        platform: 'telegram',
        platformConversationId: String(group.id),
      });
      const context: ToolContext = {
        conversation: { id },
        replyId: 'r1',
        toolCallId: 'call-1',
        purpose: 'reply',
        triggers: [{ author: { id: '11', name: 'Alice' }, messageId: 'm1' }],
        abortSignal: new AbortController().signal,
        logger: silentLogger,
        env: {},
      };
      return { ...s, id, requests, deletions, context };
    }

    it('群从会话来；uid 写成一样的，时长只给封禁、禁言', async () => {
      const { ctx, id, requests, context } = await managing();
      const { telegram } = ctx();
      await telegram.manageMember(context, { action: 'mute', uid: '0022', minutes: 60 });
      await telegram.manageMember(context, { action: 'kick', uid: '22', minutes: 60 });
      const common = { conversationId: id, chatId: String(group.id), uid: '22', requester: '11' };
      expect(requests).toMatchObject([
        { ...common, action: 'mute', minutes: 60, toolCallId: 'call-1' },
        { ...common, action: 'kick' },
      ]);
      expect(requests[1]).not.toHaveProperty('minutes');
    });

    it('不是 owner 要求的不交给前端；没启动 Telegram；参数不对', async () => {
      const s = await managing();
      const ban = { action: 'ban', uid: '22' } as const;
      const manage = (context: ToolContext, input: unknown) =>
        s.ctx().telegram.manageMember(context, input as typeof ban);
      const failed = (error: string) => ({ ok: false, error });
      expect(await manage({ ...s.context, triggers: [] }, ban)).toEqual(
        failed('此操作仅限 owner 要求，未执行'),
      );
      expect(await manage(s.context, { ...ban, uid: 22 })).toEqual(failed('uid 须为字符串'));
      expect(await manage(s.context, { ...ban, uid: '甲' })).toEqual(failed('uid 须为正整数'));
      expect(await manage(s.context, { ...ban, minutes: 0 })).toEqual(failed('minutes 须为正整数'));
      expect(await manage(s.context, { ...ban, action: 'promote' })).toEqual(
        failed('action 须为 ban、kick、mute、unban、unmute 之一'),
      );
      expect(s.requests).toEqual([]);

      const offline = await managing({ telegram: () => undefined });
      expect(await offline.ctx().telegram.manageMember(offline.context, ban)).toEqual(
        failed('Telegram 未启动'),
      );
    });

    it('删除消息：聊天从会话来，填的几项、引起回复的消息原样交过去；参数不对的不交', async () => {
      const s = await managing();
      const { telegram } = s.ctx();
      const triggers = [
        { author: { id: '11', name: 'Alice' }, messageId: 'm1', platformMessageId: '1080' },
      ];
      const context = { ...s.context, triggers };
      const input = { action: 'delete', from: 1024, to: 1080, uid: 'self' } as const;
      expect(await telegram.manageMessages(context, input)).toEqual({ ok: true, text: '好' });
      expect(s.deletions).toMatchObject([
        {
          conversationId: s.id,
          chatId: String(group.id),
          requester: '11',
          toolCallId: 'call-1',
          select: { from: 1024, to: 1080, uid: 'self' },
          triggers: [{ messageId: 'm1', platformMessageId: '1080' }],
        },
      ]);

      const failed = (error: string) => ({ ok: false, error });
      const manage = (given: object, from: ToolContext = context) =>
        telegram.manageMessages(from, { action: 'delete', ...given } as typeof input);
      expect(await manage({ ids: [1.5] })).toEqual(failed('ids 须为整数的数组'));
      expect(await manage({ ids: 1 })).toEqual(failed('ids 须为整数的数组'));
      expect(await manage({ from: '1' })).toEqual(failed('from 须为整数'));
      expect(await manage({ last: 0 })).toEqual(failed('last 须为正整数'));
      expect(await manage({ last: 1, uid: 22 })).toEqual(failed('uid 须为字符串'));
      expect(await manage({ last: 1, action: 'pin' })).toEqual(failed('action 须为 delete'));
      expect(await manage({ last: 1 }, { ...context, triggers: [] })).toEqual(
        failed('此操作仅限 owner 要求，未执行'),
      );
      expect(s.deletions).toHaveLength(1);
    });

    it('按新的配置重新安装过，以前交去的要求就不算还装着', async () => {
      const { ctx, trial, requests, context } = await managing({
        config: z.object({ HELPER_COUNT: z.int().min(1).max(9).default(1).meta({ title: '数' }) }),
      });
      await ctx().telegram.manageMember(context, { action: 'ban', uid: '22' });
      expect(requests[0]!.installed()).toBe(true);
      expect((await trial.settings.update({ HELPER_COUNT: 2 })).ok).toBe(true);
      expect(requests[0]!.installed()).toBe(false);
      await ctx().telegram.manageMember(context, { action: 'ban', uid: '22' });
      expect(requests[1]!.installed()).toBe(true);
    });
  });

  it('只能编辑、删除本插件发出的消息', async () => {
    const bot: { access?: TelegramAccess } = {};
    const s = await setup({ telegram: () => bot.access });
    const { api, telegram, settings } = await withTelegram(s);
    bot.access = telegram.bot;

    const sent = await s.ctx().telegram.send(group.id, '投票进行中');
    const id = sent.ok ? sent.messageIds[0]! : 0;
    expect(await s.ctx().telegram.edit(group.id, id, '投票已结束')).toEqual({ ok: true });
    expect(api.edits).toEqual([{ chatId: String(group.id), messageId: id, text: '投票已结束' }]);
    expect(await s.ctx().telegram.edit(group.id, id + 100, '改别人的')).toEqual({
      ok: false,
      error: '仅能编辑本插件本次启动后发出的消息',
    });

    expect(await s.ctx().telegram.delete(group.id, id + 100)).toEqual({
      ok: false,
      error: '仅能删除本插件本次启动后发出的消息',
    });
    // 移出白名单以后不能再动
    settings.chats = new Set();
    expect(await s.ctx().telegram.delete(group.id, id)).toEqual({
      ok: false,
      error: '此聊天不在白名单中',
    });
    settings.chats = new Set([String(group.id)]);
    expect(await s.ctx().telegram.delete(group.id, id)).toEqual({ ok: true });
    expect(api.deleted).toEqual([{ chatId: String(group.id), messageId: id }]);
    expect(await s.ctx().telegram.delete(group.id, id)).toEqual({
      ok: false,
      error: '仅能删除本插件本次启动后发出的消息',
    });
  });

  it('建任务时问前端收不收：移出白名单的群不建', async () => {
    const bot: { access?: TelegramAccess } = {};
    const s = await setup({ telegram: () => bot.access });
    const { telegram, settings } = await withTelegram(s);
    bot.access = telegram.bot;
    const id = await s.service.storage.createConversation({
      platform: 'telegram',
      platformConversationId: String(group.id),
      title: group.title,
    });
    s.service.tasks!.start();
    const daily = { action: '早安', kind: 'daily', time: '08:00' } as const;

    expect((await s.ctx().tasks.create(id, daily)).ok).toBe(true);
    settings.chats = new Set();
    expect(await s.ctx().tasks.create(id, daily)).toEqual({
      ok: false,
      error: '此会话不接收任务',
    });
    expect(await s.service.storage.listTasks({ conversationId: id })).toHaveLength(1);
  });

  it('往白名单里的群写事件、让她回一次：bot 回到群里；移出白名单的群不收，不写', async () => {
    const bot: { access?: TelegramAccess } = {};
    const s = await setup({ telegram: () => bot.access });
    const { api, telegram, settings } = await withTelegram(s);
    bot.access = telegram.bot;
    const id = await s.service.storage.createConversation({
      platform: 'telegram',
      platformConversationId: String(group.id),
      title: group.title,
    });
    const broadcast = vi.spyOn(s.service.events, 'broadcast');

    expect(await s.ctx().sessions.event(id, '新书到了', { reply: true })).toEqual({ ok: true });
    await until(() => api.delivered.length > 0, 'bot 的回复');
    expect(api.delivered[0]).toMatchObject({ chatId: String(group.id), text: '好的' });
    expect(promptText(s.model, 0)).toContain('来自插件 helper：新书到了');
    // 「此刻」里这次回复标出是哪个插件写的（Telegram 这条路也带着插件名）
    const started = broadcast.mock.calls.flatMap(([name, data]) => {
      const event = data as LiveEvent;
      return name === 'live' && event.type === 'start' ? [event.tasks] : [];
    });
    expect(started).toEqual([
      [{ id: expect.any(Number), ref: '', action: '新书到了', event: 'plugin', plugin: 'helper' }],
    ]);

    settings.chats = new Set();
    const before = (await s.messages(id)).length;
    expect(await s.ctx().sessions.event(id, '又到了一批', { reply: true })).toEqual({
      ok: false,
      error: '此会话不接收事件',
    });
    expect(await s.ctx().sessions.event(id, '又到了一批')).toEqual({
      ok: false,
      error: '此会话不接收事件',
    });
    expect(await s.messages(id)).toHaveLength(before);
  });
});
