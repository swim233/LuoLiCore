import { afterEach, expect, it } from 'vitest';
import { createMemoryFileStore } from '../../core/index.js';
import { systemClock } from '../clock.js';
import { createSlots } from '../slots.js';
import { recordingLogger } from '../test-kit.js';
import { openWebState, type WebState } from '../web-state.js';
import { avatars } from './avatars.js';
import type { Component } from './component.js';
import { contacts } from './contacts.js';
import { createComponentHost } from './host.js';

// 白名单外的人和群的接线：真的 web.db（内存里）、真的宿主。记什么、留多久见 ../contacts/ 的测试

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const broken = (component: Component, error: string): Component => ({
  ...component,
  start() {
    throw new Error(error);
  },
});

async function start(
  components: Component[],
  change: (webState: WebState) => WebState = (it) => it,
) {
  const webState = await openWebState(':memory:', async () => []);
  cleanups.push(() => webState.close());
  const lines: string[] = [];
  const host = createComponentHost({
    components,
    logger: recordingLogger().logger,
    report: (line) => lines.push(line),
  });
  cleanups.push(() => host.stop());
  const slots = createSlots();
  host.provide('webState', change(webState));
  host.provide('fileStore', createMemoryFileStore());
  host.provide('slots', slots);
  host.provide('clock', systemClock);
  await host.settled();
  return { host, slots, lines };
}

it('读不出名单：只停用自己，头像照常', async () => {
  const { host, slots, lines } = await start([avatars, contacts], (webState) => ({
    ...webState,
    contacts: {
      ...webState.contacts,
      all() {
        throw new Error('database disk image is malformed');
      },
    },
  }));
  expect(lines).toEqual([
    '[模块：白名单外联系人与群组] 启动失败：无法读取白名单外联系人与群组（web.db）：database disk image is malformed',
  ]);
  expect(host.get('contacts')).toBeUndefined();
  expect(slots.views.contacts.current()).toBeUndefined();
  expect(host.get('avatars')).toBeDefined();
});

it('头像没有启动：照样记下来、给名单', async () => {
  const { host, slots } = await start([broken(avatars, '无法读取头像'), contacts]);
  const at = new Date().toISOString();
  host.get('contacts')!.report([{ type: 'seen', kind: 'person', id: '21', name: '小明', at }]);
  expect(slots.views.contacts.current()!.list('person', [])).toEqual([
    { kind: 'person', id: '21', name: '小明', firstAt: at, lastAt: at, gone: false },
  ]);
});
