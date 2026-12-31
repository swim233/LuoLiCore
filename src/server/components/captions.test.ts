import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, expect, it } from 'vitest';
import { createMemoryFileStore, createMemoryStorage } from '../../core/index.js';
import { testPrompts } from '../../core/test-prompts.js';
import type { SettingValues } from '../settings/definitions.js';
import { createSlots } from '../slots.js';
import { pngBytes, recordingLogger, waitUntil } from '../test-kit.js';
import { captions } from './captions.js';
import { createComponentHost } from './host.js';

// 图像描述生成的接线：什么时候补写、退出时怎样。写描述见核心的 captions.test.ts，补哪些图见 ../captions.test.ts

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** 启动这一个组件，图像描述生成的开关先是 enabled；模型一直不回答，等中止 */
async function start(enabled: boolean) {
  const { logger, entries } = recordingLogger();
  const values = { LUOLI_IMAGE_CAPTIONS: enabled };
  const host = createComponentHost({ components: [captions], logger, report: () => {} });
  cleanups.push(() => host.stop());
  const slots = createSlots();
  const storage = createMemoryStorage();
  const fileStore = createMemoryFileStore();
  const model = new MockLanguageModelV4({
    doStream: ({ abortSignal }) =>
      new Promise((_, reject) => {
        abortSignal!.addEventListener('abort', () => reject(abortSignal!.reason as Error));
      }),
  });
  host.provide('storage', storage);
  host.provide('fileStore', fileStore);
  host.provide('prompts', testPrompts('你是测试助手'));
  host.provide('settings', { values: () => values as SettingValues, addEffect: () => () => {} });
  host.provide('captionSettings', () => ({
    enabled: values.LUOLI_IMAGE_CAPTIONS,
    model,
    maxRetries: 0,
  }));
  host.provide('slots', slots);
  host.provide('replyActive', () => false);
  await host.settled();
  return {
    host,
    slots,
    storage,
    fileStore,
    model,
    /** 改设置里的一项，照底座的做法通知；补写只读内存里的存储，返回时已经做完 */
    async change(name: string, value: unknown) {
      Object.assign(values, { [name]: value });
      host.bus.emit('settings:changed', { names: [name] });
      await new Promise(setImmediate);
    },
    backfills: () =>
      entries.filter(({ msg }) => msg === 'captions.backfill').map(({ fields }) => fields.reason),
  };
}

it('补写：占住端口以后一遍，从关拨到开时再一遍；拨到关、改别的不补', async () => {
  const t = await start(false);
  expect(t.backfills()).toEqual([]);
  t.host.run();
  await waitUntil(() => t.backfills().length === 1);
  await t.change('LUOLI_NAME', '洛璃');
  expect(t.backfills()).toEqual(['startup']);
  await t.change('LUOLI_IMAGE_CAPTIONS', true);
  expect(t.backfills()).toEqual(['startup', 'switch']);
  await t.change('LUOLI_NAME', '璃洛');
  await t.change('LUOLI_IMAGE_CAPTIONS', false);
  expect(t.backfills()).toEqual(['startup', 'switch']);
  await t.change('LUOLI_IMAGE_CAPTIONS', true);
  expect(t.backfills()).toEqual(['startup', 'switch', 'switch']);
});

it('退出：和会话管理一起停，中止正在写的，不再接新的', async () => {
  const t = await start(true);
  const queue = t.slots.captionQueue.current()!;
  const conversationId = await t.storage.createConversation({ platform: 'web' });
  const target = { conversationId, store: await t.storage.openConversation(conversationId) };
  const image = async (tag: string) => ({
    kind: 'image' as const,
    url: await t.fileStore.save({ data: pngBytes(4, 3, tag), mediaType: 'image/png' }),
  });
  expect(queue.request([await image('a')], target)).toBe(1);
  await waitUntil(() => t.model.doStreamCalls.length === 1);
  const { abortSignal } = t.model.doStreamCalls[0]!;

  await t.host.quiesce();
  expect(abortSignal!.aborted).toBe(false);
  await t.host.drain(Promise.resolve());
  expect(abortSignal!.aborted).toBe(true);
  expect(queue.request([await image('b')], target)).toBe(0);
});
