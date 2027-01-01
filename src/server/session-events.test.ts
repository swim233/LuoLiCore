import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../core/index.js';
import type { SessionEvent } from './session-events.js';
import type { TaskDue } from './tasks/due.js';
import { fakeClock, gate, scripted, testService, testStorage } from './test-kit.js';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const start = '2026-11-09T13:30:00.000Z';

/** 起一个服务，网页会话的前端换成只记下交过来的；另给出一个网页会话 */
async function setup(storage = testStorage()) {
  const clock = fakeClock(start);
  const s = await testService({ model: scripted(), storage, clock });
  cleanups.push(() => s.sessions!.close(0));
  const delivered: TaskDue[] = [];
  s.setWebEntrance({ deliver: (due) => void delivered.push(due), accepts: () => true });
  const id = await storage.createConversation({ platform: 'web' });
  const messages = async (conversationId = id): Promise<Message[]> =>
    (await storage.openConversation(conversationId)).list();
  const kinds = async (conversationId = id) =>
    (await messages(conversationId)).map(({ metadata }) => metadata?.event?.type);
  return { ...s, clock, delivered, id, messages, kinds };
}

const about = { ref: '#a00001', action: '喝水' };
/** 任务 taskId 到点的事件 */
const due = (taskId: number, more: { id?: string; onWritten?: () => void } = {}): SessionEvent => ({
  event: { type: 'task', taskId, ref: 'a00001' },
  text: '任务触发',
  mode: 'reply',
  about,
  ...more,
});
const missed: SessionEvent = {
  event: { type: 'task-missed', taskId: 9, ref: 'a00009' },
  text: '任务超时',
  mode: 'record',
};

describe('前端的登记', () => {
  it('一个平台只有一份：再登记抛错；撤掉以后可以重新登记，再撤一次不影响新的', async () => {
    const { sessionEvents, storage } = await setup();
    const entrance = () => ({ deliver: () => {}, accepts: () => true });
    const undo = sessionEvents.register('telegram', entrance());
    expect(() => sessionEvents.register('telegram', entrance())).toThrow(
      'telegram 平台的到点入口已登记，不可重复登记',
    );
    undo();
    const id = await storage.createConversation({ platform: 'telegram' });
    expect(await sessionEvents.state(id)).toBe('unreachable');
    sessionEvents.register('telegram', entrance());
    undo();
    expect(await sessionEvents.state(id)).toBe('ready');
  });

  it('说过会有、还没登记的在等；登记好了告诉听着的各处，没说过会有的不告诉；能查到那一刻在不在等', async () => {
    const { sessionEvents, storage, clock } = await setup();
    const told = vi.fn();
    const other = vi.fn();
    sessionEvents.onReady(told);
    const unlisten = sessionEvents.onReady(other);
    sessionEvents.expect('telegram');
    const id = await storage.createConversation({ platform: 'telegram' });
    expect(await sessionEvents.state(id)).toBe('waiting');
    expect(sessionEvents.expecting()).toBe(true);
    clock.advance(60_000);
    unlisten();
    sessionEvents.register('telegram', { deliver: () => {}, accepts: () => true });
    sessionEvents.register('matrix', { deliver: () => {}, accepts: () => true });
    expect(told).toHaveBeenCalledTimes(1);
    expect(other).not.toHaveBeenCalled();
    expect(await sessionEvents.state(id)).toBe('ready');
    expect(sessionEvents.expecting()).toBe(false);

    const absentAt = (ms: number) => sessionEvents.absentAt(id, new Date(Date.parse(start) + ms));
    expect(await Promise.all([-1, 0, 60_000, 60_001].map(absentAt))).toEqual([
      false,
      true,
      true,
      false,
    ]);
  });
});

describe('写进会话', () => {
  it('几条照先后各写各的，写好的先告诉来处，合成一次触发；仅记录的不在触发里；不是任务的 id 是负数，各不相同', async () => {
    const s = await setup();
    const steps: string[] = [];
    s.setWebEntrance({
      deliver: (given) => {
        steps.push('触发');
        s.delivered.push(given);
      },
      accepts: () => true,
    });
    const posted = await s.sessionEvents.post(s.id, [
      { ...missed, onWritten: () => void steps.push('超时的写好了') },
      due(3, { onWritten: () => void steps.push('到点的写好了') }),
      {
        event: { type: 'plugin', plugin: 'helper' },
        text: '来自插件 helper：新书到了',
        mode: 'reply',
        about: { ref: '', action: '新书到了' },
      },
      {
        event: { type: 'monitor', taskId: 4, ref: 'a00004' },
        text: '监听触发',
        mode: 'decide',
        about: { ref: '#a00004', action: '看更新', platformMessageId: '77' },
      },
      { event: { type: 'worker' }, text: '做完了', mode: 'reply', about },
    ]);
    expect(posted).toEqual({
      outcome: 'delivered',
      events: [1, 2, 3, 4, 5].map((seq) => ({ seq })),
    });
    expect(await s.kinds()).toEqual(['task-missed', 'task', 'plugin', 'monitor', 'worker']);
    expect(steps).toEqual(['超时的写好了', '到点的写好了', '触发']);
    const [{ tasks, ...where }] = s.delivered as [TaskDue];
    expect(where).toEqual({ conversationId: s.id, fromSeq: 2, toSeq: 5 });
    expect(tasks).toEqual([
      { id: 3, ...about },
      { id: expect.any(Number), ref: '', action: '新书到了', event: 'plugin', plugin: 'helper' },
      {
        id: 4,
        ref: '#a00004',
        action: '看更新',
        platformMessageId: '77',
        event: 'monitor',
        decide: true,
      },
      { id: expect.any(Number), ...about, event: 'worker' },
    ]);
    const others = [tasks[1]!.id, tasks[3]!.id];
    expect(others.every((id) => id < 0)).toBe(true);
    expect(new Set(others).size).toBe(2);
  });

  it('前端不收、没有这个会话的一条都不写；没有前端、还没连上的只写仅记录的', async () => {
    const s = await setup();
    const { sessionEvents, storage } = s;
    s.setWebEntrance({ deliver: (given) => void s.delivered.push(given), accepts: () => false });
    const nothing = (outcome: string) => ({ outcome, events: [] });
    expect(await sessionEvents.post(s.id, [missed, due(1)])).toEqual(nothing('refused'));
    expect(await sessionEvents.post(s.id, [missed])).toEqual(nothing('refused'));
    expect(await sessionEvents.post('nosuch', [missed])).toEqual(nothing('refused'));
    expect(await s.kinds()).toEqual([]);

    const cli = await storage.createConversation({ platform: 'cli' });
    expect(await sessionEvents.post(cli, [missed, due(1)])).toEqual(nothing('unreachable'));
    sessionEvents.expect('telegram');
    const telegram = await storage.createConversation({ platform: 'telegram' });
    expect(await sessionEvents.post(telegram, [missed, due(1)])).toEqual(nothing('waiting'));
    for (const id of [cli, telegram]) {
      expect(await s.kinds(id)).toEqual([]);
      expect(await sessionEvents.post(id, [missed])).toMatchObject({ outcome: 'delivered' });
      expect(await s.kinds(id)).toEqual(['task-missed']);
    }
    expect(s.delivered).toEqual([]);
  });

  it('问不了收不收时照收；触发出错只记日志，写进去的不受影响', async () => {
    const s = await setup();
    s.setWebEntrance({
      deliver: () => Promise.reject(new Error('触发不了')),
      accepts: () => Promise.reject(new Error('问不了')),
    });
    expect(await s.sessionEvents.post(s.id, [due(1)])).toEqual({
      outcome: 'delivered',
      events: [{ seq: 1 }],
    });
    expect(
      s.entries.filter(({ level }) => level === 'error').map(({ msg, fields }) => [msg, fields]),
    ).toEqual([
      ['task.accepts_failed', { conversationId: s.id, error: 'Error: 问不了' }],
      ['task.deliver_failed', { conversationId: s.id, platform: 'web', error: 'Error: 触发不了' }],
    ]);
  });

  it('一条没写进去：别的照写、照样触发，没写进去的不告诉来处；全都没写进去的不触发', async () => {
    const base = testStorage();
    let failing: (text: string) => boolean = () => false;
    const s = await setup({
      ...base,
      async openConversation(id) {
        const store = await base.openConversation(id);
        return {
          ...store,
          add: (message, ...rest) => {
            const [part] = message.parts;
            return failing(part?.type === 'text' ? part.text : '')
              ? Promise.reject(new Error('写不进去'))
              : store.add(message, ...rest);
          },
        };
      },
    });
    const told: number[] = [];
    const told1 = due(1, { onWritten: () => void told.push(1) });
    const told2 = due(2, { onWritten: () => void told.push(2) });
    failing = (text) => text === '第一条';
    const partly = await s.sessionEvents.post(s.id, [{ ...told1, text: '第一条' }, told2]);
    expect(partly.outcome).toBe('delivered');
    expect(partly.events).toEqual([{ error: 'Error: 写不进去' }, { seq: expect.any(Number) }]);
    expect(told).toEqual([2]);
    expect(s.delivered.map(({ tasks }) => tasks.map(({ id }) => id))).toEqual([[2]]);

    failing = () => true;
    expect(await s.sessionEvents.post(s.id, [told1, told2])).toMatchObject({ outcome: 'failed' });
    expect(told).toEqual([2]);
    expect(s.delivered).toHaveLength(1);
  });

  it('给了 id、已经写过的不写第二遍，也不再触发，照样告诉来处；来处自己记着说过没有的再触发一次', async () => {
    const s = await setup();
    const told = vi.fn();
    const event = due(1, { id: 'task-1', onWritten: told });
    const again = { outcome: 'delivered', events: [{ seq: 1 }] };
    await s.sessionEvents.post(s.id, [event]);
    expect(await s.sessionEvents.post(s.id, [event])).toEqual(again);
    expect(told).toHaveBeenCalledTimes(2);
    expect(s.delivered).toHaveLength(1);

    expect(await s.sessionEvents.post(s.id, [{ ...event, own: true }])).toEqual(again);
    expect((await s.messages()).map(({ id }) => id)).toEqual(['task-1']);
    expect(s.delivered).toHaveLength(2);
  });

  it('同一个会话的一个一个来，别的会话不等', async () => {
    const s = await setup();
    const other = await s.storage.createConversation({ platform: 'web' });
    const { promise, open } = gate();
    s.setWebEntrance({
      deliver: (given) => void s.delivered.push(given),
      accepts: (id) => (id === s.id ? promise.then(() => true) : true),
    });
    const done: string[] = [];
    const first = s.sessionEvents.post(s.id, [due(1)]).then(() => done.push('先来的'));
    const second = s.sessionEvents.post(s.id, [due(2)]).then(() => done.push('后来的'));
    await s.sessionEvents.post(other, [due(3)]);
    expect(done).toEqual([]);
    open();
    await Promise.all([first, second]);
    expect(done).toEqual(['先来的', '后来的']);
    expect(s.delivered.map(({ tasks }) => tasks[0]!.id)).toEqual([3, 1, 2]);
  });
});
