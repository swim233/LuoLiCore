import { afterEach, expect, it } from 'vitest';
import { systemClock } from '../clock.js';
import { answer, recordingLogger, scripted, testService } from '../test-kit.js';
import type { AvatarsResponse, ConversationsResponse } from '../types.js';
import { createComponentHost } from './host.js';
import { componentList } from './index.js';

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** 已经迁成组件的 */
const started = componentList.flatMap((component) => (component.start ? [component] : []));
const pending = componentList.flatMap(({ name, start }) => (start ? [] : [name]));

it.each(started.map((component) => [component.title, component] as const))(
  '%s启动失败：聊天和面板的接口照常，说得清是哪个、为什么、影响什么',
  async (_, broken) => {
    const service = await testService({
      model: scripted(answer('好的')),
      titles: scripted(answer('打招呼')),
      components: componentList.map((component) =>
        component === broken
          ? {
              ...broken,
              start() {
                throw new Error('无法打开数据库');
              },
            }
          : component,
      ),
    });
    cleanups.push(async () => {
      await service.sessions!.close(0);
      await service.components.stop();
    });
    expect(service.reports).toEqual([`[模块：${broken.title}] 启动失败：无法打开数据库`]);
    expect(await service.components.started()).toEqual([
      '启动完成，1 个模块未启动：',
      `  [模块：${broken.title}]`,
      '    原因：无法打开数据库',
      `    影响：${broken.affects}`,
    ]);

    const chat = await service.request('/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '你好' }),
    });
    expect(chat.status).toBe(200);
    expect(await chat.text()).toContain('好的');
    const list = await service.request('/api/conversations');
    expect(((await list.json()) as ConversationsResponse).conversations).toHaveLength(1);
    const avatars = await service.request('/api/avatars');
    expect((await avatars.json()) as AvatarsResponse).toEqual({ avatars: {} });
    const users = await service.request('/api/telegram/users');
    expect(users.status).toBe(200);
  },
);

it('关着网页服务（没有 web.db）：靠它的不启用，终端不告警', async () => {
  const { logger, entries } = recordingLogger();
  const lines: string[] = [];
  const web = ['avatars', 'titles', 'contacts'];
  const host = createComponentHost({
    components: componentList.map((component) =>
      component.start && !web.includes(component.name)
        ? { ...component, start: () => {} }
        : component,
    ),
    logger,
    report: (line) => lines.push(line),
  });
  cleanups.push(() => host.stop());
  // 别的底座照常交出；靠网页的三个都不会启动，用不到里面的东西
  host.provide('clock', systemClock);
  for (const name of [
    'paths',
    'settings',
    'storage',
    'mergeSettings',
    'push',
    'fileStore',
    'prompts',
    'gistQueue',
    'gistSettings',
    'captionSettings',
    'replyActive',
    'redact',
    'slots',
    'requester',
    'deliveries',
  ] as const) {
    host.provide(name, {} as never);
  }
  host.without('webState');
  for (const name of pending) host.without(name as 'tasks');
  await host.settled();
  expect(await host.started()).toEqual([]);
  expect(lines).toEqual([]);
  expect(host.get('avatars')).toBeUndefined();
  expect(entries.map(({ msg, fields }) => [msg, fields])).toEqual([
    ['components.ready', { started: started.length - web.length, notStarted: [], off: web }],
  ]);
});
