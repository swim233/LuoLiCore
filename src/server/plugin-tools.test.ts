import { join } from 'node:path';
import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  defineTool,
  ToolError,
  type InstalledTool,
  type Storage,
  type ToolContext,
  type ToolSettingValue,
} from '../core/index.js';
import { createRequester } from '../net/index.js';
import { closeAll, onClose, onlyLoopback, serve } from '../net/test-server.js';
import { declarePlugin } from './plugin-host/declaration.js';
import type { Env } from '../shared/config.js';
import { parseServerConfig } from './config.js';
import { openFeedsDb } from './feeds-db.js';
import { createPluginToolExtras, quotaKey } from './plugin-tools.js';
import { localDay } from './services/layer.js';
import { fakeService, tempDir } from './services/test-services.js';
import { readSettingsFile } from './settings/file.js';
import { testPlugins, testService, testStorage } from './test-kit.js';
import type { SettingsPatchError, SettingsResponse } from './types.js';

// 插件的工具用上自己的设置项和每天的计数（ADR-0023）：设置项的值是回复开始时的那一份，计数和服务的请求数记在
// feeds.db 的同一张表里（键不同），GET /api/settings 给出每个工具今天的调用次数和每天的上限

afterEach(closeAll);

const cleanups: Array<() => Promise<unknown> | unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitUntil(check: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('等待超时');
    await sleep(5);
  }
}

type StreamResult = Awaited<ReturnType<MockLanguageModelV4['doStream']>>;
type StreamPart = StreamResult['stream'] extends ReadableStream<infer P> ? P : never;
const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};

/**
 * 最后一条用户消息里写着「调用 工具名 {参数}」时调那个工具（gate 给了时先等它开），工具的结果回来以后、或者
 * 没写时回答「好」
 */
function scripted() {
  const control: { gate?: Promise<void> } = {};
  let calls = 0;
  const model = new MockLanguageModelV4({
    doStream: async ({ prompt }) => {
      const last = prompt.at(-1);
      const text =
        last?.role === 'user'
          ? last.content.map((part) => (part.type === 'text' ? part.text : '')).join('')
          : '';
      const match = /调用 (\w+) (\{.*\})/.exec(text);
      if (match) await control.gate;
      const chunks: StreamPart[] = match
        ? [
            {
              type: 'tool-call',
              toolCallId: `call-${++calls}`,
              toolName: match[1]!,
              input: match[2]!,
            },
            { type: 'finish', finishReason: { unified: 'tool-calls', raw: undefined }, usage },
          ]
        : [
            { type: 'text-start', id: 't' },
            { type: 'text-delta', id: 't', delta: '好' },
            { type: 'text-end', id: 't' },
            { type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage },
          ];
      return { stream: simulateReadableStream({ chunks }) };
    },
  });
  return { model, control };
}

/** 工具执行时拿到的 ctx（设置项、计数）记在这里 */
type Seen = Pick<ToolContext, 'settings' | 'quota'>;

/**
 * 两个插件。gizmo：三项设置（GIZMO_COUNT 整数、GIZMO_FLAG 开关、GIZMO_LIMIT 整数）；工具 lookup（每天的上限是
 * GIZMO_LIMIT，名称「今日查询」；参数 take 为真时占一次计数，fail 为真时以错误结束）、工具 other（没有上限）；
 * 服务 lookup（和工具同名，看计数撞不撞）。bare：没有设置项的插件，工具 bare
 */
function pluginsFor(origin: string, seen: Map<string, Seen[]>) {
  const record = (name: string, ctx: ToolContext) =>
    seen.set(name, [...(seen.get(name) ?? []), { settings: ctx.settings, quota: ctx.quota }]);
  const tool = (name: string) =>
    defineTool({
      name,
      description: name,
      input: z.object({ take: z.boolean().optional(), fail: z.boolean().optional() }),
      execute: ({ take, fail }, ctx) => {
        record(name, ctx);
        if (fail) throw new ToolError('不行');
        if (take) return ctx.quota?.take() ? 'taken' : 'full';
        return 'ok';
      },
    });
  return [
    declarePlugin({
      name: 'gizmo',
      settings: [
        { name: 'GIZMO_COUNT', title: '条数', kind: 'int', default: 3, min: 1, max: 10 },
        { name: 'GIZMO_FLAG', title: '开关', kind: 'switch', default: true },
        { name: 'GIZMO_LIMIT', title: '上限', kind: 'int', default: 2, min: 1, max: 100 },
      ],
      tools: [tool('lookup'), tool('other')],
      services: [fakeService({ name: 'lookup', baseUrl: origin })],
      quotas: [{ tool: 'lookup', setting: 'GIZMO_LIMIT', title: '今日查询' }],
    }),
    declarePlugin({ name: 'bare', tools: [tool('bare')] }),
  ];
}

/** 照 main.ts 装一套；现在是可以拨的（clock.at） */
async function setup({ env = {}, storage }: { env?: Env; storage?: Storage } = {}) {
  const server = await serve((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end('{"list":[]}');
  });
  const clock = { at: new Date('2026-12-06T10:00:00+08:00') };
  const now = () => clock.at;
  const seen = new Map<string, Seen[]>();
  const path = join(tempDir(), 'settings.json');
  const fullEnv: Env = {
    LUOLI_BASE_URL: 'https://api.example.com/v1',
    LUOLI_MODEL: 'some-model',
    LUOLI_SETTINGS_FILE: path,
    ...env,
  };
  const prepared = testPlugins(pluginsFor(server.origin, seen));
  const parsed = parseServerConfig(fullEnv, {
    systemUser: () => 'alice',
    pluginSettings: prepared.settings,
    file: readSettingsFile(path),
  });
  if (!parsed.ok) throw new Error(parsed.error);
  const feeds = openFeedsDb(':memory:');
  const requester = createRequester({ isBlocked: onlyLoopback });
  onClose(async () => {
    await requester.close();
    feeds.close();
  });
  const { model, control } = scripted();
  const service = await testService({
    ...(storage ? { storage } : {}),
    model,
    settings: { current: parsed.settings, startup: parsed.startup },
    plugins: { prepared, env: fullEnv, feeds, requester, now },
  });
  cleanups.push(() => service.sessions!.close(0, 300));
  cleanups.push(() => service.tasks!.stop());

  const patch = async (values: Record<string, unknown>) => {
    const response = await service.request('/api/settings', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ values }),
    });
    return { status: response.status, body: (await response.json()) as SettingsPatchError };
  };
  const get = async () =>
    (await (await service.request('/api/settings')).json()) as SettingsResponse;
  const send = (text: string, conversationId?: string) =>
    service.request('/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text, ...(conversationId ? { conversationId } : {}) }),
    });
  const chat = async (text: string, conversationId?: string) => {
    const response = await send(text, conversationId);
    expect(response.status).toBe(200);
    await response.text();
    return response.headers.get('x-conversation-id')!;
  };
  /** 这次回复用的工具里的某一个 */
  const replyTool = (name: string) =>
    service.toolbox!.forReply().tools.find(({ definition }) => definition.name === name)!;
  return { service, model, control, clock, seen, feeds, patch, get, send, chat, replyTool };
}

describe('设置项', () => {
  it('插件的工具拿到所属插件的设置项此刻的值（整数是数字、开关是布尔）；没有设置项的插件是空的', async () => {
    const { chat, seen } = await setup({ env: { GIZMO_COUNT: '4' } });
    const id = await chat('调用 lookup {}');
    await chat('调用 bare {}', id);

    expect(seen.get('lookup')![0]!.settings).toEqual({
      GIZMO_COUNT: 4,
      GIZMO_FLAG: true,
      GIZMO_LIMIT: 2,
    });
    expect(seen.get('bare')![0]!.settings).toEqual({});
    expect(seen.get('bare')![0]!.quota).toBeUndefined();
  });

  it('清单没换、设置项的值没变时给的是同一份清单（核心据此不重建呈现历史的函数）；值变了换新的一份', async () => {
    const { service, patch } = await setup();
    const first = service.toolbox!.forReply().tools;
    expect(service.toolbox!.forReply().tools).toBe(first);

    await patch({ GIZMO_COUNT: 5 });
    const next = service.toolbox!.forReply().tools;
    expect(next).not.toBe(first);
    expect(service.toolbox!.forReply().tools).toBe(next);
  });

  it('attach：同一份清单，设置项的值变了给新的一份、里面是新值；变回去也重算；别的插件、不是插件的工具原样', () => {
    const plugins = pluginsFor('http://127.0.0.1:9', new Map());
    const values: Record<string, ToolSettingValue> = { GIZMO_COUNT: 3, GIZMO_FLAG: true };
    const settings = { pluginValue: (name: string) => values[name] };
    const feeds = openFeedsDb(':memory:');
    onClose(async () => feeds.close());
    const extras = createPluginToolExtras({ plugins, settings, feeds });
    const outsider = defineTool({
      name: 'outsider',
      description: 'outsider',
      input: z.object({}),
      execute: () => 'ok',
    });
    const tools: InstalledTool[] = [
      ...plugins.flatMap((plugin) => plugin.tools.map((definition) => ({ definition, env: {} }))),
      { definition: outsider, env: {} },
    ];
    const settingsIn = (list: readonly InstalledTool[], name: string) =>
      list.find(({ definition }) => definition.name === name)!.settings;

    const first = extras.attach(tools);
    expect(settingsIn(first, 'lookup')).toEqual({ GIZMO_COUNT: 3, GIZMO_FLAG: true });
    expect(extras.attach(tools)).toBe(first);

    values.GIZMO_COUNT = 7;
    const second = extras.attach(tools);
    expect(second).not.toBe(first);
    expect(settingsIn(second, 'lookup')).toEqual({ GIZMO_COUNT: 7, GIZMO_FLAG: true });
    expect(settingsIn(second, 'other')).toEqual({ GIZMO_COUNT: 7, GIZMO_FLAG: true });
    // 先给的那一份不跟着变（进行中的回复照它开始时的）
    expect(settingsIn(first, 'lookup')).toEqual({ GIZMO_COUNT: 3, GIZMO_FLAG: true });
    expect(settingsIn(second, 'bare')).toEqual({});
    const unchanged = second.find(({ definition }) => definition.name === 'outsider');
    expect(unchanged).toBe(tools.at(-1));

    values.GIZMO_COUNT = 3;
    const third = extras.attach(tools);
    expect(third).not.toBe(second);
    expect(settingsIn(third, 'lookup')).toEqual({ GIZMO_COUNT: 3, GIZMO_FLAG: true });
  });

  it('保存后下一次回复生效；进行中的回复照它开始时的', async () => {
    const { chat, send, patch, seen, model, control } = await setup();
    const id = await chat('一');
    let open!: () => void;
    control.gate = new Promise<void>((resolve) => (open = resolve));

    const replying = send('调用 lookup {}', id);
    await waitUntil(() => model.doStreamCalls.length === 2);
    expect((await patch({ GIZMO_COUNT: 9, GIZMO_FLAG: false })).status).toBe(200);
    open();
    await (await replying).text();
    await chat('调用 lookup {}', id);

    expect(seen.get('lookup')!.map(({ settings }) => settings)).toEqual([
      { GIZMO_COUNT: 3, GIZMO_FLAG: true, GIZMO_LIMIT: 2 },
      { GIZMO_COUNT: 9, GIZMO_FLAG: false, GIZMO_LIMIT: 2 },
    ]);
  });
});

describe('每天的计数', () => {
  it('占一次记一次（feeds.db，键 tool:lookup，和同名服务的请求数互不影响）；到了上限占不到；上限跟着当前的设置', async () => {
    const { replyTool, feeds, clock, patch, service } = await setup();
    const quota = replyTool('lookup').quota!;
    const day = localDay(clock.at);

    expect(quota.limit()).toBe(2);
    expect(quota.take()).toBe(true);
    expect(quota.take()).toBe(true);
    expect(quota.take()).toBe(false);
    expect(quota.used()).toBe(2);
    expect(feeds.requestsOn(quotaKey('lookup'), day)).toBe(2);

    await service.layer!.call('lookup', 'search');
    expect(feeds.requestsOn('lookup', day)).toBe(1);
    expect(quota.used()).toBe(2);

    // 上限取当前的设置（不用等下一次回复，口子是同一个）
    await patch({ GIZMO_LIMIT: 3 });
    expect(quota.limit()).toBe(3);
    expect(quota.take()).toBe(true);
    expect(quota.take()).toBe(false);
    expect(replyTool('other').quota).toBeUndefined();
  });

  it('隔天重新算（按服务器的时区，不按 UTC）', async () => {
    const { replyTool, clock } = await setup();
    const quota = replyTool('lookup').quota!;
    // 照本机的时区造本地午夜的前后两刻（不假定测试机在哪个时区）。本机不在 UTC 时，这两刻在 UTC 里是同一天，
    // 照 UTC 算就不会重新算；本机就在 UTC 时两种算法分不出来，这条只验到隔天重新算
    clock.at = new Date(2026, 11, 6, 23, 58);
    quota.take();
    quota.take();
    expect(quota.take()).toBe(false);

    clock.at = new Date(2026, 11, 6, 23, 59, 59, 999);
    expect(quota.used()).toBe(2);

    clock.at = new Date(2026, 11, 7, 0, 1);
    expect(quota.used()).toBe(0);
    expect(quota.take()).toBe(true);
  });

  it('重启后接着算（记在 feeds.db 的文件里）', () => {
    const file = join(tempDir(), 'feeds.db');
    const plugins = pluginsFor('http://127.0.0.1:9', new Map());
    const settings = { pluginValue: (name: string) => (name === 'GIZMO_LIMIT' ? 5 : undefined) };
    const first = openFeedsDb(file);
    const before = createPluginToolExtras({ plugins, settings, feeds: first });
    before.quotaOf('lookup')!.take();
    before.quotaOf('lookup')!.take();
    first.close();

    const again = openFeedsDb(file);
    onClose(async () => again.close());
    const after = createPluginToolExtras({ plugins, settings, feeds: again });
    expect(after.quotaOf('lookup')!.used()).toBe(2);
    expect(after.quotaRow('lookup')).toEqual({ title: '今日查询', today: 2, max: 5 });
  });

  it('工具执行时 ctx.quota 就是这个口子', async () => {
    const { chat, seen, feeds, clock } = await setup();
    const id = await chat('调用 lookup {"take":true}');
    await chat('调用 lookup {"take":true}', id);
    await chat('调用 lookup {"take":true}', id);

    expect(feeds.requestsOn(quotaKey('lookup'), localDay(clock.at))).toBe(2);
    expect(seen.get('lookup')!.at(-1)!.quota!.used()).toBe(2);
  });
});

describe('GET /api/settings', () => {
  it('每个工具今天调用了几次、没成功的几次；声明了每天上限的工具带名称、今天的数、此刻的上限（取的时候现算）', async () => {
    const { chat, get, replyTool, patch } = await setup();
    const id = await chat('调用 lookup {}');
    await chat('调用 lookup {"fail":true}', id);
    await chat('调用 other {}', id);
    replyTool('lookup').quota!.take();

    const { tools } = await get();
    const row = (name: string) => tools.find((entry) => entry.name === name)!;
    expect(row('lookup')).toMatchObject({
      callsToday: { total: 2, failed: 1 },
      quota: { title: '今日查询', today: 1, max: 2 },
    });
    expect(row('other')).toMatchObject({ callsToday: { total: 1, failed: 0 } });
    expect(row('other')).not.toHaveProperty('quota');
    expect(row('create_task').callsToday).toEqual({ total: 0, failed: 0 });

    const changed = await patch({ GIZMO_LIMIT: 4 });
    expect(changed.status).toBe(200);
    expect((await get()).tools.find((entry) => entry.name === 'lookup')!.quota!.max).toBe(4);
  });

  it('读工具调用表出错时照常回 200：各行不带今天的调用次数，每天的上限照给，记一行 settings.usage_failed', async () => {
    const storage = testStorage();
    storage.toolCallTotals = () => Promise.reject(new Error('disk I/O error'));
    const { service, replyTool } = await setup({ storage });
    replyTool('lookup').quota!.take();

    const response = await service.request('/api/settings');
    expect(response.status).toBe(200);
    const { tools } = (await response.json()) as SettingsResponse;
    expect(tools.length).toBeGreaterThan(0);
    for (const row of tools) expect(row).not.toHaveProperty('callsToday');
    expect(tools.find((entry) => entry.name === 'lookup')!.quota).toEqual({
      title: '今日查询',
      today: 1,
      max: 2,
    });
    expect(service.entries.filter(({ msg }) => msg === 'settings.usage_failed')).toHaveLength(1);
  });
});
