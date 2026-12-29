import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineTool, openRequestLog, createMemoryFileStore } from '../../core/index.js';
import { createLogger } from '../../shared/logger.js';
import {
  answer,
  gate,
  httpError,
  modelService,
  sleep,
  toolThenAnswer,
  waitUntil,
  type EndpointCall,
} from './test-model.js';

// 模型的接口三项运行中生效（ADR-0016）：换了以后下一次回复用新的，正在进行的那一次不变；抹密钥的几处跟着当前的
// key，换过以后新旧两把都抹

const keyA = 'sk-key-a-0123456789';
const keyB = 'sk-key-b-9876543210';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function setup(options: Parameters<typeof modelService>[0]) {
  const t = await modelService(options);
  cleanups.push(t.cleanup);
  return t;
}

/** 请求发到了哪里：主机、模型、Authorization */
const where = (call: EndpointCall) => [call.host, call.model, call.authorization];

describe('换模型：下一次回复用新的', () => {
  it('换地址、模型、key：下一次回复的请求发到新的地址、带新的模型名和 key；改的时候正在进行的回复用旧的走完', async () => {
    const toolGate = gate();
    let toolStarted = false;
    const wait = defineTool({
      name: 'wait',
      description: '等一下',
      input: z.object({}),
      execute: async () => {
        toolStarted = true;
        await toolGate.wait();
        return 'ok';
      },
    });
    const { patchSource, send, endpoints } = await setup({
      tools: [wait],
      routes: {
        'a.test': toolThenAnswer('wait', '旧的回答'),
        'b.test': (call) => answer(call, '新的回答'),
      },
    });

    // 第一次回复：第一步调工具，工具执行期间把接口三项都换掉
    const first = send('一');
    await waitUntil(() => toolStarted);
    const changed = await patchSource({
      baseURL: 'http://b.test/v1',
      model: 'model-b',
      apiKey: keyB,
    });
    expect(changed.status).toBe(200);
    toolGate.open();
    const { conversationId, stream } = await first;
    expect(stream).toContain('旧的回答');

    const second = await send('二', conversationId);
    expect(second.stream).toContain('新的回答');

    expect(endpoints.calls.map(where)).toEqual([
      ['a.test', 'model-a', `Bearer ${keyA}`],
      ['a.test', 'model-a', `Bearer ${keyA}`],
      ['b.test', 'model-b', `Bearer ${keyB}`],
    ]);
    expect(endpoints.calls.map((call) => call.path)).toEqual([
      '/v1/chat/completions',
      '/v1/chat/completions',
      '/v1/chat/completions',
    ]);
  });
});

describe('抹密钥：新旧两把都抹', () => {
  /** 服务端在错误里回显收到的 key，还有一把以前的 */
  const echoing = (old: string) => (call: EndpointCall) =>
    httpError(
      400,
      JSON.stringify({ error: { message: `bad key ${call.authorization}, earlier ${old}` } }),
    );

  it('换 key 以后服务端回显旧 key、新 key：对话的流、「此刻」的事件、日志、请求记录里都是 ***', async () => {
    const { patchSource, send, events, service, requestsPath, dir } = await setup({
      requestLog: true,
      routes: { 'a.test': echoing(keyA) },
    });

    const { conversationId } = await send('一');
    expect((await patchSource({ apiKey: keyB })).status).toBe(200);
    const { stream } = await send('二', conversationId);
    await waitUntil(() => events.of('live').some((event) => event.raw.includes('"failed"')));
    await waitUntil(
      () =>
        events.of('live').filter((event) => (event.data as { type: string }).type === 'end')
          .length === 2,
    );
    await sleep(20);

    // 两次回复都出错，错误文字里有被抹掉的 key
    expect(stream).toContain('bad key Bearer ***, earlier ***');
    const liveText = events
      .of('live')
      .map((event) => event.raw)
      .join('\n');
    expect(liveText).toContain('***');

    // 请求记录：两次请求的错误体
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

    // 日志：服务记下的每一行照服务的接法写盘（抹的是服务里那一份秘密）
    const logPath = join(dir, 'luoli.log');
    const logger = createLogger({
      baseURL: () => 'http://a.test/v1',
      redact: service.secrets.redact,
      dest: logPath,
    });
    for (const entry of service.entries) logger.info(entry.fields, entry.msg);
    const written = readFileSync(logPath, 'utf8');
    // 服务记下的日志里确实有回显的 key（抹之前）
    expect(JSON.stringify(service.entries)).toContain(keyB);

    const everything = [stream, liveText, JSON.stringify(records), written].join('\n');
    for (const key of [keyA, keyB]) expect(everything).not.toContain(key);
  });

  it('测试连接时送来的 key：失败原因里抹掉，之后别处出现时也抹', async () => {
    const keyC = 'sk-key-c-5555555555';
    const { testConnection, send } = await setup({
      routes: { 'a.test': echoing(keyC) },
    });

    const tested = await testConnection({ apiKey: keyC });
    expect(tested.body).toMatchObject({ ok: false });
    expect(tested.text).toContain('***');
    expect(tested.text).not.toContain(keyC);

    // 之后回复出错时服务端回显它（以前的那一把）
    const { stream } = await send('一');
    expect(stream).toContain('earlier ***');
    expect(stream).not.toContain(keyC);
  });
});
