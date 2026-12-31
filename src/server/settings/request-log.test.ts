import { existsSync, mkdtempSync, readdirSync, readlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  createMemoryFileStore,
  defineTool,
  openRequestLog,
  type NewRequest,
} from '../../core/index.js';
import { followRequestLog } from '../request-log.js';
import {
  answer,
  gate,
  modelService,
  parseTestConfig,
  sleep,
  toolThenAnswer,
  waitUntil,
} from './test-model.js';

// 请求记录运行中开、关、改保留天数（ADR-0016）：关的时候等正在写的写完；改了天数马上按新的算

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** 装一套（请求记录在临时目录里），外加读、写请求记录的两个办法 */
async function setup(options: Partial<Parameters<typeof modelService>[0]> = {}) {
  const t = await modelService({
    requestLog: true,
    routes: { 'a.test': (call) => answer(call, '好') },
    ...options,
  });
  cleanups.push(t.cleanup);
  /** 另开一个只读连接读出请求记录（还没有数据库时是空的） */
  const records = async () => {
    if (!existsSync(t.requestsPath)) return [];
    const reader = openRequestLog({
      path: t.requestsPath,
      fileStore: createMemoryFileStore(),
      readOnly: true,
    });
    try {
      return await reader.list();
    } finally {
      reader.close();
    }
  };
  /** 另开一个写连接，直接写一条开始时间是 startedAt 的请求 */
  const writeOld = async (startedAt: string) => {
    const writer = openRequestLog({
      path: t.requestsPath,
      fileStore: createMemoryFileStore(),
      retentionDays: 0,
    });
    const request: NewRequest = {
      conversationId: 'old',
      purpose: 'reply',
      replyId: 'r-old',
      step: 1,
      attempt: 1,
      startedAt,
      durationMs: 1,
      outcome: 'completed',
      body: '{"model":"m","messages":[]}',
      response: { status: 200 },
    };
    await writer.record(request);
    writer.close();
  };
  return { ...t, records, writeOld };
}

/** 这个进程里开着的、指向 path 的文件（Linux 的 /proc/self/fd） */
function openHandles(path: string): number {
  return readdirSync('/proc/self/fd').filter((fd) => {
    try {
      return readlinkSync(`/proc/self/fd/${fd}`) === path;
    } catch {
      return false;
    }
  }).length;
}

describe('开、关', () => {
  it('开 → 关：之后的不记，原来的记录还在，正在写的写完了；再打开接着记', async () => {
    const { patch, send, records, logs, requestsPath } = await setup();
    const { conversationId } = await send('开着时');

    // 不单独等写入：关的时候等正在写的写完
    expect((await patch({ LUOLI_REQUEST_LOG: false })).status).toBe(200);
    expect(await records()).toHaveLength(1);
    expect(logs('requests.close')).toHaveLength(1);
    expect(openHandles(requestsPath)).toBe(0);

    await send('关了以后', conversationId);
    await sleep(20);
    expect(await records()).toHaveLength(1);

    expect((await patch({ LUOLI_REQUEST_LOG: true })).status).toBe(200);
    await send('又开了', conversationId);
    await vi.waitFor(async () => expect(await records()).toHaveLength(2));
  });
});

describe('开关不影响正在进行的回复', () => {
  function waiting() {
    const toolGate = gate();
    let started = false;
    const tool = defineTool({
      name: 'wait',
      description: '等一下',
      input: z.object({}),
      execute: async () => {
        started = true;
        await toolGate.wait();
        return 'ok';
      },
    });
    return { tool, open: toolGate.open, started: () => started };
  }

  it('回复的工具执行期间关掉：回复照常完成；之后那一步不记，之前的那一步记着', async () => {
    const wait = waiting();
    const { patch, send, records } = await setup({
      tools: [wait.tool],
      routes: { 'a.test': toolThenAnswer('wait', '做完了') },
    });

    const reply = send('一');
    await waitUntil(wait.started);
    expect((await patch({ LUOLI_REQUEST_LOG: false })).status).toBe(200);
    wait.open();
    const { stream } = await reply;

    expect(stream).toContain('做完了');
    expect(stream).not.toContain('"type":"error"');
    expect((await records()).map((record) => record.step)).toEqual([1]);
  });
});

describe('保留天数', () => {
  it('改小（从 0 改成别的）马上清一次；改成 0 不再清；关着时只存值，打开时按它', async () => {
    const t = await setup({ env: { LUOLI_REQUEST_LOG_DAYS: '0' } });
    await t.writeOld('2000-01-01T00:00:00.000Z');
    await sleep(20);
    expect(await t.records()).toHaveLength(1);

    expect((await t.patch({ LUOLI_REQUEST_LOG_DAYS: 30 })).status).toBe(200);
    await vi.waitFor(async () => expect(await t.records()).toEqual([]));
    expect(t.logs('requests.retention').map((entry) => entry.fields)).toEqual([
      { retentionDays: 30 },
    ]);

    expect((await t.patch({ LUOLI_REQUEST_LOG_DAYS: 0 })).status).toBe(200);
    const cleanups = t.logs('requests.cleanup').length;
    await t.writeOld('2000-01-01T00:00:00.000Z');
    await sleep(30);
    expect(await t.records()).toHaveLength(1);
    expect(t.logs('requests.cleanup')).toHaveLength(cleanups);

    // 关着时改天数：只存值；打开时按它清
    expect((await t.patch({ LUOLI_REQUEST_LOG: false })).status).toBe(200);
    expect((await t.patch({ LUOLI_REQUEST_LOG_DAYS: 7 })).status).toBe(200);
    expect(await t.records()).toHaveLength(1);
    expect((await t.patch({ LUOLI_REQUEST_LOG: true })).status).toBe(200);
    await vi.waitFor(async () => expect(await t.records()).toEqual([]));
  });
});

it('停止跟着设置以后：再改开关、保留天数，请求记录不动', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'luoli-request-log-'));
  cleanups.push(async () => rmSync(dir, { recursive: true, force: true }));
  const { settings } = parseTestConfig(join(dir, 'settings.json'), {
    LUOLI_BASE_URL: 'https://api.example.com/v1',
    LUOLI_MODEL: 'some-model',
  });
  const prepare = vi.fn(() => undefined);
  const unfollow = followRequestLog(settings, { prepare });
  await settings.update({ LUOLI_REQUEST_LOG: false });
  expect(prepare).toHaveBeenCalledTimes(1);

  unfollow();
  expect((await settings.update({ LUOLI_REQUEST_LOG: true })).ok).toBe(true);
  expect((await settings.update({ LUOLI_REQUEST_LOG_DAYS: 7 })).ok).toBe(true);
  expect(prepare).toHaveBeenCalledTimes(1);
});
