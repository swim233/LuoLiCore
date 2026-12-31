import { afterEach, expect, it } from 'vitest';
import { createMemoryFileStore, createMemoryStorage } from '../../core/index.js';
import { testPrompts } from '../../core/test-prompts.js';
import { closeAll } from '../../net/test-server.js';
import { parseServerConfig } from '../config.js';
import { memorySharing } from '../conversation-place.js';
import { memoryToolNames } from '../memories/rules.js';
import type { SettingValues } from '../settings/definitions.js';
import { createSlots } from '../slots.js';
import {
  answer,
  fakeClock,
  recordingLogger,
  scripted,
  testPluginDeps,
  testPlugins,
  testRefs,
  testService,
  waitUntil,
} from '../test-kit.js';
import { createComponentHost } from './host.js';
import { componentList } from './index.js';
import { memories } from './memories.js';

// 记忆的接线：启动时、占住端口以后各做什么，没启动时请求里有什么。记忆本身的规矩见 memories/ 的测试

const day = 86_400_000;
/** 中午：不管测试在哪个时区跑，今天的 04:00 都已经过了 */
const noon = new Date(2026, 11, 19, 12);
const alice = '1001';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await closeAll();
});

/** 一份主数据库和此刻的设置；start 启动一次核心服务里的记忆，等到它有结果 */
function setup() {
  const values: Partial<SettingValues> = {
    LUOLI_MEMORY: true,
    LUOLI_MEMORY_MERGE: false,
    LUOLI_TELEGRAM_OWNER: alice,
    LUOLI_TELEGRAM_CHATS: [],
  };
  const storage = createMemoryStorage({
    newRef: testRefs(),
    sharesMemory: memorySharing(() => values.LUOLI_TELEGRAM_OWNER),
  });
  const clock = fakeClock(noon);
  const { logger, entries } = recordingLogger();
  const start = async () => {
    const host = createComponentHost({ components: [memories], logger, report: () => {} });
    cleanups.push(() => host.stop());
    host.provide('clock', clock);
    host.provide('settings', { values: () => values as SettingValues, addEffect: () => () => {} });
    host.provide('storage', storage);
    host.provide('fileStore', createMemoryFileStore());
    host.provide('prompts', testPrompts('你是测试助手'));
    host.provide('slots', createSlots());
    host.provide('replyActive', () => false);
    host.provide('mergeSettings', () => {
      throw new Error('此测试不请求模型');
    });
    host.provide('push', () => {});
    return { host, service: (await host.outcome('memories'))! };
  };
  /** 新建一个会话，记一条 */
  const seed = async (platform: string, content: string, platformConversationId?: string) => {
    const id = await storage.createConversation({ platform, platformConversationId });
    await storage.addMemory({ conversationId: id, content, by: 'panel' });
    return id;
  };
  const contents = async (id: string) =>
    (await storage.listMemories(id)).map(({ content }) => content);
  return { values, storage, clock, entries, start, seed, contents };
}

it('有结果时已经把几个会话的记忆合并成一份：只在从来没有合并过、总开关开着时，撤销了也不再合并', async () => {
  const s = setup();
  const web = await s.seed('web', '网页的');
  await s.seed('telegram', '私聊的', alice);

  s.values.LUOLI_MEMORY = false;
  await s.start();
  expect(await s.contents(web)).toEqual(['网页的']);
  s.values.LUOLI_MEMORY = true;
  const { joinMemories } = s.storage;
  s.storage.joinMemories = async (join) => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    return joinMemories(join);
  };
  const { service } = await s.start();
  expect(await s.contents(web)).toEqual(['网页的', '私聊的']);
  expect(s.entries).toMatchObject([{ msg: 'memory.joined', fields: { by: 'auto', total: 2 } }]);

  expect(await service.shared.undo(1)).toEqual({ ok: true });
  await s.start();
  expect(await s.contents(web)).toEqual(['网页的']);
  expect(await s.storage.memoryJoins()).toHaveLength(1);
});

it('没有运行时换了 owner：有结果时原来的私聊已经改用自己的那份', async () => {
  const s = setup();
  await s.seed('web', '网页的');
  const chat = await s.seed('telegram', '私聊的', alice);
  const first = await s.start();
  expect(await s.contents(chat)).toEqual(['网页的', '私聊的']);
  await first.host.stop();

  s.values.LUOLI_TELEGRAM_OWNER = '1002';
  await s.start();
  expect(await s.contents(chat)).toEqual([]);
});

it('自动合并、核对 owner 出错：只记日志，记忆照常启动，下次启动再做', async () => {
  const s = setup();
  const web = await s.seed('web', '网页的');
  await s.seed('cli', 'CLI 的');
  const { joinMemories, leaveSharedMemory } = s.storage;
  const broken = () => Promise.reject(new Error('数据库繁忙'));
  Object.assign(s.storage, { joinMemories: broken, leaveSharedMemory: broken });
  const { service } = await s.start();
  // 自动合并先核对一遍 owner，也以它的错误结束
  expect(s.entries.map(({ level, msg }) => [level, msg])).toEqual([
    ['error', 'memory.owner_check_failed'],
    ['error', 'memory.join_failed'],
  ]);
  expect((await service.panel.read(web)).memories).toHaveLength(1);

  Object.assign(s.storage, { joinMemories, leaveSharedMemory });
  await s.start();
  expect(await s.contents(web)).toEqual(['网页的', 'CLI 的']);
});

it('清留底、定时合并等占住端口以后才做，开始退出以后不再做，也不再合并', async () => {
  const s = setup();
  const id = await s.seed('web', '旧的');
  const [memory] = await s.storage.listMemories(id);
  await s.storage.deleteMemories({
    conversationId: id,
    refs: [memory!.ref],
    by: 'assistant',
    backup: true,
    at: new Date(noon.getTime() - 31 * day).toISOString(),
  });
  const backups = async () => (await s.storage.listMemoryBackups(id)).length;
  const { host, service } = await s.start();
  s.clock.advance(1);
  expect(s.clock.pending()).toEqual([]);
  expect(await backups()).toBe(1);
  expect(await s.storage.lastScheduledMerge()).toBeUndefined();

  host.run();
  await waitUntil(async () => (await backups()) === 0);
  s.clock.advance(1);
  await waitUntil(() => s.entries.some(({ msg }) => msg === 'memory_merge.schedule_skipped'));
  await waitUntil(() => s.clock.pending().length === 2);

  await host.quiesce();
  expect(s.clock.pending()).toEqual([]);
  expect(await service.merging.begin(id, 'panel')).toEqual({ result: 'failed', reason: 'aborted' });
});

it('合并以后的整理同样等占住端口以后才做，总开关关着时不做', async () => {
  const s = setup();
  await s.seed('web', '网页的');
  await s.seed('cli', 'CLI 的');
  const attempts = async () => (await s.storage.pendingMemoryTidy())?.attempts;
  const first = await s.start();
  expect(await attempts()).toBe(0);

  s.values.LUOLI_MEMORY = false;
  first.host.run();
  s.clock.advance(1);
  // 定时合并排在整理后面：轮到它了，整理就已经过去了
  await waitUntil(() => s.entries.some(({ msg }) => msg === 'memory_merge.schedule_skipped'));
  expect(await attempts()).toBe(0);

  s.values.LUOLI_MEMORY = true;
  const second = await s.start();
  expect(await attempts()).toBe(0);
  second.host.run();
  await waitUntil(async () => (await attempts()) === 1);
});

it('没启动时：已保存的记忆照样随请求发出，三个工具不给，切段时不整理，接口当作没有', async () => {
  const model = scripted(answer('好的'), answer('摘要'));
  const env = { LUOLI_BASE_URL: 'https://api.example.com/v1', LUOLI_MODEL: 'some-model' };
  const prepared = testPlugins([]);
  const parsed = parseServerConfig(env, {
    systemUser: () => 'alice',
    pluginSettings: prepared.settings,
  });
  if (!parsed.ok) throw new Error(parsed.error);
  const service = await testService({
    model,
    settings: { current: parsed.settings },
    plugins: { prepared, env, ...testPluginDeps() },
    components: componentList.map((component) =>
      component === memories
        ? {
            ...memories,
            start() {
              throw new Error('无法读取记忆');
            },
          }
        : component,
    ),
  });
  cleanups.push(() => service.components.stop());
  cleanups.push(() => service.sessions!.close(0));
  const post = async (path: string, body: object) => {
    const response = await service.request(`/api${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: response.status, text: await response.text() };
  };
  const id = await service.storage.createConversation({ platform: 'cli' });
  await service.storage.addMemory({ conversationId: id, content: '小林怕辣', by: 'assistant' });

  const chat = { text: '你好', conversationId: id, platform: 'cli', author: 'Bob' };
  expect(await post('/chat', chat)).toMatchObject({ status: 200 });
  const compact = await post(`/conversations/${id}/compact`, { author: 'Bob' });
  expect(compact.text).toContain('compacted');
  // 一次回复、一次摘要，没有整理记忆的那一次
  expect(model.doStreamCalls).toHaveLength(2);
  for (const { prompt, tools = [] } of model.doStreamCalls) {
    expect(JSON.stringify(prompt)).toContain('小林怕辣');
    const names = tools.map(({ name }) => name);
    expect(names.filter((name) => memoryToolNames.some((memory) => memory === name))).toEqual([]);
  }
  expect((await service.request(`/api/conversations/${id}/memories`)).status).toBe(404);
});
