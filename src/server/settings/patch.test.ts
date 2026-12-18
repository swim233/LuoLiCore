import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineTool, installTools, type ToolDefinition } from '../../core/index.js';
import type { Env } from '../../shared/config.js';
import { parseServerConfig } from '../config.js';
import { testService } from '../test-kit.js';
import type {
  ServiceStatus,
  SettingItem,
  SettingsEvent,
  SettingsPatchError,
  SettingsPatchResponse,
  SettingsResponse,
} from '../types.js';
import { readSettingsFile } from './file.js';

// PATCH /api/settings（ADR-0016）：经洛璃服务的接口改设置，settings 事件，名称变了推 status，
// 回复类的设置下一次回复就生效

type StreamResult = Awaited<ReturnType<MockLanguageModelV4['doStream']>>;
type StreamPart = StreamResult['stream'] extends ReadableStream<infer P> ? P : never;

const apiKey = 'sk-live-key-0123456789abcdef';

const dirs: string[] = [];
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const dir of dirs.splice(0)) {
    chmodSync(dir, 0o700);
    rmSync(dir, { recursive: true, force: true });
  }
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitUntil(check: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('等待超时');
    await sleep(5);
  }
}

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};

/** 一直调工具的模型：收尾步（toolChoice 为 none）时回答「收尾」，否则调 toolName */
function toolLover(toolName: string): MockLanguageModelV4 {
  let calls = 0;
  return new MockLanguageModelV4({
    doStream: async ({ toolChoice }) => {
      const id = `call-${++calls}`;
      const chunks: StreamPart[] =
        toolChoice?.type === 'none'
          ? [
              { type: 'text-start', id: 't' },
              { type: 'text-delta', id: 't', delta: '收尾' },
              { type: 'text-end', id: 't' },
              { type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage },
            ]
          : [
              { type: 'tool-call', toolCallId: id, toolName, input: '{}' },
              { type: 'finish', finishReason: { unified: 'tool-calls', raw: undefined }, usage },
            ];
      return { stream: simulateReadableStream({ chunks }) };
    },
  });
}

/**
 * 装一套：设置文件在临时目录里（file 给了时先写进去），环境变量里有一把 API key；model 给了时有会话管理
 * 和对话接口，回复类的设置经设置来源从当前的设置取。连着一个 SSE 的面板，收到的事件记下来
 */
async function setup({
  env = {},
  file,
  model,
  tools = [],
}: {
  env?: Env;
  file?: Record<string, string>;
  model?: MockLanguageModelV4;
  tools?: ToolDefinition[];
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'luoli-settings-patch-'));
  dirs.push(dir);
  const path = join(dir, 'settings.json');
  if (file) writeFileSync(path, JSON.stringify(file));
  const parsed = parseServerConfig(
    {
      LUOLI_BASE_URL: 'https://api.example.com/v1',
      LUOLI_MODEL: 'some-model',
      LUOLI_API_KEY: apiKey,
      LUOLI_SETTINGS_FILE: path,
      ...env,
    },
    {
      systemUser: () => 'alice',
      file: readSettingsFile(path),
      startupNames: ['QWEATHER_KEY_ID'],
    },
  );
  if (!parsed.ok) throw new Error(parsed.error);
  const service = await testService({
    model,
    tools: installTools(tools, {}).tools,
    settings: { current: parsed.settings },
  });
  const events = await panel(service.request);

  const patch = async (values: unknown, init: RequestInit = {}) => {
    const response = await service.request('/api/settings', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ values }),
      ...init,
    });
    const text = await response.text();
    return { status: response.status, text, body: JSON.parse(text) as unknown };
  };
  const get = async () =>
    (await (await service.request('/api/settings')).json()) as SettingsResponse;
  const itemOf = async (name: string) => (await get()).items.find((item) => item.name === name)!;
  const fileContent = () => readSettingsFile(path);
  const logs = (msg: string) => service.entries.filter((entry) => entry.msg === msg);
  return { service, parsed, path, dir, events, patch, get, itemOf, fileContent, logs };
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

/** 发一条网页消息，把回复读完；返回会话 id */
async function send(
  request: (path: string, init?: RequestInit) => Response | Promise<Response>,
  text: string,
  conversationId?: string,
): Promise<string> {
  const response = await request('/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text, ...(conversationId ? { conversationId } : {}) }),
  });
  expect(response.status).toBe(200);
  await response.text();
  return response.headers.get('x-conversation-id')!;
}

const valueOf = (item: SettingItem) => ('value' in item ? item.value : undefined);

describe('PATCH /api/settings：改一项、几项', () => {
  it('改一项：写进设置文件（0600），GET 看到新值和来历，推一次 settings 事件，日志只记名字', async () => {
    const { patch, itemOf, fileContent, path, events, logs } = await setup();

    const { status, body } = await patch({ LUOLI_MAX_STEPS: 80 });

    expect(status).toBe(200);
    const items = (body as SettingsPatchResponse).items;
    expect(items).toHaveLength(42);
    expect(items.find((item) => item.name === 'LUOLI_MAX_STEPS')).toMatchObject({
      source: 'file',
      value: 80,
      fallback: { source: 'default', value: 50 },
    });
    expect(fileContent()).toEqual({ ok: true, content: { LUOLI_MAX_STEPS: '80' } });
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(await itemOf('LUOLI_MAX_STEPS')).toMatchObject({ source: 'file', value: 80 });

    await waitUntil(() => events.of('settings').length === 1);
    const event = events.of('settings')[0]!.data as SettingsEvent;
    expect(event.items).toEqual(items);
    expect(logs('settings.changed').map((entry) => entry.fields)).toEqual([
      { changed: ['LUOLI_MAX_STEPS'], restored: [] },
    ]);
  });

  it('改几项：一起生效，设置文件的键照表里的次序', async () => {
    const { patch, get, path } = await setup();

    const { status } = await patch({
      LUOLI_SUMMARY_MAX_CHARS: 800,
      LUOLI_NAME: '小璃',
      LUOLI_IDLE_MINUTES: 30,
    });

    expect(status).toBe(200);
    expect(readFileSync(path, 'utf8')).toBe(
      [
        '{',
        '  "LUOLI_NAME": "小璃",',
        '  "LUOLI_IDLE_MINUTES": "30",',
        '  "LUOLI_SUMMARY_MAX_CHARS": "800"',
        '}',
        '',
      ].join('\n'),
    );
    const items = (await get()).items;
    const values = Object.fromEntries(items.map((item) => [item.name, valueOf(item)]));
    expect([values.LUOLI_NAME, values.LUOLI_IDLE_MINUTES, values.LUOLI_SUMMARY_MAX_CHARS]).toEqual([
      '小璃',
      30,
      800,
    ]);
  });
});

describe('PATCH /api/settings：校验', () => {
  it('一项不过就都不存：400，问题一次列全，每项带代号、说法和代号带的数', async () => {
    const { patch, fileContent, itemOf, events, logs } = await setup();

    const { status, body } = await patch({
      LUOLI_MAX_STEPS: 80,
      LUOLI_FOO: 1,
      LUOLI_WEB_PORT: 8080,
      QWEATHER_KEY_ID: 'x',
      LUOLI_TELEGRAM_RICH: 'off',
      LUOLI_KEEP_MESSAGES: '5',
      LUOLI_FIRST_CHUNK_TIMEOUT: 0,
      LUOLI_COMPRESS_TOKENS: 0,
      LUOLI_NAME: '名'.repeat(101),
      LUOLI_WEB_NAME: '小\n明',
    });

    expect(status).toBe(400);
    expect(body).toEqual({
      error: '设置未保存：9 项有误',
      problems: [
        { name: 'LUOLI_FOO', code: 'unknown', text: '不认识的项' },
        { name: 'LUOLI_WEB_PORT', code: 'startup', text: '是启动项，不可在运行中修改' },
        { name: 'QWEATHER_KEY_ID', code: 'startup', text: '是启动项，不可在运行中修改' },
        { name: 'LUOLI_TELEGRAM_RICH', code: 'type', text: '值的类型有误' },
        { name: 'LUOLI_KEEP_MESSAGES', code: 'type', text: '值的类型有误' },
        {
          name: 'LUOLI_FIRST_CHUNK_TIMEOUT',
          code: 'int-range',
          text: '须为 1 至 2147483 之间的整数',
          min: 1,
          max: 2147483,
        },
        { name: 'LUOLI_COMPRESS_TOKENS', code: 'int-min', text: '须为不小于 1 的整数', min: 1 },
        { name: 'LUOLI_NAME', code: 'too-long', text: '不可超过 100 个字符', max: 100 },
        { name: 'LUOLI_WEB_NAME', code: 'control', text: '不可包含换行等控制字符' },
      ],
    } satisfies SettingsPatchError);
    expect(fileContent()).toEqual({ ok: true });
    expect(await itemOf('LUOLI_MAX_STEPS')).toMatchObject({ source: 'default', value: 50 });
    await sleep(20);
    expect(events.of('settings')).toEqual([]);
    expect(logs('settings.changed')).toEqual([]);
  });

  it('启动项、不认识的名字都被拒绝，设置文件不变', async () => {
    const { patch, path } = await setup({ file: { LUOLI_NAME: '原来的' } });
    const before = readFileSync(path, 'utf8');

    for (const name of ['LUOLI_WEB', 'LUOLI_DB', 'LUOLI_TELEGRAM_TOKEN', 'LUOLI_SETTINGS_FILE']) {
      expect((await patch({ [name]: 'x' })).body).toMatchObject({
        problems: [{ name, code: 'startup' }],
      });
    }
    expect((await patch({ luoli_name: 'x' })).body).toMatchObject({
      problems: [{ name: 'luoli_name', code: 'unknown' }],
    });
    expect(readFileSync(path, 'utf8')).toBe(before);
  });

  it('请求体不是 { values: { … } }、values 是空的：400，只有 error', async () => {
    const { service, patch } = await setup();
    const shape = '请求体有误，应为 { "values": { 名称: 值 } }';
    const raw = async (body: string) => {
      const response = await service.request('/api/settings', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body,
      });
      return { status: response.status, body: await response.json() };
    };

    for (const body of ['[]', '"x"', 'null', '{}', '{"values": [1]}', '{"values": "x"}', '{x']) {
      expect(await raw(body)).toEqual({ status: 400, body: { error: shape } });
    }
    expect(await patch({})).toMatchObject({ status: 400, body: { error: '未指定要修改的项' } });
  });
});

describe('PATCH /api/settings：登录通知（ADR-0034）', () => {
  it('须在私聊白名单里；两项一起改时按改完的值查；以后从白名单里删掉不拦', async () => {
    const { patch, itemOf, fileContent } = await setup({ env: { LUOLI_TELEGRAM_USERS: '11,22' } });
    const notAllowed = {
      name: 'LUOLI_LOGIN_NOTIFY',
      code: 'not-private-user',
      text: '须为允许私聊的用户',
    };

    expect(await patch({ LUOLI_LOGIN_NOTIFY: '33' })).toEqual({
      status: 400,
      text: expect.any(String),
      body: { error: '设置未保存：1 项有误', problems: [notAllowed] },
    });
    // 同一次修改里加进白名单：照改完的查
    expect((await patch({ LUOLI_LOGIN_NOTIFY: '33', LUOLI_TELEGRAM_USERS: ['33'] })).status).toBe(
      200,
    );
    expect(await itemOf('LUOLI_LOGIN_NOTIFY')).toMatchObject({
      group: 'account',
      kind: 'text',
      source: 'file',
      value: '33',
    });
    // 同一次修改里从白名单里拿掉：不收
    expect(
      (await patch({ LUOLI_LOGIN_NOTIFY: '11', LUOLI_TELEGRAM_USERS: ['33'] })).body,
    ).toMatchObject({ problems: [notAllowed] });
    // 以后单独从白名单里删掉：不拦
    expect((await patch({ LUOLI_TELEGRAM_USERS: ['22'] })).status).toBe(200);
    expect(fileContent()).toMatchObject({
      ok: true,
      content: { LUOLI_LOGIN_NOTIFY: '33', LUOLI_TELEGRAM_USERS: '22' },
    });
    // 清空：不发，也不查
    expect((await patch({ LUOLI_LOGIN_NOTIFY: '' })).status).toBe(200);
  });

  it('格式：不是数字照 id 的报法；群、频道的 id（负数）、0 不是能私聊的用户；前导零去掉', async () => {
    const { patch, itemOf } = await setup({ env: { LUOLI_TELEGRAM_USERS: '11' } });

    expect((await patch({ LUOLI_LOGIN_NOTIFY: 'abc' })).body).toMatchObject({
      problems: [{ name: 'LUOLI_LOGIN_NOTIFY', code: 'ids', text: '不是数字 id' }],
    });
    expect((await patch({ LUOLI_LOGIN_NOTIFY: '11,22' })).body).toMatchObject({
      problems: [{ name: 'LUOLI_LOGIN_NOTIFY', code: 'ids', text: '不是数字 id' }],
    });
    for (const value of ['-1001', '0']) {
      expect((await patch({ LUOLI_LOGIN_NOTIFY: value })).body).toMatchObject({
        problems: [{ name: 'LUOLI_LOGIN_NOTIFY', code: 'not-private-user' }],
      });
    }
    expect((await patch({ LUOLI_LOGIN_NOTIFY: ' 011 ' })).status).toBe(200);
    expect(await itemOf('LUOLI_LOGIN_NOTIFY')).toMatchObject({ value: '11' });
  });

  it('启动时：不在白名单里不拦（发不出只记日志）；不是数字、不是正数报错', () => {
    const base = { LUOLI_BASE_URL: 'https://api.example.com/v1', LUOLI_MODEL: 'm' };
    const parse = (env: Env) =>
      parseServerConfig({ ...base, ...env }, { systemUser: () => 'alice' });

    expect(parse({ LUOLI_LOGIN_NOTIFY: '700000002' }).ok).toBe(true);
    const bad = parse({ LUOLI_LOGIN_NOTIFY: 'x', LUOLI_TELEGRAM_USERS: '1' });
    expect(bad.ok ? '' : bad.error).toContain('LUOLI_LOGIN_NOTIFY 不是数字 id');
    const group = parse({ LUOLI_LOGIN_NOTIFY: '-1001' });
    expect(group.ok ? '' : group.error).toContain('LUOLI_LOGIN_NOTIFY 须为允许私聊的用户');
  });
});

describe('地址里的凭据（ADR-0034）', () => {
  const secretUrl = 'https://urlowner:hunter2@api.example.com/v1?api-key=sk-in-query&region=us';
  const shownUrl = 'https://***:***@api.example.com/v1?api-key=***&region=***';
  const otherUrl = 'https://spareuser:swordfish@backup.example.com/v1?token=t0k';
  const maskedOther = 'https://***:***@backup.example.com/v1?token=***';

  it('GET、PATCH 的返回、settings 事件里只有抹过的样子：值、退回的值都是；启动项里的 Bot API 地址也是', async () => {
    const { get, patch, events, parsed } = await setup({
      env: {
        LUOLI_BASE_URL: secretUrl,
        LUOLI_TELEGRAM_API_URL: 'https://u:p@tg.example.com/bot?key=k3y',
      },
      file: { LUOLI_BASE_URL: otherUrl },
    });

    const response = await get();
    expect(response.items.find((item) => item.name === 'LUOLI_BASE_URL')).toMatchObject({
      source: 'file',
      value: maskedOther,
      fallback: { source: 'env', value: shownUrl },
    });
    // 启动项照原样交给 GET（测试的服务不带启动项，直接看解析出来的）
    expect(parsed.startup.find((item) => item.name === 'LUOLI_TELEGRAM_API_URL')).toEqual({
      name: 'LUOLI_TELEGRAM_API_URL',
      value: 'https://***:***@tg.example.com/bot?key=***',
    });

    const patched = await patch({ LUOLI_MAX_STEPS: 80 });
    await waitUntil(() => events.of('settings').length > 0);
    for (const text of [JSON.stringify(response), patched.text, events.of('settings')[0]!.raw]) {
      for (const secret of [
        'urlowner',
        'hunter2',
        'sk-in-query',
        'spareuser',
        'swordfish',
        't0k',
        'k3y',
      ]) {
        expect(text).not.toContain(secret);
      }
    }
  });

  it('没有凭据的地址照原样（写法不变）', async () => {
    const { itemOf } = await setup({ env: { LUOLI_BASE_URL: 'https://API.example.com' } });

    expect(await itemOf('LUOLI_BASE_URL')).toMatchObject({ value: 'https://API.example.com' });
  });

  it('原样送回抹过的样子（接口三项一起送）：地址算没改，原值留着，别的照改', async () => {
    const { patch, fileContent, parsed, itemOf } = await setup({
      env: { LUOLI_BASE_URL: secretUrl },
    });

    const { status } = await patch({ LUOLI_BASE_URL: shownUrl, LUOLI_MODEL: 'another-model' });

    expect(status).toBe(200);
    // 环境变量里的照旧是环境变量里的，不写进设置文件
    expect(fileContent()).toEqual({ ok: true, content: { LUOLI_MODEL: 'another-model' } });
    expect(parsed.settings.values().LUOLI_BASE_URL).toBe(secretUrl);
    expect(await itemOf('LUOLI_BASE_URL')).toMatchObject({ source: 'env', value: shownUrl });

    // 在设置文件里的也一样：原值留着
    expect((await patch({ LUOLI_BASE_URL: otherUrl })).status).toBe(200);
    expect(
      (await patch({ LUOLI_BASE_URL: ` ${maskedOther} `, LUOLI_MODEL: 'third-model' })).status,
    ).toBe(200);
    expect(parsed.settings.values().LUOLI_BASE_URL).toBe(otherUrl);
    expect(fileContent()).toMatchObject({ content: { LUOLI_BASE_URL: otherUrl } });
  });

  it('照着抹过的样子改了别处、留着 ***：拒收，什么都不存；填了完整的地址照常', async () => {
    const { patch, parsed, fileContent } = await setup({ env: { LUOLI_BASE_URL: secretUrl } });
    const problem = {
      name: 'LUOLI_BASE_URL',
      code: 'masked-url',
      text: '地址中的 *** 是隐藏的原值，请填写完整的地址',
    };

    for (const value of [
      'https://***:***@other.example.com/v1?api-key=***&region=***',
      'https://***:***@api.example.com/v2?api-key=***&region=***',
      'https://api.example.com/v1?api-key=***',
    ]) {
      expect(await patch({ LUOLI_BASE_URL: value, LUOLI_MODEL: 'another-model' })).toEqual({
        status: 400,
        text: expect.any(String),
        body: { error: '设置未保存：1 项有误', problems: [problem] },
      });
    }
    expect(parsed.settings.values().LUOLI_BASE_URL).toBe(secretUrl);
    expect(fileContent()).toEqual({ ok: true });

    expect((await patch({ LUOLI_BASE_URL: otherUrl })).status).toBe(200);
    expect(parsed.settings.values().LUOLI_BASE_URL).toBe(otherUrl);
  });

  it('值本来就写着 *** 的：原样送回照常（和以前一样写进设置文件）', async () => {
    const literal = 'https://api.example.com/v1?mode=***';
    const { patch, parsed } = await setup({ env: { LUOLI_BASE_URL: literal } });

    expect((await patch({ LUOLI_BASE_URL: literal })).status).toBe(200);
    expect(parsed.settings.values().LUOLI_BASE_URL).toBe(literal);
  });
});

describe('PATCH /api/settings：恢复、空值、没有变化', () => {
  it('恢复：从文件里拿掉，退回环境变量或默认值；恢复一个本来不在文件里的项什么都不做', async () => {
    const { patch, itemOf, fileContent, events, logs } = await setup({
      env: { LUOLI_NAME: '环境里的' },
      file: { LUOLI_NAME: '文件里的', LUOLI_MAX_STEPS: '80' },
    });

    expect((await patch({ LUOLI_NAME: null, LUOLI_MAX_STEPS: null })).status).toBe(200);
    expect(fileContent()).toEqual({ ok: true, content: {} });
    expect(await itemOf('LUOLI_NAME')).toMatchObject({ source: 'env', value: '环境里的' });
    expect(await itemOf('LUOLI_MAX_STEPS')).toMatchObject({ source: 'default', value: 50 });
    expect(logs('settings.changed').map((entry) => entry.fields)).toEqual([
      { changed: [], restored: ['LUOLI_NAME', 'LUOLI_MAX_STEPS'] },
    ]);
    await waitUntil(() => events.of('settings').length === 1);

    const again = await patch({ LUOLI_KEEP_MESSAGES: null });
    expect(again.status).toBe(200);
    expect((again.body as SettingsPatchResponse).items).toHaveLength(42);
    await sleep(20);
    expect(events.of('settings')).toHaveLength(1);
    expect(logs('settings.changed')).toHaveLength(1);
  });

  it('空字符串盖过环境变量：设置文件里写成 ""，用默认值，不退回环境变量', async () => {
    const { patch, itemOf, fileContent } = await setup({ env: { LUOLI_NAME: '环境里的' } });

    expect((await patch({ LUOLI_NAME: '' })).status).toBe(200);

    expect(fileContent()).toEqual({ ok: true, content: { LUOLI_NAME: '' } });
    expect(await itemOf('LUOLI_NAME')).toEqual({
      name: 'LUOLI_NAME',
      group: 'general',
      kind: 'text',
      source: 'file',
      required: false,
      value: '洛璃',
      default: '洛璃',
      fallback: { source: 'env', value: '环境里的' },
    });
  });

  it('值和原来存的一样：200 和各项，不写文件、不推事件、不记日志', async () => {
    const { patch, path, events, logs } = await setup({ file: { LUOLI_MAX_STEPS: '80' } });
    const before = statSync(path);

    const { status, body } = await patch({ LUOLI_MAX_STEPS: 80 });

    expect(status).toBe(200);
    expect((body as SettingsPatchResponse).items).toHaveLength(42);
    const after = statSync(path);
    expect([after.ino, after.mtimeMs]).toEqual([before.ino, before.mtimeMs]);
    await sleep(20);
    expect(events.of('settings')).toEqual([]);
    expect(logs('settings.changed')).toEqual([]);
  });
});

describe('PATCH /api/settings：写失败、并发、退出', () => {
  it.skipIf(process.getuid?.() === 0)(
    '写设置文件失败：500，内存里的不变，不推事件；日志记一行 settings.write_failed',
    async () => {
      const { patch, itemOf, dir, events, logs } = await setup();
      chmodSync(dir, 0o500);

      const { status, body } = await patch({ LUOLI_MAX_STEPS: 80 });

      expect(status).toBe(500);
      expect(body).toEqual({ error: '设置未保存：设置文件写入失败' });
      chmodSync(dir, 0o700);
      expect(await itemOf('LUOLI_MAX_STEPS')).toMatchObject({ source: 'default', value: 50 });
      await sleep(20);
      expect(events.of('settings')).toEqual([]);
      expect(logs('settings.write_failed')).toHaveLength(1);
      expect(logs('settings.write_failed')[0]!.fields.error).toMatch(/EACCES/);
      expect(logs('settings.changed')).toEqual([]);
    },
  );

  it('同时来的两次修改都落下', async () => {
    const { patch, fileContent, get } = await setup();

    const results = await Promise.all([
      patch({ LUOLI_MAX_STEPS: 80 }),
      patch({ LUOLI_KEEP_MESSAGES: 5 }),
    ]);

    expect(results.map((result) => result.status)).toEqual([200, 200]);
    expect(fileContent()).toEqual({
      ok: true,
      content: { LUOLI_MAX_STEPS: '80', LUOLI_KEEP_MESSAGES: '5' },
    });
    const values = Object.fromEntries(
      (await get()).items.map((item) => [item.name, valueOf(item)]),
    );
    expect([values.LUOLI_MAX_STEPS, values.LUOLI_KEEP_MESSAGES]).toEqual([80, 5]);
  });

  it('核心服务正在退出：503', async () => {
    const { service, patch, fileContent } = await setup();
    service.closing();

    expect(await patch({ LUOLI_MAX_STEPS: 80 })).toMatchObject({
      status: 503,
      body: { error: '核心服务正在退出' },
    });
    expect(fileContent()).toEqual({ ok: true });
  });
});

describe('名称运行中生效', () => {
  it('改 LUOLI_NAME：推 status，/api/health 是新名字', async () => {
    const { service, patch, events } = await setup();

    await patch({ LUOLI_NAME: '小璃' });

    await waitUntil(() => events.of('status').length === 1);
    expect((events.of('status')[0]!.data as ServiceStatus).assistant.name).toBe('小璃');
    const health = (await (await service.request('/api/health')).json()) as ServiceStatus;
    expect(health.assistant.name).toBe('小璃');

    // 名称没变（只改了别的项）时不推 status
    await patch({ LUOLI_MAX_STEPS: 80 });
    await waitUntil(() => events.of('settings').length === 2);
    expect(events.of('status')).toHaveLength(1);
  });

  it('改 LUOLI_WEB_NAME：推 status；之后发的网页消息存的是新名字，以前的不变', async () => {
    const model = new MockLanguageModelV4({
      doStream: async () => ({
        stream: simulateReadableStream({
          chunks: [
            { type: 'text-start', id: 't' },
            { type: 'text-delta', id: 't', delta: '好' },
            { type: 'text-end', id: 't' },
            { type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage },
          ] satisfies StreamPart[],
        }),
      }),
    });
    const { service, patch, events } = await setup({ model });

    const id = await send(service.request, '第一句');
    await patch({ LUOLI_WEB_NAME: '小明' });
    await send(service.request, '第二句', id);

    await waitUntil(() => events.of('status').length === 1);
    expect((events.of('status')[0]!.data as ServiceStatus).web.author).toBe('小明');
    const messages = await (await service.storage.openConversation(id)).list();
    expect(
      messages.flatMap((message) =>
        message.role === 'user' ? [message.metadata?.author?.name] : [],
      ),
    ).toEqual(['alice', '小明']);
  });
});

describe('回复类的设置下一次回复就生效', () => {
  it('经对话接口：改的时候正在进行的回复不变，下一次回复按新的最多步数', async () => {
    const model = toolLover('shrink');
    let shrink: () => Promise<unknown> = async () => {};
    const { service, patch } = await setup({
      model,
      env: { LUOLI_MAX_STEPS: '4' },
      tools: [
        defineTool({
          name: 'shrink',
          description: '把最多步数改成 2',
          input: z.object({}),
          execute: async () => {
            await shrink();
            return 'ok';
          },
        }),
      ],
    });
    let shrunk = 0;
    shrink = async () => {
      if (shrunk++ > 0) return;
      expect((await patch({ LUOLI_MAX_STEPS: 2 })).status).toBe(200);
    };

    const id = await send(service.request, '一');
    expect(model.doStreamCalls.map((call) => call.toolChoice?.type)).toEqual([
      'auto',
      'auto',
      'auto',
      'none',
    ]);

    await send(service.request, '二', id);
    expect(model.doStreamCalls.slice(4).map((call) => call.toolChoice?.type)).toEqual([
      'auto',
      'none',
    ]);
  });
});

describe('访问控制与密钥', () => {
  it('不是 JSON 的 415，Host 不对 403，请求体超过 64 KB 被拒', async () => {
    const { service, patch, fileContent } = await setup();

    const text = await service.request('/api/settings', {
      method: 'PATCH',
      headers: { 'content-type': 'text/plain' },
      body: JSON.stringify({ values: { LUOLI_MAX_STEPS: 80 } }),
    });
    expect(text.status).toBe(415);
    const host = await service.app.request('/api/settings', {
      method: 'PATCH',
      headers: { host: 'evil.example:7310', 'content-type': 'application/json' },
      body: JSON.stringify({ values: { LUOLI_MAX_STEPS: 80 } }),
    });
    expect(host.status).toBe(403);
    const big = await patch({ LUOLI_NAME: 'x'.repeat(70 * 1024) });
    expect(big.status).toBe(413);
    expect(fileContent()).toEqual({ ok: true });
  });

  it('响应、事件、日志里没有密钥的值；日志里没有任何设置的值', async () => {
    const { service, patch, get, events } = await setup({
      env: { LUOLI_WEB_NAME: '环境里的名字-3c9d' },
    });

    const responses = [
      (
        await patch({
          LUOLI_NAME: '新名字-7f1a',
          LUOLI_COMPRESS_TOKENS: 987654,
          LUOLI_WEB_NAME: '盖过-5e2b',
        })
      ).text,
      (await patch({ LUOLI_WEB_NAME: null })).text,
      (await patch({ LUOLI_KEEP_MESSAGES: 0 })).text,
      JSON.stringify(await get()),
    ];
    await waitUntil(() => events.of('settings').length === 2);

    const everything = [...responses, ...events.received.map((item) => item.raw)].join('\n');
    expect(everything).not.toContain(apiKey);
    const logs = JSON.stringify(service.entries);
    for (const value of [apiKey, '新名字-7f1a', '987654', '盖过-5e2b', '环境里的名字-3c9d']) {
      expect(logs).not.toContain(value);
    }
  });
});
