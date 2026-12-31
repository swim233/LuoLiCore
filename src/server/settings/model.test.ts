import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openRequestLog, createMemoryFileStore } from '../../core/index.js';
import { createLogger } from '../../shared/logger.js';
import { httpError, modelService, sleep, waitUntil, type EndpointCall } from './test-model.js';

// 运行中换 key（ADR-0016）：抹密钥的几处跟着当前的 key，换过以后新旧两把都抹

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
});
