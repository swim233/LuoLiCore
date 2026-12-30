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

it.each(componentList.map((component) => [component.title, component] as const))(
  '%s启动失败：聊天和面板的接口照常，说得清是哪个、为什么、影响什么',
  async (_, broken) => {
    const service = await testService({
      model: scripted(answer('好的')),
      titles: scripted(answer('打招呼')),
      components: componentList.map((component) =>
        component === broken
          ? {
              ...component,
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

it('关着网页服务（没有 web.db、没有面板的数据）：靠它们的不启用，终端不告警', async () => {
  const { logger, entries } = recordingLogger();
  const lines: string[] = [];
  const host = createComponentHost({
    components: componentList,
    logger,
    report: (line) => lines.push(line),
  });
  cleanups.push(() => host.stop());
  // 别的底座照常交出；这两个组件都不会启动，用不到里面的东西
  host.provide('clock', systemClock);
  for (const name of ['storage', 'fileStore', 'prompts', 'gistQueue', 'gistSettings'] as const) {
    host.provide(name, {} as never);
  }
  host.without('webState');
  host.without('views');
  await host.settled();
  expect(await host.started()).toEqual([]);
  expect(lines).toEqual([]);
  expect(host.get('avatars')).toBeUndefined();
  expect(entries.map(({ msg, fields }) => [msg, fields])).toEqual([
    ['components.ready', { started: 0, notStarted: [], off: ['avatars', 'titles'] }],
  ]);
});
