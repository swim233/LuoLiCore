import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  defineTool,
  silentLogger,
  type ConversationSettings,
  type ToolContext,
} from '../core/index.js';
import { createRequester } from '../net/index.js';
import { closeAll, onClose, onlyLoopback, serve } from '../net/test-server.js';
import { ServiceConfigError } from '../plugin-api.js';
import { fixturePrompts } from '../core/test-prompts.js';
import { declarePlugin } from './plugin-host/declaration.js';
import type { Env } from '../shared/config.js';
import { parseServerConfig } from './config.js';
import { openFeedsDb } from './feeds-db.js';
import { fakeService, tempDir } from './services/test-services.js';
import { countsFrom, type RequestCounts } from './request-counts.js';
import type { SettingValues } from './settings/definitions.js';
import { readSettingsFile } from './settings/file.js';
import { canDispatch, conversationSource } from './settings/runtime.js';
import { createSourceLists } from './settings/source-lists.js';
import { createHistoryIndex, type HistoryIndex } from './history/indexer.js';
import { openSearchDb } from './history/search-db.js';
import { assembleTools, testPlugins, testService, testStorage } from './test-kit.js';
import { createToolCatalog, type ToolBox } from './toolbox.js';
import type { SettingsEvent, SettingsPatchError, SettingsResponse } from './types.js';

// 服务在运行中安装和卸下（ADR-0023）：经改设置的接口改插件的项，保存后服务层、工具清单、监听跟着此刻的情况；
// 一个服务的凭据保存前一起检查。外部服务是本地 HTTP 服务，模型是 mock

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

const tokenOne = 'token-one-0123456789';
const tokenTwo = 'token-two-9876543210';
const keyOne = 'KEY-first-abcdef123456';

const serviceToolNames = ['read_docs', 'call_service'];
const taskToolNames = ['create_task', 'list_tasks', 'cancel_task', 'update_task'];
const monitorToolNames = ['try_monitor', 'read_feed'];
const memoryToolNames = ['add_memory', 'update_memory', 'delete_memory'];
/** 检索、读取历史消息：接在记忆的工具后面；没给检索的索引时（search.db 打不开）这次运行不发给模型 */
const historyToolNames = ['search_history', 'read_history'];
const fileToolNames = ['send_file', 'send_text_file'];
/** 最后是查看原图、分派和中止 worker（下面都关着，发给模型的里没有） */
const imageToolNames = ['get_original_image'];

// ─── 模型 ───────────────────────────────────────────────────────────────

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

/** 第 index 次请求发给模型的工具名 */
const namesOf = (model: MockLanguageModelV4, index: number) =>
  (model.doStreamCalls[index]?.tools ?? []).map((tool) => tool.name);

/** 第 index 次请求里某个工具的参数结构有没有某个字段 */
function hasField(model: MockLanguageModelV4, index: number, tool: string, field: string) {
  const found = (model.doStreamCalls[index]?.tools ?? []).find((entry) => entry.name === tool);
  const schema = found && 'inputSchema' in found ? found.inputSchema : undefined;
  return Object.keys((schema as { properties?: object } | undefined)?.properties ?? {}).includes(
    field,
  );
}

// ─── 插件 ───────────────────────────────────────────────────────────────

/**
 * 两个插件。alpha：服务 demo（凭据 DEMO_TOKEN 放进请求头 X-Token）、要凭据的工具 search（SEARCH_KEY，结果
 * 是它拿到的值）。beta：服务 other（OTHER_KEY 能由文件 OTHER_KEY_FILE 给出、多行；OTHER_ID），自己写认证：
 * 私钥不以 KEY- 开头时报 OTHER_KEY 有误
 */
function pluginsFor(origin: string) {
  return [
    declarePlugin({
      name: 'alpha',
      credentials: [
        { name: 'DEMO_TOKEN', title: '口令', secret: true },
        { name: 'SEARCH_KEY', title: '搜索 key', secret: true },
      ],
      tools: [
        defineTool({
          name: 'search',
          description: 'search',
          input: z.object({}),
          env: ['SEARCH_KEY'],
          execute: (_input, ctx) => `key=${ctx.env.SEARCH_KEY}`,
        }),
      ],
      services: [
        fakeService({
          baseUrl: origin,
          env: ['DEMO_TOKEN'],
          auth: { type: 'header', header: 'X-Token', env: 'DEMO_TOKEN' },
        }),
      ],
    }),
    declarePlugin({
      name: 'beta',
      credentials: [
        {
          name: 'OTHER_KEY',
          title: '私钥',
          secret: true,
          multiline: true,
          fileEnv: 'OTHER_KEY_FILE',
        },
        { name: 'OTHER_ID', title: '账号 ID' },
      ],
      services: [
        fakeService({
          name: 'other',
          baseUrl: origin,
          env: ['OTHER_KEY', 'OTHER_ID'],
          auth: {
            type: 'custom',
            setup: (values) => {
              if (!values.OTHER_KEY!.startsWith('KEY-')) {
                throw new ServiceConfigError('OTHER_KEY 不是有效的私钥', {
                  variable: 'OTHER_KEY',
                });
              }
              return () => ({ 'X-Key': values.OTHER_KEY!.slice(0, 8) });
            },
          },
        }),
      ],
    }),
  ];
}

// ─── 装一套 ─────────────────────────────────────────────────────────────

/**
 * 照 main.ts 装一套：设置文件在临时目录里（file 给了时先写进去），环境变量是 env；外部服务的每个接口回
 * { list: [], echo: … }（echo 里有两把口令，看服务层抹没抹）；连着一个 SSE 的面板
 */
/**
 * history 时照服务的接法给检索历史消息的索引（临时目录里的 search.db）；不给时同 search.db 打不开。notePrompts 时
 * 提示词用测试的固定副本，「之前的对话」的两个文件由覆盖目录换成带附注变量的假内容。
 * worker 的开关默认关着：能分派时她的工具另换过一遍（见 worker/arrange.test.ts），这里看工具箱本来给的
 */
async function setup({
  env = {},
  file,
  history = false,
  notePrompts = false,
  more = [],
}: {
  env?: Env;
  file?: Record<string, string>;
  history?: boolean;
  notePrompts?: boolean;
  /** 另外几个插件 */
  more?: ReturnType<typeof declarePlugin>[];
} = {}) {
  const server = await serve((request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(
      JSON.stringify({
        list: [{ id: 'a', title: '标题 a' }],
        echo: `${tokenOne} ${tokenTwo} ${keyOne}`,
        path: request.url,
      }),
    );
  });
  const dir = tempDir();
  const path = join(dir, 'settings.json');
  if (file) writeFileSync(path, JSON.stringify(file));
  const fullEnv: Env = {
    LUOLI_BASE_URL: 'https://api.example.com/v1',
    LUOLI_MODEL: 'some-model',
    LUOLI_SETTINGS_FILE: path,
    LUOLI_WORKER: 'off',
    ...env,
  };
  const plugins = [...pluginsFor(server.origin), ...more];
  const prepared = testPlugins(plugins);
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
  const storage = testStorage();
  let index: HistoryIndex | undefined;
  if (history) {
    index = createHistoryIndex({
      db: openSearchDb(join(dir, 'search.db')),
      storage,
      logger: silentLogger,
    });
    cleanups.push(() => index!.close());
  }
  let overrideDir: string | undefined;
  if (notePrompts) {
    overrideDir = join(dir, 'prompts');
    mkdirSync(overrideDir);
    writeFileSync(join(overrideDir, 'prior-summary.md'), '假的摘要说明{{note}}。\n\n{{summary}}\n');
    writeFileSync(join(overrideDir, 'cleared.md'), '假的清空于 {{time}}{{note}}。\n');
  }
  const service = await testService({
    model,
    storage,
    settings: { current: parsed.settings, startup: parsed.startup },
    plugins: { prepared, env: fullEnv, feeds, requester },
    ...(index ? { history: { index } } : {}),
    ...(overrideDir ? { prompts: { dir: fixturePrompts, overrideDir } } : {}),
  });
  cleanups.push(() => service.sessions!.close(0, 300));
  cleanups.push(() => service.tasks!.stop());
  const events = await panel(service.request);
  const layer = service.layer!;
  const toolbox = service.toolbox!;

  const patch = async (values: Record<string, unknown>) => {
    const response = await service.request('/api/settings', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ values }),
    });
    const text = await response.text();
    return { status: response.status, text, body: JSON.parse(text) as SettingsPatchError };
  };
  const get = async () => {
    const response = await service.request('/api/settings');
    const text = await response.text();
    return { text, body: JSON.parse(text) as SettingsResponse };
  };
  const serviceRow = async (name: string) =>
    (await get()).body.services.find((row) => row.name === name)!;
  /** 发一条网页消息（或 CLI 的，给了 author 时），把回复读完；返回会话 id */
  const chat = async (text: string, conversationId?: string, author?: string) => {
    const response = await service.request('/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        text,
        ...(conversationId ? { conversationId } : {}),
        ...(author ? { platform: 'cli', author } : {}),
      }),
    });
    expect(response.status).toBe(200);
    await response.text();
    return response.headers.get('x-conversation-id')!;
  };
  const logs = (msg: string) => service.entries.filter((entry) => entry.msg === msg);
  /** 照此刻的工具清单直接调一个工具（ctx 照核心给的样子） */
  const run = async (name: string, input: unknown, conversationId: string) => {
    const tool = toolbox.installed().find((entry) => entry.definition.name === name)!;
    const ctx: ToolContext = {
      conversation: { id: conversationId },
      replyId: 'r1',
      triggers: [{ author: { id: 'u-alice', name: 'Alice' }, messageId: 'm1' }],
      abortSignal: new AbortController().signal,
      logger: silentLogger,
      env: tool.env,
    };
    return (await tool.definition.execute(tool.definition.input.parse(input), ctx)) as string;
  };
  return {
    service,
    server,
    model,
    control,
    layer,
    toolbox,
    events,
    path,
    patch,
    get,
    serviceRow,
    chat,
    logs,
    run,
    settings: parsed.settings,
  };
}

/** 连上 SSE，在后台一直读，收到的事件按顺序记下 */
async function panel(request: (path: string) => Response | Promise<Response>) {
  const response = await request('/api/events');
  const reader = response.body!.getReader();
  cleanups.push(() => reader.cancel().catch(() => {}));
  const decoder = new TextDecoder();
  const received: Array<{ event: string; data: unknown; raw: string }> = [];
  let buffer = '';
  void (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        for (let at = buffer.indexOf('\n\n'); at >= 0; at = buffer.indexOf('\n\n')) {
          const lines = buffer.slice(0, at).split('\n');
          buffer = buffer.slice(at + 2);
          const event = lines.find((line) => line.startsWith('event: '))?.slice(7);
          const data = lines
            .filter((line) => line.startsWith('data: '))
            .map((line) => line.slice(6))
            .join('\n');
          if (event) received.push({ event, data: JSON.parse(data), raw: data });
        }
      }
    } catch {
      // 测试结束时取消
    }
  })();
  await waitUntil(() => received.length > 0);
  const of = (event: string) => received.filter((item) => item.event === event);
  return { received, of };
}

const settingsFile = (path: string) => {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  } catch {
    return undefined;
  }
};

/** 写一个私钥文件，返回路径 */
function keyFile(content: string): string {
  const file = join(tempDir(), 'other.key');
  writeFileSync(file, content);
  return file;
}

// ─── 改设置的接口收插件的项 ─────────────────────────────────────────────

describe('改设置的接口收插件的项', () => {
  it('一个服务的凭据一起检查：不过就整个请求不存，400，原因的代号是 config，记在检查说得出的那一项上', async () => {
    const { patch, path, serviceRow, logs } = await setup({ env: { OTHER_ID: 'acct-1' } });

    const { status, body, text } = await patch({ OTHER_KEY: 'not-a-key-123456' });

    expect(status).toBe(400);
    expect(body.problems).toEqual([
      { name: 'OTHER_KEY', code: 'config', text: 'OTHER_KEY 不是有效的私钥' },
    ]);
    expect(text).not.toContain('not-a-key-123456');
    expect(settingsFile(path)).toBeUndefined();
    expect((await serviceRow('other')).installed).toBe(false);
    expect(logs('settings.changed')).toEqual([]);
  });

  it('由文件给出的凭据读不了、内容不合规时也是 config，记在那一项凭据上，说明里没有路径和内容', async () => {
    const missing = join(tempDir(), 'none.key');
    const unreadable = await setup({ env: { OTHER_KEY_FILE: missing } });
    const { body, text } = await unreadable.patch({ OTHER_ID: 'acct-1' });
    expect(body.problems).toEqual([
      {
        name: 'OTHER_KEY',
        code: 'config',
        text: '无法读取 OTHER_KEY_FILE 指向的文件（ENOENT）',
      },
    ]);
    expect(text).not.toContain(missing);

    const bad = await setup({ env: { OTHER_KEY_FILE: keyFile(`KEY-abc\u0007def`) } });
    expect((await bad.patch({ OTHER_ID: 'acct-1' })).body.problems).toEqual([
      {
        name: 'OTHER_KEY',
        code: 'config',
        text: 'OTHER_KEY_FILE 指向的文件的内容不可包含换行以外的控制字符',
      },
    ]);
  });

  it('响应、GET、事件、日志里都没有凭据的值', async () => {
    const { patch, get, events, service } = await setup({ env: { OTHER_ID: 'acct-1' } });

    const first = await patch({ DEMO_TOKEN: tokenOne, OTHER_KEY: keyOne });
    const second = await patch({ DEMO_TOKEN: tokenTwo });
    await waitUntil(() => events.of('settings').length === 2);

    const texts = [
      first.text,
      second.text,
      (await get()).text,
      ...events.received.map((item) => item.raw),
      JSON.stringify(service.entries),
    ].join('\n');
    for (const secret of [tokenOne, tokenTwo, keyOne]) expect(texts).not.toContain(secret);
  });
});

// ─── 运行中安装、卸下 ───────────────────────────────────────────────────

describe('运行中安装', () => {
  it('启动时缺凭据（未安装）→ 经接口填齐 → 下一次回复的工具清单里有服务的四个工具和任务工具里监听的部分，服务层调得通；不用重启', async () => {
    const { patch, chat, model, layer, server, logs, events, serviceRow, service } = await setup();
    expect(service.reports).toContain('服务 demo 未安装：缺少凭据 DEMO_TOKEN');

    const id = await chat('一');
    expect(namesOf(model, 0)).toEqual([
      ...taskToolNames,
      ...memoryToolNames,
      ...fileToolNames,
      ...imageToolNames,
    ]);
    expect(hasField(model, 0, 'create_task', 'monitor')).toBe(false);

    expect((await patch({ DEMO_TOKEN: tokenOne })).status).toBe(200);
    await chat('二', id);

    expect(namesOf(model, 1)).toEqual([
      ...serviceToolNames,
      ...taskToolNames,
      ...monitorToolNames,
      ...memoryToolNames,
      ...fileToolNames,
      ...imageToolNames,
    ]);
    expect(hasField(model, 1, 'create_task', 'monitor')).toBe(true);
    await layer.call('demo', 'search', { q: '天气' });
    expect(server.requests.at(-1)!.headers['x-token']).toBe(tokenOne);
    expect(logs('services.installed').at(-1)!.fields).toEqual({ services: ['demo'] });
    expect(logs('tools.installed').at(-1)!.fields).toEqual({
      tools: [...serviceToolNames, ...monitorToolNames],
    });
    expect(await serviceRow('demo')).toMatchObject({ enabled: true, installed: true });
    expect((await serviceRow('demo')).missing).toBeUndefined();

    // 事件另带工具、服务此刻的情况
    await waitUntil(() => events.of('settings').length === 1);
    const event = events.of('settings')[0]!.data as SettingsEvent;
    expect(event.services?.find((row) => row.name === 'demo')).toMatchObject({ installed: true });
    expect(event.tools?.map((row) => row.name)).toContain('call_service');
    // 今天的用量只在 GET 里有
    expect(event.tools?.some((row) => 'callsToday' in row || 'quota' in row)).toBe(false);
  });

  it('要凭据的插件工具：凭据齐了才在清单里，执行时拿到的是当前的值；只改原有的项时事件不带工具和服务', async () => {
    const { patch, run, toolbox, events, logs } = await setup();
    const names = () => toolbox.installed().map(({ definition }) => definition.name);
    expect(names()).not.toContain('search');
    expect(toolbox.skippedTools()).toEqual([{ name: 'search', missing: ['SEARCH_KEY'] }]);

    await patch({ SEARCH_KEY: 'search-key-one' });
    expect(names()[0]).toBe('search');
    expect(await run('search', {}, 'c1')).toBe('key=search-key-one');
    await patch({ SEARCH_KEY: 'search-key-two' });
    expect(await run('search', {}, 'c1')).toBe('key=search-key-two');
    expect(logs('tools.installed').map((entry) => entry.fields)).toContainEqual({
      tools: ['search'],
    });

    await patch({ LUOLI_MAX_STEPS: 90 });
    await waitUntil(() => events.of('settings').length === 3);
    const last = events.of('settings')[2]!.data as SettingsEvent;
    expect(last).not.toHaveProperty('tools');
    expect(last).not.toHaveProperty('services');
  });
});

describe('运行中卸下', () => {
  it('停用和启用：开关关着的效果同未安装，凭据还在；再打开恢复', async () => {
    const { patch, chat, model, logs, serviceRow, get, layer } = await setup({
      env: { DEMO_TOKEN: tokenOne },
    });

    expect((await patch({ DEMO_ENABLED: false })).status).toBe(200);
    expect(logs('services.uninstalled').map((entry) => entry.fields)).toEqual([
      { service: 'demo', reason: 'disabled' },
    ]);
    const row = await serviceRow('demo');
    expect(row).toMatchObject({ enabled: false, installed: false });
    expect(row.missing).toBeUndefined();
    expect((await get()).body.items.find((item) => item.name === 'DEMO_TOKEN')).toMatchObject({
      set: true,
    });
    await expect(layer.call('demo', 'search')).rejects.toThrow('服务不存在：demo');
    const id = await chat('一');
    expect(namesOf(model, 0)).toEqual([
      ...taskToolNames,
      ...memoryToolNames,
      ...fileToolNames,
      ...imageToolNames,
    ]);

    expect((await patch({ DEMO_ENABLED: null })).status).toBe(200);
    expect(await serviceRow('demo')).toMatchObject({ enabled: true, installed: true });
    await chat('二', id);
    expect(namesOf(model, 1)).toContain('call_service');
  });

  it('带 fileEnv 的凭据在设置文件里是 "" 时不读文件、服务未安装；恢复以后又认文件', async () => {
    const file = keyFile(keyOne);
    const { patch, serviceRow, layer } = await setup({
      env: { OTHER_ID: 'acct-1', OTHER_KEY_FILE: file },
    });
    expect((await serviceRow('other')).installed).toBe(true);

    expect((await patch({ OTHER_KEY: '' })).status).toBe(200);
    expect(await serviceRow('other')).toMatchObject({ installed: false, missing: ['OTHER_KEY'] });

    expect((await patch({ OTHER_KEY: null })).status).toBe(200);
    expect((await serviceRow('other')).installed).toBe(true);
    expect(layer.services.map((service) => service.name)).toEqual(['other']);
  });
});

describe('换凭据、护栏', () => {
  it('换凭据：认证用新的；旧值、新值都从服务层交出去的文字和日志里抹掉', async () => {
    const { patch, layer, server, service } = await setup({ env: { DEMO_TOKEN: tokenOne } });

    await layer.call('demo', 'search');
    expect(server.requests.at(-1)!.headers['x-token']).toBe(tokenOne);
    await patch({ DEMO_TOKEN: tokenTwo });
    const response = await layer.call('demo', 'search');

    expect(server.requests.at(-1)!.headers['x-token']).toBe(tokenTwo);
    expect(response.body).not.toContain(tokenOne);
    expect(response.body).not.toContain(tokenTwo);
    expect(response.body).toContain('***');
    expect(JSON.stringify(service.entries)).not.toContain(tokenOne);
    expect(JSON.stringify(service.entries)).not.toContain(tokenTwo);
  });

  it('换了凭据以后监听不用干等：一次成功的修改动了某个服务的凭据、改完它安装着时，交给任务服务马上再查它', async () => {
    const { patch, service, toolbox } = await setup({ env: { DEMO_TOKEN: tokenOne } });
    const rechecked: Array<readonly string[] | undefined> = [];
    const tasks = service.tasks!;
    const original = tasks.servicesChanged.bind(tasks);
    tasks.servicesChanged = (recheck) => {
      rechecked.push(recheck);
      return original(recheck);
    };

    await patch({ DEMO_TOKEN: tokenTwo });
    // 没动服务的凭据、动的服务没安装（other 缺 OTHER_ID）：不交
    await patch({ LUOLI_MAX_STEPS: 90, SEARCH_KEY: 'search-key-one' });
    await patch({ OTHER_KEY: keyOne });
    expect(rechecked).toEqual([['demo']]);

    expect(toolbox.refresh(['DEMO_TOKEN', 'OTHER_KEY'])).toEqual({
      installed: [],
      recheck: ['demo'],
    });
    expect(toolbox.refresh().recheck).toEqual([]);
  });

  it('每日上限改小到不高于今天已发的次数：下一次请求被拒；改大以后放行', async () => {
    const { patch, layer, server, serviceRow } = await setup({ env: { DEMO_TOKEN: tokenOne } });

    await layer.call('demo', 'search');
    await layer.call('demo', 'search');
    await patch({ DEMO_MAX_REQUESTS_PER_DAY: 2 });
    await expect(layer.call('demo', 'search')).rejects.toThrow(
      '今日额度已用完（服务 demo 每天最多 2 次请求），请明天再试',
    );
    expect(server.requests).toHaveLength(2);
    expect(await serviceRow('demo')).toMatchObject({ maxRequestsPerDay: 2, requestsToday: 2 });

    await patch({ DEMO_MAX_REQUESTS_PER_DAY: 5 });
    await layer.call('demo', 'search');
    expect(server.requests).toHaveLength(3);
  });
});

describe('进行中的回复、摘要', () => {
  it('进行中的回复用开始时的清单；期间卸下的服务被调用时这一次以错误结束（照「服务不存在」的说法），循环继续', async () => {
    const { patch, chat, model, control } = await setup({ env: { DEMO_TOKEN: tokenOne } });
    let open!: () => void;
    control.gate = new Promise<void>((resolve) => (open = resolve));

    const replying = chat('调用 call_service {"service":"demo","endpoint":"search"}');
    await waitUntil(() => model.doStreamCalls.length === 1);
    expect((await patch({ DEMO_TOKEN: '' })).status).toBe(200);
    open();
    await replying;

    // 第二步仍带着开始时的工具；工具结果是「服务不存在」
    expect(namesOf(model, 1)).toContain('call_service');
    const results = model.doStreamCalls[1]!.prompt.flatMap((message) =>
      message.role === 'tool'
        ? message.content.flatMap((part) => (part.type === 'tool-result' ? [part.output] : []))
        : [],
    );
    expect(JSON.stringify(results)).toContain('服务不存在：demo');
  });
});

// ─── 工具的开关 ─────────────────────────────────────────────────────────

/** 第 index 次请求里这几个工具的定义（照给的次序） */
const definitionsOf = (model: MockLanguageModelV4, index: number, names: readonly string[]) =>
  names.map((name) => (model.doStreamCalls[index]?.tools ?? []).find((tool) => tool.name === name));

/** 第 index 次请求里所有用户消息的文字（含请求末尾的记忆） */
const userTextOf = (model: MockLanguageModelV4, index: number) =>
  (model.doStreamCalls[index]?.prompt ?? [])
    .flatMap((message) =>
      message.role === 'user'
        ? message.content.map((part) => (part.type === 'text' ? part.text : ''))
        : [],
    )
    .join('\n');

describe('工具的开关', () => {
  it('关掉一个工具：下一次回复不带它，别的工具的定义逐字不变、次序不变；恢复以后回来。不重算安装情况，事件带工具此刻的情况', async () => {
    const { patch, chat, model, events, logs } = await setup({ env: { DEMO_TOKEN: tokenOne } });
    const id = await chat('一');
    const before = model.doStreamCalls[0]!.tools!;

    expect((await patch({ LUOLI_TOOL_LIST_TASKS: false })).status).toBe(200);
    await chat('二', id);
    expect(model.doStreamCalls[1]!.tools).toEqual(
      before.filter((tool) => tool.name !== 'list_tasks'),
    );

    expect((await patch({ LUOLI_TOOL_LIST_TASKS: null })).status).toBe(200);
    await chat('三', id);
    expect(model.doStreamCalls[2]!.tools).toEqual(before);

    expect(logs('settings.changed').map((entry) => entry.fields)).toEqual([
      { changed: ['LUOLI_TOOL_LIST_TASKS'], restored: [] },
      { changed: [], restored: ['LUOLI_TOOL_LIST_TASKS'] },
    ]);
    expect(logs('tools.uninstalled')).toEqual([]);
    expect(logs('services.uninstalled')).toEqual([]);
    await waitUntil(() => events.of('settings').length === 2);
    const first = events.of('settings')[0]!.data as SettingsEvent;
    expect(first.tools?.find((row) => row.name === 'list_tasks')).toMatchObject({
      enabled: false,
      installed: true,
    });
    expect(first).not.toHaveProperty('toolGroups');
  });

  it('记忆：各自的开关只管那个工具给不给，请求末尾照常带记忆；LUOLI_MEMORY 关着时三个都不带（不管各自的开关），末尾换成关闭的说明', async () => {
    const { patch, chat, model, service } = await setup();
    const id = await chat('一');
    expect(await service.memories.panel.add(id, '小明喜欢被叫作明哥')).toMatchObject({ ok: true });

    await patch({ LUOLI_TOOL_DELETE_MEMORY: false });
    await chat('二', id);
    expect(namesOf(model, 1)).toEqual([
      ...taskToolNames,
      'add_memory',
      'update_memory',
      ...fileToolNames,
      ...imageToolNames,
    ]);
    expect(userTextOf(model, 1)).toContain('小明喜欢被叫作明哥');

    await patch({ LUOLI_TOOL_ADD_MEMORY: false, LUOLI_TOOL_UPDATE_MEMORY: false });
    await chat('三', id);
    expect(namesOf(model, 2)).toEqual([...taskToolNames, ...fileToolNames, ...imageToolNames]);
    expect(userTextOf(model, 2)).toContain('小明喜欢被叫作明哥');

    await patch({
      LUOLI_MEMORY: false,
      LUOLI_TOOL_ADD_MEMORY: null,
      LUOLI_TOOL_UPDATE_MEMORY: null,
      LUOLI_TOOL_DELETE_MEMORY: null,
    });
    await chat('四', id);
    expect(namesOf(model, 3)).toEqual([...taskToolNames, ...fileToolNames, ...imageToolNames]);
    expect(userTextOf(model, 3)).not.toContain('小明喜欢被叫作明哥');
  });

  it('查看原图：在最后，有没有服务都有；图像描述生成关着时这一次回复不给（不管它自己的开关），拨开以后下一次回复有', async () => {
    const { patch, chat, model } = await setup();
    const id = await chat('一');
    expect(namesOf(model, 0).at(-1)).toBe('get_original_image');

    expect((await patch({ LUOLI_IMAGE_CAPTIONS: false })).status).toBe(200);
    await chat('二', id);
    expect(namesOf(model, 1)).toEqual([...taskToolNames, ...memoryToolNames, ...fileToolNames]);

    expect((await patch({ LUOLI_IMAGE_CAPTIONS: null })).status).toBe(200);
    await chat('三', id);
    expect(namesOf(model, 2).at(-1)).toBe('get_original_image');

    // 它自己的开关只管它给不给
    expect((await patch({ LUOLI_TOOL_GET_ORIGINAL_IMAGE: false })).status).toBe(200);
    await chat('四', id);
    expect(namesOf(model, 3)).toEqual([...taskToolNames, ...memoryToolNames, ...fileToolNames]);
  });

  it('检索、读取历史消息：在记忆的工具后面，各自的开关只管那个工具；search.db 打不开时这次运行都不给（不管开关），面板照常列出、这一组标上用不了', async () => {
    const { patch, chat, model, get } = await setup({ history: true });
    const id = await chat('一');
    expect(namesOf(model, 0)).toEqual([
      ...taskToolNames,
      ...memoryToolNames,
      ...historyToolNames,
      ...fileToolNames,
      ...imageToolNames,
    ]);

    await patch({ LUOLI_TOOL_SEARCH_HISTORY: false });
    await chat('二', id);
    expect(namesOf(model, 1)).toEqual([
      ...taskToolNames,
      ...memoryToolNames,
      'read_history',
      ...fileToolNames,
      ...imageToolNames,
    ]);

    await patch({ LUOLI_TOOL_SEARCH_HISTORY: null, LUOLI_TOOL_READ_HISTORY: false });
    await chat('三', id);
    expect(namesOf(model, 2)).toEqual([
      ...taskToolNames,
      ...memoryToolNames,
      'search_history',
      ...fileToolNames,
      ...imageToolNames,
    ]);

    const body = (await get()).body;
    expect(body.toolGroups.find((group) => group.id === 'history')).toEqual({
      id: 'history',
      title: '历史消息',
      desc: '检索、读取此会话中更早的消息。',
      tools: historyToolNames,
    });
    expect(
      body.tools
        .filter((row) => historyToolNames.includes(row.name))
        .map(({ name, title, enabled, installed }) => [name, title, enabled, installed]),
    ).toEqual([
      ['search_history', '检索历史消息', true, true],
      ['read_history', '读取历史消息', false, true],
    ]);

    // 没有索引（search.db 打不开）：开关开着也不给
    const unavailable = await setup();
    const other = await unavailable.chat('一');
    expect(namesOf(unavailable.model, 0)).toEqual([
      ...taskToolNames,
      ...memoryToolNames,
      ...fileToolNames,
      ...imageToolNames,
    ]);
    await unavailable.patch({ LUOLI_TOOL_SEARCH_HISTORY: true, LUOLI_TOOL_READ_HISTORY: true });
    await unavailable.chat('二', other);
    expect(namesOf(unavailable.model, 1)).not.toContain('search_history');
    expect(
      (await unavailable.get()).body.tools
        .filter((row) => historyToolNames.includes(row.name))
        .map(({ name, enabled, installed }) => [name, enabled, installed]),
    ).toEqual([
      ['search_history', true, true],
      ['read_history', true, true],
    ]);
    expect(
      (await unavailable.get()).body.toolGroups.find((group) => group.id === 'history'),
    ).toEqual({
      id: 'history',
      title: '历史消息',
      desc: '检索、读取此会话中更早的消息。',
      tools: historyToolNames,
      unavailable: true,
    });
  });

  it('检索历史消息的说明：没配语义检索时换一份，改设置后下一次回复就换；她、worker、面板看到的是同一份', async () => {
    const { patch, chat, model, get } = await setup({
      history: true,
      env: { LUOLI_WORKER: 'on' },
    });
    /** 派一个 worker：依次是她、worker、她的请求。返回三次请求、面板里共同的那一份说明 */
    const search = async (id?: string) => {
      const from = model.doStreamCalls.length;
      const conversation = await chat('调用 run_worker {"instructions":"查甲"}', id);
      const sent = [from, from + 1, from + 2].map(
        (index) => definitionsOf(model, index, ['search_history'])[0],
      );
      expect(model.doStreamCalls).toHaveLength(from + 3);
      expect(namesOf(model, from + 1)).not.toContain('run_worker');
      const { description, inputSchema } = sent[0] as {
        description: string;
        inputSchema: { properties: Record<string, { description: string }> };
      };
      expect(sent).toEqual([sent[0], sent[0], sent[0]]);
      const row = (await get()).body.tools.find(({ name }) => name === 'search_history')!;
      expect(row).toMatchObject({ description });
      expect(row).not.toHaveProperty('workerDescription');
      const [first, query, result, ...rest] = description.split('\n');
      return {
        conversation,
        changed: [
          query,
          result,
          inputSchema.properties.query!.description,
          inputSchema.properties.limit!.description,
        ],
        same: [first, ...rest, { ...inputSchema.properties, query: undefined, limit: undefined }],
      };
    };

    const literal = await search();
    expect(literal.changed).toEqual([
      '- query 填写几个关键的词，以空格分开；不要填写整句话。',
      '- 结果为原文中出现这些词的消息。每处附前后的消息，行首方括号内是消息的序号。',
      '检索内容，如「爬山 香山」',
      '结果的数量，1 到 10，默认为 10',
    ]);

    await patch({
      LUOLI_EMBEDDING_BASE_URL: 'https://embedding.example.com/v1',
      LUOLI_EMBEDDING_MODEL: 'some-embedding',
    });
    const semantic = await search(literal.conversation);
    expect(semantic.changed).toEqual([
      '- query 填写几个关键的词，以空格分开；也可填写一句话，描述要找的内容。',
      '- 结果分为两类：「字面」是原文中出现这些词的消息，「语义」是意思相近的片段。每处附前后的消息，行首方括号内是消息的序号。',
      '检索内容，如「爬山 香山」「谁推荐过吃辣的餐馆」',
      '每类结果的数量，1 到 10，默认为 10',
    ]);
    expect(semantic.same).toEqual(literal.same);

    // 地址、模型缺一项就是没配
    await patch({ LUOLI_EMBEDDING_MODEL: null });
    expect(await search(literal.conversation)).toEqual(literal);
  });

  it('没有配语义检索时换过的清单：安装情况没变时每次回复给的是同一个数组', async () => {
    const { toolbox, patch } = await setup({ history: true });
    const literal = toolbox.forReply().tools;
    expect(literal).not.toBe(toolbox.installed());
    expect(toolbox.forReply({ platform: 'web' }).tools).toBe(literal);

    await patch({
      LUOLI_EMBEDDING_BASE_URL: 'https://embedding.example.com/v1',
      LUOLI_EMBEDDING_MODEL: 'some-embedding',
    });
    const semantic = toolbox.forReply().tools;
    expect(semantic).not.toBe(literal);
    expect(toolbox.forReply().tools).toBe(semantic);
  });

  it('「之前的对话」的附注：两个工具这一次都给时带上；关掉任一个、search.db 打不开时不带；拨回来以后下一次回复又有', async () => {
    const summaryNote = '假的摘要说明，需要时用 search_history、read_history 检索。';
    const plainSummary = '假的摘要说明。';
    /** 发一个指令（压缩、清空；只有 CLI 的会话能用），返回事件流的原文 */
    const command = async (kit: Awaited<ReturnType<typeof setup>>, id: string, name: string) => {
      const response = await kit.service.request(`/api/conversations/${id}/${name}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ author: 'Bob' }),
      });
      return response.text();
    };
    /** 最后一次请求的 system */
    const lastSystem = (kit: Awaited<ReturnType<typeof setup>>) => {
      const first = kit.model.doStreamCalls.at(-1)!.prompt[0];
      return first?.role === 'system' ? first.content : '';
    };

    const kit = await setup({ history: true, notePrompts: true });
    const id = await kit.chat('一', undefined, 'Bob');
    expect(await command(kit, id, 'compact')).toContain('compacted');
    await kit.chat('二', id, 'Bob');
    expect(lastSystem(kit)).toContain(summaryNote);

    await kit.patch({ LUOLI_TOOL_READ_HISTORY: false });
    await kit.chat('三', id, 'Bob');
    expect(lastSystem(kit)).toContain(plainSummary);
    expect(lastSystem(kit)).not.toContain('search_history');

    await kit.patch({ LUOLI_TOOL_READ_HISTORY: null, LUOLI_TOOL_SEARCH_HISTORY: false });
    await kit.chat('四', id, 'Bob');
    expect(lastSystem(kit)).toContain(plainSummary);

    await kit.patch({ LUOLI_TOOL_SEARCH_HISTORY: null });
    await kit.chat('五', id, 'Bob');
    expect(lastSystem(kit)).toContain(summaryNote);

    expect(await command(kit, id, 'clear')).toContain('cleared');
    await kit.chat('六', id, 'Bob');
    expect(lastSystem(kit)).toMatch(
      /\n\n假的清空于 [^\n]+，原文仍可用 search_history、read_history 检索。$/,
    );

    // 没有索引（search.db 打不开）：两个开关都开着也不带
    const unavailable = await setup({ notePrompts: true });
    const other = await unavailable.chat('一', undefined, 'Bob');
    expect(await command(unavailable, other, 'compact')).toContain('compacted');
    await unavailable.chat('二', other, 'Bob');
    expect(lastSystem(unavailable)).toContain(plainSummary);
    expect(await command(unavailable, other, 'clear')).toContain('cleared');
    await unavailable.chat('三', other, 'Bob');
    expect(lastSystem(unavailable)).toMatch(/\n\n假的清空于 [^\n，]+。$/);
  });

  it('关掉「测试监听」：创建任务、修改任务的定义和一个服务都没安装时逐字相同，没有测试监听，查看动态还在；打开以后恢复', async () => {
    // 一个服务都没安装时的两个定义
    const none = await setup();
    await none.chat('一');
    const plain = definitionsOf(none.model, 0, ['create_task', 'update_task']);
    expect(plain.every(Boolean)).toBe(true);

    const { patch, chat, model } = await setup({ env: { DEMO_TOKEN: tokenOne } });
    const id = await chat('一');
    const full = model.doStreamCalls[0]!.tools;
    expect(definitionsOf(model, 0, ['create_task', 'update_task'])).not.toEqual(plain);

    await patch({ LUOLI_TOOL_TRY_MONITOR: false });
    await chat('二', id);
    expect(namesOf(model, 1)).toEqual([
      ...serviceToolNames,
      ...taskToolNames,
      'read_feed',
      ...memoryToolNames,
      ...fileToolNames,
      ...imageToolNames,
    ]);
    expect(definitionsOf(model, 1, ['create_task', 'update_task'])).toEqual(plain);

    await patch({ LUOLI_TOOL_TRY_MONITOR: true });
    await chat('三', id);
    expect(model.doStreamCalls[2]!.tools).toEqual(full);
  });

  it('只在某几种 Telegram 会话里给的工具照此刻的 owner 给；这一次给了要用编号的工具，消息才带编号', async () => {
    const tool = (name: string) =>
      defineTool({ name, description: name, input: z.object({}), execute: () => '好' });
    const { toolbox, settings, patch } = await setup({
      more: [
        declarePlugin({
          name: 'ops',
          tools: [tool('in_groups'), tool('in_owner')],
          telegramOnly: [
            { tool: 'in_groups', scope: 'groups' },
            { tool: 'in_owner', scope: 'groups-and-owner' },
          ],
          messageIds: ['in_owner'],
        }),
      ],
      env: { LUOLI_TELEGRAM_OWNER: '11' },
    });
    const source = conversationSource(
      settings,
      createSourceLists({ settings, modelOf: () => ({}) as ConversationSettings['model'] }),
      toolbox.forReply,
    );
    const given = (platformConversationId?: string, platform = 'telegram') => {
      const place = platformConversationId ? { platform, platformConversationId } : { platform };
      const { tools, disabledTools, messageIds } = source(place);
      return [
        ...tools!
          .map(({ definition: { name } }) => name)
          .filter((name) => name.startsWith('in_') && !disabledTools.includes(name)),
        ...(messageIds ? ['编号'] : []),
      ];
    };
    expect(given('-1001234567890')).toEqual(['in_groups', 'in_owner', '编号']);
    expect(given('11')).toEqual(['in_owner', '编号']);
    expect(given('22')).toEqual([]);
    expect(given(undefined, 'web')).toEqual([]);
    expect(source().messageIds).toBeUndefined();

    await patch({ LUOLI_TELEGRAM_OWNER: '22' });
    expect(given('11')).toEqual([]);
    expect(given('22')).toEqual(['in_owner', '编号']);
    await patch({ LUOLI_TOOL_IN_OWNER: false });
    expect(given('-1001234567890')).toEqual(['in_groups']);
  });

  it('整理记忆允许的工具（curateTools，ADR-0026）：两个开关都开着时是三个记忆工具里没关的；关掉任一个开关、三个都关时是空的', async () => {
    const { toolbox, settings, patch } = await setup({ env: { DEMO_TOKEN: tokenOne } });
    const source = conversationSource(
      settings,
      createSourceLists({ settings, modelOf: () => ({}) as ConversationSettings['model'] }),
      toolbox.forReply,
    );

    expect(source().curateTools).toEqual([...memoryToolNames]);
    await patch({ LUOLI_TOOL_DELETE_MEMORY: false });
    expect(source().curateTools).toEqual(['add_memory', 'update_memory']);
    await patch({ LUOLI_TOOL_ADD_MEMORY: false, LUOLI_TOOL_UPDATE_MEMORY: false });
    expect(source().curateTools).toEqual([]);
    await patch({
      LUOLI_TOOL_ADD_MEMORY: true,
      LUOLI_TOOL_UPDATE_MEMORY: true,
      LUOLI_TOOL_DELETE_MEMORY: true,
      LUOLI_MEMORY_CURATE: false,
    });
    expect(source().curateTools).toEqual([]);
    await patch({ LUOLI_MEMORY_CURATE: true, LUOLI_MEMORY: false });
    expect(source().curateTools).toEqual([]);
    await patch({ LUOLI_MEMORY: true });
    expect(source().curateTools).toEqual([...memoryToolNames]);
  });
});

describe('组件的工具', () => {
  const plain = (name: string) =>
    defineTool({ name, description: name, input: z.object({}), execute: () => '好' });
  /** 这一次给的（没有关掉的）工具，照次序 */
  const offered = ({ tools, disabled }: ReturnType<ToolBox['forReply']>) =>
    tools.map(({ definition }) => definition.name).filter((name) => !disabled.includes(name));

  it('没启动的：它造的工具留在清单和开关里，她和 worker 都没有，它声明的组标上用不了；worker 没启动时算不能分派；启动了的照常', () => {
    const given = new Map<string, unknown>([['memories', {}]]);
    const { toolbox, catalog, names, settings } = assembleTools(
      [
        declarePlugin({
          name: 'demo',
          credentials: [{ name: 'DEMO_TOKEN', title: '口令', secret: true }],
          tools: [plain('own')],
          services: [fakeService()],
        }),
      ],
      { DEMO_TOKEN: tokenOne },
      { given: (component) => given.get(component) },
    );
    const always = ['own', 'read_docs', 'call_service', ...memoryToolNames];
    for (const place of [{ platform: 'web' }, undefined]) {
      expect(offered(toolbox!.forReply(place))).toEqual(always);
    }
    expect(names).toEqual(expect.arrayContaining([...taskToolNames, ...historyToolNames]));
    expect(catalog!.switches.map(({ name }) => name)).toEqual(names);
    expect(
      catalog!.groupsNow().flatMap(({ id, unavailable }) => (unavailable ? [] : [id])),
    ).toEqual(['demo', 'services', 'memory']);

    const dispatching = canDispatch(settings!, () => given.has('workers'));
    expect(dispatching()).toBe(false);
    given.set('workers', {});
    expect(dispatching()).toBe(true);
    given.delete('workers');

    // 启动得晚的：启动好以后的下一次回复就有，次序照清单
    given.set('tasks', {});
    expect(offered(toolbox!.forReply())).toEqual([
      ...always.slice(0, 3),
      ...taskToolNames,
      ...monitorToolNames,
      ...memoryToolNames,
    ]);
  });

  it('次序照组件的清单、组、组里名字的先后，不看 define 给出的先后；列在别的组件的组里的，两个组件都启动了才给', () => {
    const given = new Map<string, unknown>([['first', {}]]);
    const built = createToolCatalog({
      plugins: [],
      layer: () => {
        throw new Error('测试里不请求服务');
      },
      components: [
        {
          name: 'first',
          tools: {
            groups: [{ id: 'tasks', title: '甲', tools: ['a1', 'a2'] }],
            define: () => [plain('b2'), plain('a2'), plain('a1')],
          },
        },
        {
          name: 'second',
          tools: {
            groups: [{ id: 'location', title: '乙', tools: ['b1', 'b2'], worker: false }],
            define: () => [plain('b1')],
          },
        },
      ],
      given: (component) => given.get(component),
    });
    if (!built.ok) throw new Error(built.error);
    const { entries, groups, withheld, workerHas } = built.catalog;
    expect(entries.map(({ name }) => name)).toEqual(['a1', 'a2', 'b1', 'b2']);
    expect(groups.map(({ id, tools }) => [id, tools])).toEqual([
      ['tasks', ['a1', 'a2']],
      ['location', ['b1', 'b2']],
    ]);
    expect(['a1', 'a2', 'b1', 'b2'].filter(workerHas)).toEqual(['a1', 'a2']);

    const values = {} as SettingValues;
    expect(new Set(withheld(values))).toEqual(new Set(['b1', 'b2']));
    given.set('second', {});
    expect(withheld(values)).toEqual([]);
    given.delete('first');
    expect(new Set(withheld(values))).toEqual(new Set(['a1', 'a2', 'b2']));
  });

  it.each([
    ['一直有的', false],
    ['有服务时才有的', true],
  ])('没有列进任何一组的工具：算定义有误，写明是哪个。%s', (_, needsService) => {
    const built = createToolCatalog({
      plugins: [],
      layer: () => {
        throw new Error('测试里不请求服务');
      },
      components: [
        {
          name: 'first',
          tools: {
            groups: [{ id: 'tasks', title: '甲', tools: ['a1'] }],
            define: (_take, { serving }) => [
              plain('a1'),
              ...(serving || !needsService ? [plain('loose')] : []),
            ],
          },
        },
      ],
      given: () => ({}),
    });
    expect(built).toEqual({ ok: false, error: '工具定义有误：loose（未列入任何工具组）' });
  });

  it('没有每天的次数时：服务一个都不装，有上限的插件工具不给，插件的别的工具照常；漏网的计数照用了 0 次、一律不放行', () => {
    const held: { counts?: RequestCounts } = {};
    const { toolbox, layer, services, lines } = assembleTools(
      [
        declarePlugin({
          name: 'demo',
          credentials: [{ name: 'DEMO_TOKEN', title: '口令', secret: true }],
          settings: [
            { name: 'DEMO_MAX', title: '每天的上限', kind: 'int', default: 5, min: 0, max: 9 },
          ],
          tools: [plain('counted'), plain('free')],
          quotas: [{ tool: 'counted', setting: 'DEMO_MAX', title: '次数' }],
          services: [fakeService()],
        }),
      ],
      { DEMO_TOKEN: tokenOne },
      { counts: () => held.counts, given: (component) => (component === 'tasks' ? {} : undefined) },
    );
    expect(services).toEqual([]);
    expect(layer).toBeUndefined();
    expect(lines).toEqual([]);
    expect(offered(toolbox!.forReply())).toEqual(['free', ...taskToolNames]);
    const fallback = countsFrom(() => held.counts);
    expect(fallback.requestsOn('demo', '2026-12-31')).toBe(0);
    expect(fallback.reserveRequest('demo', '2026-12-31', 5)).toBeUndefined();

    // 有了以后重新算一次就装上
    held.counts = { requestsOn: () => 0, reserveRequest: () => 1 };
    expect(toolbox!.refresh()).toEqual({ installed: ['demo'], recheck: [] });
    expect(offered(toolbox!.forReply())).toEqual([
      'counted',
      'free',
      'read_docs',
      'call_service',
      ...taskToolNames,
      ...monitorToolNames,
    ]);
  });
});
