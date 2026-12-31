import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createMemoryFileStore, openRequestLog } from '../../core/index.js';
import type { Env } from '../../shared/config.js';
import { answer, fakeEndpoints, parseTestConfig, settingsApi } from '../settings/test-model.js';
import { testService } from '../test-kit.js';

// 请求记录的接线：真的 requests.db、真的宿主，模型服务是假的。运行中开、关、改保留天数见 settings/request-log.test.ts

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** 装一套；broken 时 requests.db 那里先有一个不是数据库的文件 */
async function setup({ env = {}, broken = false }: { env?: Env; broken?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'luoli-requests-component-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'requests.db');
  if (broken) writeFileSync(path, 'not sqlite '.repeat(200));
  const { settings } = parseTestConfig(join(dir, 'settings.json'), {
    LUOLI_BASE_URL: 'http://a.test/v1',
    LUOLI_MODEL: 'model-a',
    LUOLI_MAX_RETRIES: '0',
    ...env,
  });
  const model = fakeEndpoints({ 'a.test': (call) => answer(call, '好') });
  const service = await testService({
    settings: { current: settings, endpoint: model.fetch, requestLog: { path } },
  });
  cleanups.push(async () => {
    await service.sessions!.close(0);
    await service.components.stop();
  });
  /** 发一条，读完回复；返回模型服务一共收到几次请求 */
  const send = async (text: string) => {
    const response = await service.request('/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    expect(await response.text()).toContain('好');
    return model.calls.length;
  };
  /** 另开一个只读连接，数记下了几次 */
  const recorded = async () => {
    const reader = openRequestLog({ path, fileStore: createMemoryFileStore(), readOnly: true });
    try {
      return (await reader.list()).length;
    } finally {
      reader.close();
    }
  };
  return { service, settings, path, send, recorded, ...settingsApi(service) };
}

it('启动时无法打开：模型请求照常发出，改设置照常保存，拨开关不再试着打开', async () => {
  const { service, settings, path, send, patch, logs } = await setup({ broken: true });
  expect(service.reports).toEqual([
    `[模块：请求记录] 启动失败：无法打开请求记录数据库（${path}）：file is not a database`,
  ]);
  expect(await send('你好')).toBe(1);

  for (const change of [
    { LUOLI_NAME: '小璃' },
    { LUOLI_REQUEST_LOG_DAYS: 7 },
    { LUOLI_REQUEST_LOG: false },
    { LUOLI_REQUEST_LOG: true },
  ]) {
    expect((await patch(change)).status).toBe(200);
    expect(settings.values()).toMatchObject(change);
  }
  expect(await send('还在吗')).toBe(2);
  expect(logs('requests.open')).toEqual([]);
});

it('启动时关着也启动：打开以后开始记；无法打开时整个修改都不存', async () => {
  const off = { LUOLI_REQUEST_LOG: 'off' };
  const t = await setup({ env: off });
  await t.send('关着时');
  expect(existsSync(t.path)).toBe(false);
  expect((await t.patch({ LUOLI_REQUEST_LOG: true })).status).toBe(200);
  await t.send('打开以后');
  await t.service.requestLogging!.close();
  expect(await t.recorded()).toBe(1);

  const broken = await setup({ env: off, broken: true });
  expect(broken.service.reports).toEqual([]);
  const refused = await broken.patch({ LUOLI_REQUEST_LOG: true, LUOLI_NAME: '小璃' });
  expect(refused.status).toBe(500);
  expect(JSON.stringify(refused.body)).toContain('请求记录打开失败');
  expect(broken.settings.values()).toMatchObject({ LUOLI_REQUEST_LOG: false, LUOLI_NAME: '洛璃' });
});

it('停止时等正在写的写完再关；之后的请求直接发出，也不再跟着设置', async () => {
  const { service, send, recorded, patch } = await setup();
  await send('你好');
  await service.components.stop();
  expect(await recorded()).toBe(1);

  expect(await send('还在吗')).toBe(2);
  expect((await patch({ LUOLI_REQUEST_LOG: false })).status).toBe(200);
  expect((await patch({ LUOLI_REQUEST_LOG: true })).status).toBe(200);
  expect(await recorded()).toBe(1);
});
