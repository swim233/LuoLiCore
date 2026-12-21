import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createMemoryFileStore,
  createSecrets,
  defineTool,
  openRequestLog,
} from '../../core/index.js';
import { closeAll } from '../../net/test-server.js';
import { createLogger } from '../../shared/logger.js';
import { parseServerConfig } from '../config.js';
import type { SettingItem, SettingsPatchError } from '../types.js';
import { problemText } from './definitions.js';
import { modelOptionsOf, trackModelSecrets } from './runtime.js';
import {
  answer,
  httpError,
  httpEndpoint,
  modelService,
  parseSetting,
  sleep,
  toolThenAnswer,
  waitUntil,
  type EndpointCall,
  type Route,
} from './test-model.js';

// 连模型时附加的请求头（LUOLI_MODEL_HEADERS）：写法和校验、发给模型的每一种请求都带上、测试连接、运行中改了下一次
// 生效、值抹掉。模型服务端是真的本地 HTTP 服务（httpEndpoint），看的是它收到的请求头。名称和值都是编的

const keyA = 'sk-key-a-0123456789';
const teamA = 'team-7f3a91c2e5d4';
const regionA = 'region-b81d44f0aa63';
const headersA = `X-Demo-Team: ${teamA}\nX-Demo-Region: ${regionA}`;
const teamB = 'team-0c55e2b9a1f8';
const headersB = `X-Demo-Team: ${teamB}`;

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await closeAll();
});

/** 起一个本地的模型服务端，装好一套连它（环境变量里的附加请求头默认是 headersA） */
async function setup(
  route: Route,
  options: Omit<Parameters<typeof modelService>[0], 'routes' | 'endpoint'> = {},
) {
  const server = await httpEndpoint(route);
  const t = await modelService({
    ...options,
    env: {
      LUOLI_BASE_URL: server.baseURL,
      LUOLI_MODEL_HEADERS: headersA,
      ...options.env,
    },
    routes: {},
    endpoint: globalThis.fetch,
  });
  cleanups.push(t.cleanup);
  return { ...t, calls: server.calls };
}

/** 一次请求带的附加请求头和 Authorization */
const sent = (call: EndpointCall) => ({
  team: call.headers.get('x-demo-team'),
  region: call.headers.get('x-demo-region'),
  authorization: call.authorization,
});

const withA = { team: teamA, region: regionA, authorization: `Bearer ${keyA}` };

/** 解析一项附加请求头的原始值：不合规时是原因的说法 */
function check(raw: string): { value: unknown } | { text: string } {
  const parsed = parseSetting('LUOLI_MODEL_HEADERS', raw);
  return parsed.ok ? { value: parsed.value } : { text: problemText(parsed.problem) };
}

describe('写法与校验', () => {
  it('每行一个「名称: 值」：第一个冒号分开，两边去空白，空行跳过；换行 \\r\\n、\\r 都认；未设置时不附加', () => {
    const parsed = parseServerConfig(
      {
        LUOLI_BASE_URL: 'http://a.test/v1',
        LUOLI_MODEL: 'model-a',
        LUOLI_MODEL_HEADERS: `\n  X-Demo-Team :  ${teamA}  \r\n\r\n\rX-Demo-Note:a:b: c\n`,
      },
      { systemUser: () => 'alice' },
    );
    if (!parsed.ok) throw new Error(parsed.error);
    expect(modelOptionsOf(parsed.settings.values()).headers).toEqual({
      'X-Demo-Team': teamA,
      'X-Demo-Note': 'a:b: c',
    });

    const none = parseServerConfig(
      { LUOLI_BASE_URL: 'http://a.test/v1', LUOLI_MODEL: 'model-a' },
      { systemUser: () => 'alice' },
    );
    if (!none.ok) throw new Error(none.error);
    expect(modelOptionsOf(none.settings.values())).not.toHaveProperty('headers');
  });

  it('不合规的几种：报第一处，说第几行（空行也算）或请求头的名称，不带值', () => {
    const cases: Array<[string, string]> = [
      ['X-Demo-Team: t1\nsecret-without-colon', '第 2 行须写作「名称: 值」'],
      ['X-Demo-Team: t1\n\n: secret-without-name', '第 3 行须写作「名称: 值」'],
      ['X-Demo-Team:', '第 1 行须写作「名称: 值」'],
      ['X Demo: secret-in-bad-name', '第 1 行须写作「名称: 值」'],
      ['X-Demo-Team: 中文的值', '第 1 行的值仅可包含 ASCII 字符'],
      ['X-Demo-Team: t1\nX-Demo-Note: secret-café', '第 2 行的值仅可包含 ASCII 字符'],
      [
        'X-Demo-Team: secret-8\\nX-Demo-Region: secret-9',
        '第 1 行的值含有 \\n；分行须换行，.env 中须写在双引号里',
      ],
      ['broken line\nAuthorization: Bearer secret-1', '第 1 行须写作「名称: 值」'],
      ['authorization: Bearer secret-2', 'authorization 不可写在附加请求头中'],
      ['X-Demo-Team: t1\nContent-Type: secret-3', 'Content-Type 不可写在附加请求头中'],
      ['content-length: 12', 'content-length 不可写在附加请求头中'],
      ['HOST: secret-4.example', 'HOST 不可写在附加请求头中'],
      ['X-Demo-Team: secret-5\nx-demo-team: secret-6', '请求头 x-demo-team 重复'],
      ['X-Demo-Team: a\tsecret-7', '不可包含换行以外的控制字符'],
    ];
    for (const [raw, text] of cases) {
      const result = check(raw);
      expect(result, raw).toEqual({ text });
      for (const word of ['secret', 't1', '中文', 'café', 'Bearer']) {
        expect(text, raw).not.toContain(word);
      }
    }
    // 合规的照原样（规整过换行）；值中间的空格、可见的 ASCII 符号可以有
    expect(check('X-Demo-Team: t1\r\nX-Demo-Note: a:b ~{}')).toEqual({
      value: 'X-Demo-Team: t1\nX-Demo-Note: a:b ~{}',
    });
  });

  it('行号照输入里的实际行：开头的空行也算（启动时、改设置时都是）', async () => {
    const raw = '\r\n  \nX-Demo-Team: t1\n\nbroken';
    const parsed = parseServerConfig(
      { LUOLI_BASE_URL: 'http://a.test/v1', LUOLI_MODEL: 'model-a', LUOLI_MODEL_HEADERS: raw },
      { systemUser: () => 'alice' },
    );
    expect(parsed.ok ? '' : parsed.error).toContain(
      'LUOLI_MODEL_HEADERS 第 5 行须写作「名称: 值」',
    );

    const { patch } = await setup((call) => answer(call, '好'));
    const rejected = await patch({ LUOLI_MODEL_HEADERS: '\n\nX-Demo-Team: 中文' });
    expect((rejected.body as SettingsPatchError).problems).toEqual([
      {
        name: 'LUOLI_MODEL_HEADERS',
        code: 'header-ascii',
        text: '第 3 行的值仅可包含 ASCII 字符',
        line: 3,
      },
    ]);
  });

  it('启动时环境变量、设置文件里不合规：报变量名和原因，不带值', () => {
    const parsed = parseServerConfig(
      {
        LUOLI_BASE_URL: 'http://a.test/v1',
        LUOLI_MODEL: 'model-a',
        LUOLI_MODEL_HEADERS: `X-Demo-Team: ${teamA}\nx-demo-TEAM: ${teamB}`,
      },
      {
        systemUser: () => 'alice',
        file: { ok: true, content: { LUOLI_MODEL_HEADERS: `X-Demo-Team: ${teamA}\noops` } },
      },
    );
    expect(parsed.ok).toBe(false);
    const error = parsed.ok ? '' : parsed.error;
    expect(error).toContain('LUOLI_MODEL_HEADERS 请求头 x-demo-TEAM 重复');
    expect(error).toContain('LUOLI_MODEL_HEADERS 第 2 行须写作「名称: 值」');
    expect(error).not.toContain(teamA);
    expect(error).not.toContain(teamB);
  });
});

describe('发给模型的请求都带上', () => {
  const dice = defineTool({
    name: 'dice',
    description: '掷骰子',
    input: z.object({}),
    execute: async () => '4',
  });

  it('回复的每一步和重试都带上，key 照旧在 Authorization', async () => {
    let count = 0;
    const steps = toolThenAnswer('dice', '掷出了 4');
    const { send, calls } = await setup(
      // 第一次请求失败（500），重试以后照常：调一次工具，再回答
      (call) => (++count === 1 ? httpError(500, '{"error":{"message":"busy"}}') : steps(call)),
      { tools: [dice], env: { LUOLI_MAX_RETRIES: '1' } },
    );

    const { stream } = await send('掷一次');

    expect(stream).toContain('掷出了 4');
    expect(calls.map(sent)).toEqual([withA, withA, withA]);
  });

  it('切段时整理记忆、写摘要（/compact）都带上', async () => {
    const { send, calls, service, logs } = await setup((call) => answer(call, '好的'), {
      memoryTools: true,
    });
    const { conversationId } = await send('早上好');
    const conversation = await service.sessions!.open(conversationId);

    const done = await conversation.compact({ by: { id: 'u-alice', name: 'Alice' } });

    expect(done.result).toBe('compacted');
    expect(logs('memory_curate.end')).toHaveLength(1);
    // 回复、整理记忆、摘要
    expect(calls).toHaveLength(3);
    expect(calls.map(sent)).toEqual([withA, withA, withA]);
  });

  it('测试连接：送了就用送来的（清除就不带），没送用当前的；不合规时 400、不发请求', async () => {
    const { testConnection, calls } = await setup((call) => answer(call, 'pong'));

    expect((await testConnection({ LUOLI_MODEL_HEADERS: headersB })).body).toMatchObject({
      ok: true,
    });
    expect((await testConnection({})).body).toMatchObject({ ok: true });
    expect((await testConnection({ LUOLI_MODEL_HEADERS: '' })).body).toMatchObject({ ok: true });
    expect(calls.map(sent)).toEqual([
      { team: teamB, region: null, authorization: `Bearer ${keyA}` },
      withA,
      { team: null, region: null, authorization: `Bearer ${keyA}` },
    ]);

    const rejected = await testConnection({
      LUOLI_MODEL_HEADERS: `X-Demo-Team: ${teamB}\nAuthorization: Bearer ${teamB}`,
    });
    expect(rejected.status).toBe(400);
    expect((rejected.body as unknown as SettingsPatchError).problems).toEqual([
      {
        name: 'LUOLI_MODEL_HEADERS',
        code: 'header-reserved',
        text: 'Authorization 不可写在附加请求头中',
        header: 'Authorization',
      },
    ]);
    expect(rejected.text).not.toContain(teamB);
    expect(calls).toHaveLength(3);
  });
});

describe('运行中修改', () => {
  it('改了下一次请求生效，清除以后不再附加；接口、事件、日志里只说有没有设置，设置文件里是规整过的', async () => {
    const { send, patch, get, calls, fileContent, events, logs } = await setup((call) =>
      answer(call, '好'),
    );
    const { conversationId } = await send('一');

    expect((await patch({ LUOLI_MODEL_HEADERS: `${headersB}\r\n` })).status).toBe(200);
    await send('二', conversationId);
    const file = fileContent();
    expect(file.ok && file.content?.LUOLI_MODEL_HEADERS).toBe(headersB);
    const item = (await get()).items.find((one) => one.name === 'LUOLI_MODEL_HEADERS');
    expect(item).toEqual({
      name: 'LUOLI_MODEL_HEADERS',
      group: 'model',
      kind: 'secret',
      source: 'file',
      required: false,
      multiline: true,
      set: true,
      fallback: { source: 'env', set: true },
    } satisfies SettingItem);

    expect((await patch({ LUOLI_MODEL_HEADERS: '' })).status).toBe(200);
    await send('三', conversationId);
    expect((await patch({ LUOLI_MODEL_HEADERS: null })).status).toBe(200);
    await send('四', conversationId);

    expect(calls.map(sent)).toEqual([
      withA,
      { team: teamB, region: null, authorization: `Bearer ${keyA}` },
      { team: null, region: null, authorization: `Bearer ${keyA}` },
      withA,
    ]);
    expect(logs('settings.changed')).toHaveLength(3);
    expect(events.of('settings')).toHaveLength(3);
    const shown = [
      JSON.stringify(await get()),
      events.received.map((event) => event.raw).join('\n'),
      JSON.stringify(logs('settings.changed')),
    ].join('\n');
    for (const value of [teamA, regionA, teamB]) expect(shown).not.toContain(value);
  });

  it('不合规：400，原因在这一项上，不存，照旧用原来的', async () => {
    const { send, patch, calls, fileContent } = await setup((call) => answer(call, '好'));

    const rejected = await patch({ LUOLI_MODEL_HEADERS: `X-Demo-Team: ${teamB}\nbroken` });

    expect(rejected.status).toBe(400);
    expect((rejected.body as SettingsPatchError).problems).toEqual([
      {
        name: 'LUOLI_MODEL_HEADERS',
        code: 'header-line',
        text: '第 2 行须写作「名称: 值」',
        line: 2,
      },
    ]);
    expect(rejected.text).not.toContain(teamB);
    const file = fileContent();
    expect(file.ok && file.content).toBeUndefined();
    await send('一');
    expect(calls.map(sent)).toEqual([withA]);
  });
});

describe('抹掉值', () => {
  it('启动时记进清单：设置文件里的，被它盖住的环境变量里的（换行规整前后的整份文字、每个值）', () => {
    const parsed = parseServerConfig(
      {
        LUOLI_BASE_URL: 'http://a.test/v1',
        LUOLI_MODEL: 'model-a',
        LUOLI_MODEL_HEADERS: `X-Demo-Team: ${teamA}\r\nX-Demo-Region: ${regionA}`,
      },
      { systemUser: () => 'alice', file: { ok: true, content: { LUOLI_MODEL_HEADERS: headersB } } },
    );
    if (!parsed.ok) throw new Error(parsed.error);
    // 生效的是设置文件里的
    expect(modelOptionsOf(parsed.settings.values()).headers).toEqual({ 'X-Demo-Team': teamB });
    const secrets = createSecrets();
    trackModelSecrets(parsed.settings, secrets);

    expect(secrets.redact(`${teamA} ${regionA} ${teamB}`)).toBe('*** *** ***');
    expect(secrets.redact(`X-Demo-Team: ${teamA}\nX-Demo-Region: ${regionA}`)).toBe('***');
    expect(secrets.redact(`X-Demo-Team: ${teamA}\r\nX-Demo-Region: ${regionA}`)).toBe('***');
  });

  /** 服务端在出错里回显收到的附加请求头的值（不回显名称） */
  const echoing = (old: string) => (call: EndpointCall) =>
    httpError(
      401,
      JSON.stringify({
        error: {
          message: `rejected ${call.headers.get('x-demo-team')} ${call.headers.get('x-demo-region')}, earlier ${old}`,
        },
      }),
    );

  it('启动时的、改成的、改之前的值：对话的流、「此刻」的事件、日志、请求记录里都是 ***；请求记录不存请求头', async () => {
    const { patch, send, events, service, requestsPath, dir } = await setup(echoing(regionA), {
      requestLog: true,
    });

    const { conversationId, stream: first } = await send('一');
    expect((await patch({ LUOLI_MODEL_HEADERS: headersB })).status).toBe(200);
    const { stream: second } = await send('二', conversationId);
    await waitUntil(
      () =>
        events.of('live').filter((event) => (event.data as { type: string }).type === 'end')
          .length === 2,
    );
    await sleep(20);

    expect(first).toContain('rejected *** ***, earlier ***');
    expect(second).toContain('rejected *** null, earlier ***');
    const liveText = events
      .of('live')
      .map((event) => event.raw)
      .join('\n');

    await service.requestLogging!.close();
    const reader = openRequestLog({
      path: requestsPath,
      fileStore: createMemoryFileStore(),
      readOnly: true,
    });
    const records = await reader.list();
    reader.close();
    expect(records).toHaveLength(2);
    for (const record of records) expect(record.response.error).toContain('***');
    // 请求记录里只有请求体和响应：请求头（连名称）都不在
    expect(JSON.stringify(records).toLowerCase()).not.toContain('x-demo-team');

    const logPath = join(dir, 'luoli.log');
    const logger = createLogger({
      baseURL: () => 'http://a.test/v1',
      redact: service.secrets.redact,
      dest: logPath,
    });
    for (const entry of service.entries) logger.info(entry.fields, entry.msg);
    const written = readFileSync(logPath, 'utf8');
    // 服务记下的日志里确实有回显的值（抹之前）
    expect(JSON.stringify(service.entries)).toContain(teamB);

    const everything = [first, second, liveText, JSON.stringify(records), written].join('\n');
    for (const value of [teamA, regionA, teamB, headersA, headersB]) {
      expect(everything).not.toContain(value);
    }
  });

  it('测试连接送来的：失败原因里抹掉，之后回复出错时也抹', async () => {
    const teamC = 'team-c9d0e1f2a3b4';
    const { testConnection, send } = await setup(echoing(teamC));

    const tested = await testConnection({ LUOLI_MODEL_HEADERS: `X-Demo-Team: ${teamC}` });
    expect(tested.body).toMatchObject({ ok: false });
    expect(tested.text).toContain('rejected *** null');
    expect(tested.text).not.toContain(teamC);

    const { stream } = await send('一');
    expect(stream).toContain('earlier ***');
    expect(stream).not.toContain(teamC);
  });

  it('短于 8 个字符的值不单独抹（不然日志里同样的字都成了 ***），整份文字照抹', async () => {
    const { testConnection, patch, service } = await setup((call) => answer(call, '好'), {
      env: { LUOLI_MODEL_HEADERS: `${headersA}\nX-Demo-Flag: 1` },
    });
    await testConnection({ LUOLI_MODEL_HEADERS: 'X-Demo-Beta: beta\nX-Demo-Note: 1234567' });
    expect((await patch({ LUOLI_MODEL_HEADERS: `${headersB}\nX-Demo-Mode: on` })).status).toBe(200);

    const { redact } = service.secrets;
    expect(redact('2026-12-16T10:11:01Z status 401 beta on 1234567')).toBe(
      '2026-12-16T10:11:01Z status 401 beta on 1234567',
    );
    expect(redact(`${teamA} ${regionA} ${teamB} ${'12345678'}`)).toBe(`*** *** *** 12345678`);
    expect(redact(`${headersA}\nX-Demo-Flag: 1`)).toBe('***');
  });
});
