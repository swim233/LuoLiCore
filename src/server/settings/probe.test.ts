import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineTool, ToolError, type ToolQuota, type ToolSettingValue } from '../../core/index.js';
import { createRequester } from '../../net/index.js';
import { closeAll, onClose, onlyLoopback, serve } from '../../net/test-server.js';
import { ServiceConfigError } from '../../plugin-api.js';
import { declarePlugin } from '../plugin-host/declaration.js';
import type { Env } from '../../shared/config.js';
import { parseServerConfig } from '../config.js';
import { openFeedsDb } from '../feeds-db.js';
import { fakeService, tempDir } from '../services/test-services.js';
import { testPlugins, testService } from '../test-kit.js';
import type { SettingsPatchError, SettingsProbeResponse, SettingsResponse } from '../types.js';
import { readSettingsFile } from './file.js';

// 测试凭据 POST /api/settings/probe（ADR-0023）：用当前填的值真的请求一次，不保存、不改安装情况。
// 外部服务是本地 HTTP 服务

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
const keyTwo = 'KEY-second-fedcba654321';
const searchKey = 'search-key-0123456789';

/**
 * 假的外部服务怎么回：状态码（302 时带 Location）、断开连接、一直不回；check 给了时收到请求先调它（看收到的请求头）
 */
type Reply = {
  status?: number;
  drop?: boolean;
  hang?: boolean;
  check?: (headers: Record<string, unknown>) => void;
};

/** 工具的测试怎么做：成功、抛 ToolError（带说明）、抛别的错、一直不结束（直到被中止） */
type ToolBehavior =
  { kind: 'ok' } | { kind: 'tool-error'; message: string } | { kind: 'error' } | { kind: 'hang' };

/**
 * 三个插件。alpha：服务 demo（凭据 DEMO_TOKEN 放进请求头 X-Token，测试时请求 search?q=ping）、工具 search
 * （凭据 SEARCH_KEY，声明了测试）。beta：服务 other（OTHER_KEY 能由文件 OTHER_KEY_FILE 给出、多行；OTHER_ID），
 * 自己写认证（私钥不以 KEY- 开头时报 OTHER_KEY 有误，账号是 bad 时报一句说不出是哪个变量的），测试时请求
 * item/1。gamma：服务 silent，没有声明测试。delta：服务 hosted，地址由凭据 HOSTED_HOST（不是密钥）算出，
 * HOSTED_KEY（密钥）放进请求头 X-Key，测试时请求 search?q=ping。alpha 另有设置项 SEARCH_LIMIT（search 每天的
 * 上限，默认 2）
 */
function pluginsFor(
  origin: string,
  tool: { behavior: ToolBehavior; calls: ToolCall[]; takes?: boolean },
) {
  return [
    declarePlugin({
      name: 'alpha',
      credentials: [
        { name: 'DEMO_TOKEN', title: '口令', secret: true },
        { name: 'SEARCH_KEY', title: '搜索 key', secret: true },
      ],
      settings: [
        { name: 'SEARCH_LIMIT', title: '每日上限', kind: 'int', default: 2, min: 1, max: 10 },
      ],
      quotas: [{ tool: 'search', setting: 'SEARCH_LIMIT', title: '今日搜索' }],
      tools: [
        defineTool({
          name: 'search',
          description: 'search',
          input: z.object({}),
          env: ['SEARCH_KEY'],
          execute: () => 'ok',
        }),
      ],
      services: [
        fakeService({
          baseUrl: origin,
          env: ['DEMO_TOKEN'],
          auth: { type: 'header', header: 'X-Token', env: 'DEMO_TOKEN' },
          probe: { endpoint: 'search', params: { q: 'ping' } },
        }),
      ],
      probes: [
        {
          tool: 'search',
          run: async ({ env, signal, settings, quota }) => {
            const call: ToolCall = { env, signal, settings, quota };
            if (tool.takes) quota?.take();
            tool.calls.push(call);
            const { behavior } = tool;
            if (behavior.kind === 'tool-error') throw new ToolError(behavior.message);
            if (behavior.kind === 'error') throw new Error(`内部错误 ${env.SEARCH_KEY}`);
            if (behavior.kind === 'hang') {
              await new Promise<void>((resolve) =>
                signal.addEventListener('abort', () => resolve()),
              );
              throw new Error('中止了');
            }
          },
        },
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
              if (values.OTHER_ID === 'bad') throw new ServiceConfigError('账号与私钥不匹配');
              return () => ({ 'X-Key': values.OTHER_KEY!, 'X-Id': values.OTHER_ID! });
            },
          },
          probe: { endpoint: 'item', params: { id: '1' } },
        }),
      ],
    }),
    declarePlugin({ name: 'gamma', services: [fakeService({ name: 'silent', baseUrl: origin })] }),
    declarePlugin({
      name: 'delta',
      credentials: [
        { name: 'HOSTED_HOST', title: '主机名' },
        { name: 'HOSTED_KEY', title: '密钥', secret: true },
      ],
      services: [
        fakeService({
          name: 'hosted',
          baseUrl: (values) => `http://${values.HOSTED_HOST!}`,
          env: ['HOSTED_HOST', 'HOSTED_KEY'],
          auth: { type: 'header', header: 'X-Key', env: 'HOSTED_KEY' },
          probe: { endpoint: 'search', params: { q: 'ping' } },
        }),
      ],
    }),
  ];
}

type ToolCall = {
  env: Readonly<Record<string, string>>;
  signal: AbortSignal;
  settings: Readonly<Record<string, ToolSettingValue>>;
  quota?: ToolQuota;
};

/**
 * 照 main.ts 装一套：设置文件在临时目录里（file 给了时先写进去），环境变量是 env；外部服务照 reply 回（默认
 * 200 和一段 JSON，正文里有两把口令，看抹没抹）；连着一个 SSE 的面板
 */
async function setup({ env = {}, file }: { env?: Env; file?: Record<string, string> } = {}) {
  const reply: Reply = {};
  const server = await serve((request, response) => {
    reply.check?.(request.headers);
    if (reply.hang) return;
    if (reply.drop) {
      request.socket.destroy();
      return;
    }
    const status = reply.status ?? 200;
    response.writeHead(status, {
      'content-type': 'application/json',
      ...(status >= 300 && status < 400 ? { location: '/elsewhere' } : {}),
    });
    response.end(
      JSON.stringify({
        echo: `${String(request.headers['x-token'])} ${tokenOne} ${tokenTwo} ${keyOne}`,
      }),
    );
  });
  const tool: { behavior: ToolBehavior; calls: ToolCall[]; takes?: boolean } = {
    behavior: { kind: 'ok' },
    calls: [],
  };
  const dir = tempDir();
  const path = join(dir, 'settings.json');
  if (file) writeFileSync(path, JSON.stringify(file));
  const fullEnv: Env = {
    LUOLI_BASE_URL: 'https://api.example.com/v1',
    LUOLI_MODEL: 'some-model',
    LUOLI_SETTINGS_FILE: path,
    ...env,
  };
  const plugins = pluginsFor(server.origin, tool);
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
  const service = await testService({
    settings: { current: parsed.settings, startup: parsed.startup, probeTimeoutMs: 300 },
    plugins: { prepared, env: fullEnv, feeds, requester },
  });
  const events = await panel(service.request);

  const probe = async (body: unknown, init: RequestInit = {}) => {
    const response = await service.request('/api/settings/probe', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      ...init,
    });
    const text = await response.text();
    return {
      status: response.status,
      text,
      body: JSON.parse(text) as SettingsProbeResponse & SettingsPatchError,
    };
  };
  const get = async () => {
    const response = await service.request('/api/settings');
    const text = await response.text();
    return { text, body: JSON.parse(text) as SettingsResponse };
  };
  const logs = (msg: string) => service.entries.filter((entry) => entry.msg === msg);
  const settingsFile = () => {
    try {
      return readFileSync(path, 'utf8');
    } catch {
      return undefined;
    }
  };
  return {
    service,
    server,
    reply,
    tool,
    events,
    probe,
    get,
    logs,
    settingsFile,
    layer: service.layer!,
    feeds,
  };
}

/** 连上 SSE，在后台一直读，收到的事件按顺序记下 */
async function panel(request: (path: string) => Response | Promise<Response>) {
  const response = await request('/api/events');
  const reader = response.body!.getReader();
  cleanups.push(() => reader.cancel().catch(() => {}));
  const decoder = new TextDecoder();
  const received: Array<{ event: string; raw: string }> = [];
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
          const raw = lines
            .filter((line) => line.startsWith('data: '))
            .map((line) => line.slice(6))
            .join('\n');
          if (event) received.push({ event, raw });
        }
      }
    } catch {
      // 测试结束时取消
    }
  })();
  await waitUntil(() => received.length > 0);
  return { received, of: (event: string) => received.filter((item) => item.event === event) };
}

/** 写一个私钥文件，返回路径 */
function keyFile(content: string): string {
  const file = join(tempDir(), 'other.key');
  writeFileSync(file, content);
  return file;
}

describe('测试服务的凭据', () => {
  it('通：200，带用时；请求头是送来的凭据算的，不是安装着的那一份；计入当天的请求数；什么都不保存、不推事件；日志不记值', async () => {
    const { probe, server, layer, get, settingsFile, events, logs } = await setup({
      env: { DEMO_TOKEN: tokenOne },
    });
    const before = (await get()).text;

    const { status, body } = await probe({ service: 'demo', values: { DEMO_TOKEN: tokenTwo } });

    expect(status).toBe(200);
    expect(body).toEqual({ ok: true, durationMs: expect.any(Number) });
    expect(server.requests).toHaveLength(1);
    expect(server.requests[0]!.path).toBe('/search?q=ping');
    expect(server.requests[0]!.headers['x-token']).toBe(tokenTwo);
    expect(layer.requestsToday('demo')).toBe(1);

    // 安装着的那一份不变
    await layer.call('demo', 'search');
    expect(server.requests[1]!.headers['x-token']).toBe(tokenOne);
    expect(settingsFile()).toBeUndefined();
    const after = JSON.parse((await get()).text) as SettingsResponse;
    const beforeBody = JSON.parse(before) as SettingsResponse;
    expect(after.items).toEqual(beforeBody.items);
    expect(after.tools).toEqual(beforeBody.tools);
    expect(after.services.map(({ installed }) => installed)).toEqual(
      beforeBody.services.map(({ installed }) => installed),
    );
    expect(events.of('settings')).toEqual([]);
    expect(logs('settings.probe').map((entry) => entry.fields)).toEqual([
      { target: 'service', name: 'demo', ok: true, durationMs: expect.any(Number) },
    ]);
    expect(JSON.stringify(logs('settings.probe'))).not.toContain(tokenTwo);
  });

  it('不通：2xx 以外的状态（含跳转，不跟随）写「请求失败（状态码）」；断开写「网络错误」；不回写「请求超时」', async () => {
    const { probe, reply, logs } = await setup({ env: { DEMO_TOKEN: tokenOne } });
    const errorOf = async () => (await probe({ service: 'demo' })).body;

    reply.status = 401;
    expect(await errorOf()).toEqual({
      ok: false,
      durationMs: expect.any(Number),
      error: '请求失败（401）',
    });
    reply.status = 500;
    expect((await errorOf()).error).toBe('请求失败（500）');
    reply.status = 302;
    expect((await errorOf()).error).toBe('请求失败（302）');
    reply.status = undefined;
    reply.drop = true;
    expect((await errorOf()).error).toBe('网络错误');
    reply.drop = false;
    reply.hang = true;
    expect((await errorOf()).error).toBe('请求超时');

    expect(
      logs('settings.probe').map(({ fields: { ok, statusCode, errorType } }) => [
        ok,
        statusCode,
        errorType,
      ]),
    ).toEqual([
      [false, 401, 'status'],
      [false, 500, 'status'],
      [false, 302, 'status'],
      [false, undefined, 'network'],
      [false, undefined, 'timeout'],
    ]);
  });

  it('外部服务把凭据原样回显在错误里：响应、日志里都没有它', async () => {
    const { probe, reply, service } = await setup();
    reply.status = 401;

    const { text } = await probe({ service: 'demo', values: { DEMO_TOKEN: tokenTwo } });

    expect(text).not.toContain(tokenTwo);
    expect(JSON.stringify(service.entries)).not.toContain(tokenTwo);
  });

  it('只送一部分凭据时别的用当前的；null 是恢复以后的值，空字符串是清空', async () => {
    const { probe, server } = await setup({
      env: { OTHER_KEY: keyOne, OTHER_ID: 'acct-env' },
      file: { OTHER_ID: 'acct-file' },
    });

    expect((await probe({ service: 'other', values: { OTHER_KEY: keyTwo } })).body.ok).toBe(true);
    expect(server.requests.at(-1)!.headers).toMatchObject({ 'x-key': keyTwo, 'x-id': 'acct-file' });

    expect((await probe({ service: 'other', values: { OTHER_ID: null } })).body.ok).toBe(true);
    expect(server.requests.at(-1)!.headers).toMatchObject({ 'x-key': keyOne, 'x-id': 'acct-env' });

    const cleared = await probe({ service: 'other', values: { OTHER_ID: '' } });
    expect(cleared.status).toBe(400);
    expect(cleared.body.problems).toEqual([{ name: 'OTHER_ID', code: 'required', text: '须填写' }]);
  });

  it('凭据不齐：缺的每一项各一个 required，不发请求', async () => {
    const { probe, server } = await setup();

    const { status, body } = await probe({ service: 'other', values: { OTHER_ID: 'acct-1' } });

    expect(status).toBe(400);
    expect(body).toEqual({
      error: '未进行测试：1 项有误',
      problems: [{ name: 'OTHER_KEY', code: 'required', text: '须填写' }],
    });
    expect((await probe({ service: 'other' })).body.problems?.map(({ name }) => name)).toEqual([
      'OTHER_KEY',
      'OTHER_ID',
    ]);
    expect(server.requests).toHaveLength(0);
  });

  it('只收这个服务的凭据：别的项、原有的项是 not-testable；值不合规照改设置的规矩', async () => {
    const { probe } = await setup({ env: { DEMO_TOKEN: tokenOne } });

    const { status, body } = await probe({
      service: 'demo',
      values: { OTHER_ID: 'x', LUOLI_MAX_STEPS: 90, DEMO_TOKEN: 'a\u0007b' },
    });

    expect(status).toBe(400);
    expect(body.problems).toEqual([
      { name: 'OTHER_ID', code: 'not-testable', text: '不是此服务的凭据' },
      { name: 'LUOLI_MAX_STEPS', code: 'not-testable', text: '不是此服务的凭据' },
      { name: 'DEMO_TOKEN', code: 'control', text: '不可包含换行等控制字符' },
    ]);
  });

  it('检查不过：config，记在检查说得出的那一项上；说不出时记在送来的第一项上，都没送时记在服务上', async () => {
    const { probe } = await setup({
      env: { OTHER_ENABLED: 'off', OTHER_KEY: 'bad-key-abcdef', OTHER_ID: 'acct-1' },
    });

    expect((await probe({ service: 'other' })).body.problems).toEqual([
      { name: 'OTHER_KEY', code: 'config', text: 'OTHER_KEY 不是有效的私钥' },
    ]);
    expect(
      (await probe({ service: 'other', values: { OTHER_KEY: keyOne, OTHER_ID: 'bad' } })).body
        .problems,
    ).toEqual([{ name: 'OTHER_KEY', code: 'config', text: '账号与私钥不匹配' }]);

    const unnamed = await setup({
      env: { OTHER_ENABLED: 'off', OTHER_KEY: keyOne, OTHER_ID: 'bad' },
    });
    expect((await unnamed.probe({ service: 'other' })).body.problems).toEqual([
      { name: 'other', code: 'config', text: '账号与私钥不匹配' },
    ]);
  });

  it('由文件给出的凭据：读文件测；送空字符串时不读文件，算缺', async () => {
    const { probe, server } = await setup({
      env: { OTHER_ID: 'acct-1', OTHER_KEY_FILE: keyFile(keyOne) },
    });

    expect((await probe({ service: 'other' })).body.ok).toBe(true);
    expect(server.requests.at(-1)!.headers['x-key']).toBe(keyOne);
    expect((await probe({ service: 'other', values: { OTHER_KEY: '' } })).body.problems).toEqual([
      { name: 'OTHER_KEY', code: 'required', text: '须填写' },
    ]);

    // 文件在那之后读不了了：config，记在那一项凭据上，响应和日志里没有路径
    const file = keyFile(keyOne);
    const unreadable = await setup({ env: { OTHER_ID: 'acct-1', OTHER_KEY_FILE: file } });
    rmSync(file);
    const { status, text } = await unreadable.probe({ service: 'other' });
    expect(status).toBe(400);
    expect(JSON.parse(text)).toEqual({
      error: '未进行测试：1 项有误',
      problems: [{ name: 'OTHER_KEY', code: 'config', text: expect.any(String) }],
    });
    expect(text).not.toContain(file);
    expect(text).not.toContain('other.key');
    expect(JSON.stringify(unreadable.service.entries)).not.toContain('other.key');
  });

  it('停用着、没安装的服务照样能测，测完安装情况不变', async () => {
    const off = await setup({ env: { OTHER_ENABLED: 'off', OTHER_KEY: keyOne, OTHER_ID: 'a1' } });
    expect((await off.probe({ service: 'other' })).body.ok).toBe(true);
    expect(off.layer.services.map(({ name }) => name)).not.toContain('other');

    const missing = await setup();
    expect(
      (await missing.probe({ service: 'other', values: { OTHER_KEY: keyOne, OTHER_ID: 'a1' } }))
        .body.ok,
    ).toBe(true);
    expect(missing.layer.services.map(({ name }) => name)).not.toContain('other');
  });

  it('到了每日上限：不发请求，结果是「今日额度已用完」', async () => {
    const { probe, server, layer } = await setup({
      env: { DEMO_TOKEN: tokenOne, DEMO_MAX_REQUESTS_PER_DAY: '1' },
    });
    await layer.call('demo', 'search');

    const { body } = await probe({ service: 'demo' });

    expect(body).toEqual({ ok: false, durationMs: expect.any(Number), error: '今日额度已用完' });
    expect(server.requests).toHaveLength(1);
  });

  it('没有这个服务、工具，没有声明测试方法：400，记在请求的目标上；请求体不对：400', async () => {
    const { probe } = await setup();
    const problemsOf = async (body: unknown) => (await probe(body)).body.problems;

    expect(await problemsOf({ service: 'nothing' })).toEqual([
      { name: 'nothing', code: 'unknown', text: '没有此服务' },
    ]);
    expect(await problemsOf({ service: 'silent' })).toEqual([
      { name: 'silent', code: 'not-testable', text: '此服务未声明测试方法' },
    ]);
    expect(await problemsOf({ tool: 'nothing' })).toEqual([
      { name: 'nothing', code: 'unknown', text: '没有此工具' },
    ]);
    expect(await problemsOf({ tool: 'create_task' })).toEqual([
      { name: 'create_task', code: 'not-testable', text: '此工具未声明测试方法' },
    ]);
    for (const body of [
      {},
      { service: 'demo', tool: 'search' },
      { service: 3 },
      { service: 'demo', values: [] },
    ]) {
      const { status, body: error } = await probe(body);
      expect(status).toBe(400);
      expect(error).toEqual({
        error: '请求体有误，应为 { "service" 或 "tool": 名称, "values": { 名称: 值 } }',
      });
    }
  });

  it('正在退出：503', async () => {
    const { probe, service } = await setup({ env: { DEMO_TOKEN: tokenOne } });
    service.closing();
    expect((await probe({ service: 'demo' })).status).toBe(503);
  });
});

describe('测试工具的凭据', () => {
  it('run 拿到的是合起来的凭据值；通时 200', async () => {
    const { probe, tool, logs } = await setup({ env: { SEARCH_KEY: searchKey } });

    expect((await probe({ tool: 'search' })).body).toEqual({
      ok: true,
      durationMs: expect.any(Number),
    });
    expect((await probe({ tool: 'search', values: { SEARCH_KEY: 'other-key-01' } })).body.ok).toBe(
      true,
    );
    expect(tool.calls.map(({ env }) => env)).toEqual([
      { SEARCH_KEY: searchKey },
      { SEARCH_KEY: 'other-key-01' },
    ]);
    expect(logs('settings.probe').at(-1)!.fields).toMatchObject({ target: 'tool', name: 'search' });
  });

  it('不通：ToolError 的说明（压成一行、抹掉凭据），别的错写「测试失败」', async () => {
    const { probe, tool, service } = await setup();
    const sent = { tool: 'search', values: { SEARCH_KEY: searchKey } };

    tool.behavior = { kind: 'tool-error', message: `key 无效\n请检查 ${searchKey}` };
    expect((await probe(sent)).body).toEqual({
      ok: false,
      durationMs: expect.any(Number),
      error: 'key 无效 请检查 ***',
    });
    tool.behavior = { kind: 'error' };
    const failed = await probe(sent);
    expect(failed.body.error).toBe('测试失败');
    expect(failed.text).not.toContain(searchKey);
    expect(JSON.stringify(service.entries)).not.toContain(searchKey);
  });

  it('不结束：到时限是「请求超时」，信号中止', async () => {
    const { probe, tool } = await setup({ env: { SEARCH_KEY: searchKey } });
    tool.behavior = { kind: 'hang' };

    expect((await probe({ tool: 'search' })).body.error).toBe('请求超时');
    expect(tool.calls[0]!.signal.aborted).toBe(true);
  });

  it('客户端断开：信号中止', async () => {
    const { probe, tool } = await setup({ env: { SEARCH_KEY: searchKey } });
    tool.behavior = { kind: 'hang' };
    const controller = new AbortController();

    const pending = probe({ tool: 'search' }, { signal: controller.signal }).catch(() => undefined);
    await waitUntil(() => tool.calls.length === 1);
    controller.abort();
    await pending;

    await waitUntil(() => tool.calls[0]!.signal.aborted);
  });

  it('只收这个工具的凭据；凭据不齐时 required', async () => {
    const { probe } = await setup();

    expect((await probe({ tool: 'search', values: { DEMO_TOKEN: 'x' } })).body.problems).toEqual([
      { name: 'DEMO_TOKEN', code: 'not-testable', text: '不是此工具的凭据' },
    ]);
    expect((await probe({ tool: 'search' })).body.problems).toEqual([
      { name: 'SEARCH_KEY', code: 'required', text: '须填写' },
    ]);
  });
});

describe('GET /api/settings 的 testable', () => {
  it('声明了测试的服务、工具是 true，别的是 false', async () => {
    const { get } = await setup();
    const { body } = await get();

    expect(body.services.map(({ name, testable }) => [name, testable])).toEqual([
      ['demo', true],
      ['other', true],
      ['silent', false],
      ['hosted', true],
    ]);
    expect(body.tools.find((row) => row.name === 'search')!.testable).toBe(true);
    expect(body.tools.find((row) => row.name === 'create_task')!.testable).toBe(false);
  });
});

describe('工具的测试用上设置项和计数（ADR-0023）', () => {
  it('run 拿到插件的设置项此刻的值和每天的计数口子；占了的计数照样记（GET 里今天的数）', async () => {
    const { probe, tool, get } = await setup({ env: { SEARCH_KEY: searchKey, SEARCH_LIMIT: '3' } });
    tool.takes = true;

    expect((await probe({ tool: 'search' })).body.ok).toBe(true);
    expect(tool.calls[0]!.settings).toEqual({ SEARCH_LIMIT: 3 });
    expect(tool.calls[0]!.quota!.limit()).toBe(3);
    expect(tool.calls[0]!.quota!.used()).toBe(1);
    expect((await get()).body.tools.find((row) => row.name === 'search')!.quota).toEqual({
      title: '今日搜索',
      today: 1,
      max: 3,
    });
  });
});

describe('测试凭据时抹哪些值（ADR-0023）', () => {
  it('送来的密钥先记进要抹的清单，再用：请求发到外部服务时它已经在清单里', async () => {
    const { probe, reply, service } = await setup({ env: { DEMO_TOKEN: tokenOne } });
    const seen: string[] = [];
    reply.check = (headers) => {
      const token = String(headers['x-token']);
      seen.push(service.secrets.redact(token));
    };

    expect((await probe({ service: 'demo', values: { DEMO_TOKEN: tokenTwo } })).body.ok).toBe(true);
    expect(seen).toEqual(['***']);
  });

  it('不是密钥的凭据（主机名、账号 ID）和由它们算出的主机名只在这一次测试里抹，不永久记着；密钥照旧记着', async () => {
    const { probe, server, service } = await setup();
    const host = new URL(server.origin).host;

    const hosted = await probe({
      service: 'hosted',
      values: { HOSTED_HOST: host, HOSTED_KEY: keyTwo },
    });
    expect(hosted.body.ok).toBe(true);
    expect(server.requests.at(-1)!.headers['x-key']).toBe(keyTwo);
    const other = await probe({
      service: 'other',
      values: { OTHER_ID: 'acct-probe-0001', OTHER_KEY: keyOne },
    });
    expect(other.body.ok).toBe(true);

    for (const plain of [host, '127.0.0.1', 'acct-probe-0001']) {
      expect(service.secrets.redact(`前 ${plain} 后`)).toBe(`前 ${plain} 后`);
    }
    for (const secret of [keyTwo, keyOne]) {
      expect(service.secrets.redact(`前 ${secret} 后`)).toBe('前 *** 后');
    }
  });
});
