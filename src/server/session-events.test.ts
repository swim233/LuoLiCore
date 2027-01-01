import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { defineTool, installTools, type Message, type Storage } from '../core/index.js';
import type { SessionEvent } from './session-events.js';
import type { TaskDue } from './tasks/due.js';
import {
  answer,
  fakeClock,
  finish,
  gate,
  reasoning,
  scripted,
  sleep,
  testService,
  testStorage,
  text,
  toolCall,
  waitUntil,
} from './test-kit.js';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const start = '2026-11-09T13:30:00.000Z';

/** 起一个服务，网页会话的前端换成只记下交过来的；另给出一个网页会话 */
async function setup(storage = testStorage(), model = scripted()) {
  const clock = fakeClock(start);
  const s = await testService({ model, storage, clock });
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

describe('没来得及回复就退出', () => {
  const plugin: SessionEvent = {
    event: { type: 'plugin', plugin: 'helper' },
    text: '来自插件 helper：新书到了',
    mode: 'reply',
    about: { ref: '', action: '新书到了' },
  };

  /** 起一个服务，网页会话的前端是真的；exit 照核心服务退出的先后做到会话都关了 */
  async function running(model: ReturnType<typeof scripted>, storage: Storage) {
    const clock = fakeClock(start);
    const tools = installTools([probe], {}).tools;
    const s = await testService({ model, storage, clock, tools, maxRetries: 0 });
    let exited: Promise<void> | undefined;
    const exit = (graceMs = 0) =>
      (exited ??= (async () => {
        s.sessionEvents.close();
        s.chats!.close();
        await s.sessions!.close(graceMs, 300);
        await s.sessionEvents.settled(300);
      })());
    cleanups.push(() => exit());
    return { ...s, clock, exit };
  }
  const probe = defineTool({
    name: 'probe',
    description: '一直执行下去',
    input: z.object({}),
    execute: () => new Promise<string>(() => {}),
  });
  const never = { gate: new Promise<void>(() => {}) };
  const leftIn = async (storage: Storage) =>
    (await storage.unansweredEvents()).map(({ messageId }) => messageId);

  it.each<
    [
      name: string,
      script: Parameters<typeof scripted>,
      left: boolean,
      options?: { mode?: 'decide'; ends?: true; asked?: true },
    ]
  >([
    ['请求发出了，什么都还没有', [[never]], true],
    ['还在思考', [[...reasoning('r', ['想一想']), never]], true],
    ['开始说了', [[...text('t', ['新']), never]], false],
    ['开始调用工具了', [[...toolCall('probe', {}, 'c1'), finish('tool-calls')]], false],
    ['说完了', [answer('知道了')], false, { ends: true }],
    ['回复失败了', [new Error('模型出错')], false, { ends: true }],
    ['自行决定，不说', [answer('[不回复]')], false, { mode: 'decide', ends: true }],
    ['别人引起的回复读到了，说完了', [answer('知道了')], false, { asked: true, ends: true }],
    ['别人引起的回复读到了，失败了', [new Error('模型出错')], true, { asked: true, ends: true }],
    ['别人引起的回复读到了，正在说', [[...text('t', ['你']), never]], true, { asked: true }],
  ])('退出时%s：还留不留着', async (_name, script, left, { mode, ends, asked } = {}) => {
    const storage = testStorage();
    const model = scripted(...script);
    const s = await running(model, storage);
    const id = await storage.createConversation({ platform: 'web' });
    // 别人引起的：触发没能交给前端
    if (asked) s.setWebEntrance({ deliver: () => {}, accepts: () => true });
    let speaking = false;
    s.sessions!.onReply(() => ({
      chunk: ({ type }) => void (speaking ||= type === 'text-delta' || type.startsWith('tool-')),
    }));
    await s.sessionEvents.post(id, [{ ...plugin, id: 'e1', ...(mode ? { mode } : {}) }]);
    expect(await leftIn(storage)).toEqual(['e1']);
    if (asked) {
      await s.request('/api/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ conversationId: id, text: '在吗', detached: true }),
      });
    }
    await waitUntil(() => model.doStreamCalls.length === 1);
    if (ends) await waitUntil(() => !s.chats!.busy(id));
    else if (left && !asked) await sleep(20);
    else await waitUntil(() => speaking);
    if (!ends && !left) expect(await leftIn(storage)).toEqual([]);
    await s.exit();
    expect(await leftIn(storage)).toEqual(left ? ['e1'] : []);
  });

  it('在开始说的那一段交给前端之前就划掉；划掉时写不进去的记一行日志，结束时再试一次', async () => {
    const base = testStorage();
    let failing = 1;
    const storage: Storage = {
      ...base,
      markAnswered: (...answered) =>
        failing-- > 0 ? Promise.reject(new Error('写不进去')) : base.markAnswered(...answered),
    };
    const s = await running(scripted(answer('知道', '了'), answer('又', '知道了')), storage);
    const id = await storage.createConversation({ platform: 'web' });
    const conversation = await s.sessions!.open(id);
    const round = async () => {
      const { unanswered } = { unanswered: JSON.stringify({ mode: 'reply', about: {} }) };
      await conversation.append({ event: plugin.event, text: plugin.text, unanswered });
      const reader = conversation
        .reply({ tasks: [{ id: -1, ref: '', action: '', event: 'plugin' }] })
        .getReader();
      let first: string[] | undefined;
      for (let part = await reader.read(); !part.done; part = await reader.read()) {
        if (part.value.type === 'text-delta') first ??= await leftIn(storage);
      }
      return { first: first!.length, end: (await leftIn(storage)).length };
    };
    expect(await round()).toEqual({ first: 1, end: 0 });
    expect(await round()).toEqual({ first: 0, end: 0 });
    expect(
      s.entries.filter(({ msg }) => msg === 'event.answer_failed').map(({ fields }) => fields),
    ).toEqual([{ conversationId: id, error: 'Error: 写不进去' }]);
  });

  /** 上次运行写了 events、都没来得及回复 */
  async function leftover(events: readonly SessionEvent[], platform = 'web') {
    const storage = testStorage();
    const s = await setup(storage);
    const id =
      platform === 'web' ? s.id : await storage.createConversation({ platform, title: '群' });
    if (platform !== 'web') {
      s.sessionEvents.register(platform, { deliver: () => {}, accepts: () => true });
    }
    await s.sessionEvents.post(id, events);
    s.sessionEvents.close();
    await s.sessions!.close(0);
    return { storage, id };
  }

  it('启动后合成一次触发，和当时交给前端的一样；仅记录的、来处自己记着的不在里面；这次写的不重复；她说过以后再启动，不再触发', async () => {
    const monitor: SessionEvent = {
      event: { type: 'monitor', taskId: 4, ref: 'a00004' },
      text: '监听触发',
      mode: 'decide',
      about: { ref: '#a00004', action: '看更新', platformMessageId: '77' },
    };
    const worker: SessionEvent = {
      event: { type: 'worker' },
      text: '做完了',
      mode: 'reply',
      about,
      own: true,
    };
    const { storage, id } = await leftover([missed, monitor, plugin, worker]);
    const s = await setup(storage);
    // 插件装的时候就写的：当场触发，不算上次留下的
    await s.sessionEvents.post(id, [due(1)]);
    expect(s.delivered.splice(0)).toHaveLength(1);
    await s.sessionEvents.start();
    await waitUntil(() => s.delivered.length > 0);
    await sleep(20);
    expect(s.delivered).toEqual([
      {
        conversationId: id,
        fromSeq: 2,
        toSeq: 3,
        tasks: [
          {
            id: 4,
            ref: '#a00004',
            action: '看更新',
            platformMessageId: '77',
            event: 'monitor',
            decide: true,
          },
          {
            id: expect.any(Number),
            ref: '',
            action: '新书到了',
            event: 'plugin',
            plugin: 'helper',
          },
        ],
      },
    ]);
    expect(await s.kinds(id)).toEqual(['task-missed', 'monitor', 'plugin', 'worker', 'task']);
    expect(s.entries.filter(({ msg }) => msg === 'event.resumed').map((e) => e.fields)).toEqual([
      { conversationId: id, events: 2 },
    ]);
    s.sessionEvents.close();
    await s.sessions!.close(0);

    const model = scripted(answer('知道了'));
    const next = await running(model, storage);
    await next.sessionEvents.start();
    await waitUntil(() => model.doStreamCalls.length === 1 && !next.chats!.busy(id));
    await next.exit();
    const last = await setup(storage);
    await last.sessionEvents.start();
    await sleep(20);
    expect(last.delivered).toEqual([]);
  });

  it.each<[string, string, number | undefined, (storage: Storage, id: string) => Promise<unknown>]>(
    [
      ['过了还来得及的时间', 'late', 5 * 60_000 + 1, async () => {}],
      ['正好还来得及', '', 5 * 60_000, async () => {}],
      [
        '之后清空过',
        'cleared',
        undefined,
        async (storage, id) =>
          (await storage.openConversation(id)).addSegment({
            startSeq: 2,
            startReason: 'clear',
            startedBy: { name: 'Bob' },
          } as never),
      ],
      ['前端不收了', 'not_accepted', undefined, async () => {}],
    ],
  )('启动后不再触发的划掉，记下原因：%s', async (_name, reason, lateMs, prepare) => {
    const until = new Date(Date.parse(start) + 5 * 60_000).toISOString();
    const { storage, id } = await leftover([due(1, { id: 'e1' })].map((e) => ({ ...e, until })));
    await prepare(storage, id);
    const s = await setup(storage);
    s.setWebEntrance({
      deliver: (given) => void s.delivered.push(given),
      accepts: () => reason !== 'not_accepted',
    });
    s.clock.advance(lateMs ?? 0);
    const opening = vi.spyOn(s.sessions!, 'open');
    await s.sessionEvents.start();
    await sleep(20);
    // 打开会话会补做切段、写摘要：不再触发的不为它打开
    expect(opening).toHaveBeenCalledTimes(reason ? 0 : 1);
    const skipped = s.entries.filter(({ msg }) => msg === 'event.resume_skipped');
    expect(skipped.map(({ fields }) => fields)).toEqual(
      reason ? [{ conversationId: id, messageId: 'e1', reason }] : [],
    );
    expect(s.delivered).toHaveLength(reason ? 0 : 1);
    expect(await leftIn(storage)).toEqual(reason ? [] : ['e1']);
    expect(await s.kinds(id)).toEqual(['task']);
  });

  it('启动以后、再触发之前，她已经在别的回复里说过了的，不再触发', async () => {
    const { storage, id } = await leftover([plugin]);
    const s = await setup(storage);
    await storage.markAnswered(id, 2);
    await s.sessionEvents.start();
    await sleep(20);
    expect(s.delivered).toEqual([]);
  });

  it('已经切到上一段去了：照原样另写一条再触发，旧的不再留着', async () => {
    const { storage, id } = await leftover([{ ...plugin, id: 'e1' }]);
    await (
      await storage.openConversation(id)
    ).addSegment({
      startSeq: 2,
      startReason: 'idle',
      priorSummary: '摘要',
    });
    const s = await setup(storage);
    await s.sessionEvents.start();
    await waitUntil(() => s.delivered.length > 0);
    expect(s.delivered).toMatchObject([{ fromSeq: 2, tasks: [{ event: 'plugin' }] }]);
    const [old, copy] = await s.messages(id);
    expect([copy!.metadata!.event, copy!.parts]).toEqual([old!.metadata!.event, old!.parts]);
    expect(await leftIn(storage)).toEqual([copy!.id]);
  });

  /** 很久以前留下的一条 e1：再启动时补做切段，要写摘要 */
  async function longAgo() {
    const storage = testStorage();
    const id = await storage.createConversation({ platform: 'web' });
    const store = await storage.openConversation(id);
    const message: Message = {
      id: 'e1',
      role: 'user',
      metadata: { createdAt: start, event: plugin.event },
      parts: [{ type: 'text', text: plugin.text }],
    };
    const details = JSON.stringify({ mode: 'reply', about: plugin.about });
    await store.add(message, undefined, details);
    return { storage, id };
  }

  it('停得久、要等切段的摘要写完：等的时候这个会话和别的会话的任务照常创建、照常触发，写完以后另写一条再触发', async () => {
    const { storage, id } = await longAgo();
    const { promise, open } = gate();
    const model = scripted([{ gate: promise }, ...answer('摘要')]);
    const s = await setup(storage, model);
    await s.sessionEvents.start();
    await waitUntil(() => model.doStreamCalls.length === 1);

    const tasks = s.tasks!;
    tasks.start();
    for (const conversationId of [id, s.id]) {
      const created = await tasks.create({
        conversationId,
        triggers: [{ author: { id: '1', name: '小明' }, messageId: 'm1' }],
        action: '喝水',
        kind: 'once',
        at: '2026-11-09 21:31',
      });
      expect(created.ok).toBe(true);
    }
    s.clock.advance(60_000);
    await tasks.settled();
    expect(s.delivered.map((one) => one.conversationId).sort()).toEqual([id, s.id].sort());
    expect(await leftIn(storage)).toContain('e1');

    s.delivered.length = 0;
    open();
    await waitUntil(() => s.delivered.length > 0);
    expect(s.delivered).toMatchObject([{ conversationId: id, tasks: [{ event: 'plugin' }] }]);
    expect(await s.kinds(id)).toEqual(['plugin', 'task', 'plugin']);
    expect(await leftIn(storage)).not.toContain('e1');
  });

  it.each([
    ['又切了段，照原样另写一条', 'idle', ['plugin', 'plugin']],
    ['清空过，不再触发', 'clear', ['plugin']],
  ] as const)('等到摘要写完、还没触发的时候%s', async (_name, startReason, kinds) => {
    const { storage, id } = await leftover([{ ...plugin, id: 'e1' }]);
    const s = await setup(storage);
    const { open } = s.sessions!;
    vi.spyOn(s.sessions!, 'open').mockImplementation(async (conversationId) => {
      const conversation = await open(conversationId);
      return {
        ...conversation,
        async inContext(messageId) {
          const visible = await conversation.inContext(messageId);
          await (
            await storage.openConversation(id)
          ).addSegment({ startSeq: 2, startReason, priorSummary: '摘要' } as never);
          return visible;
        },
      };
    });
    await s.sessionEvents.start();
    await waitUntil(() => s.entries.some(({ msg }) => msg.startsWith('event.resume')));
    await sleep(20);
    expect(await s.kinds(id)).toEqual(kinds);
    expect(s.delivered).toHaveLength(kinds.length - 1);
    expect(await leftIn(storage)).not.toContain('e1');
  });

  it('等摘要的时候正常退出，另一次触发的回复在宽限期里说完：它看得到旧的那条，或者那条留到下次，正好一次', async () => {
    const { storage, id } = await longAgo();
    const { promise, open } = gate();
    const model = scripted([{ gate: promise }, ...answer('摘要')], answer('该喝水了'));
    const s = await running(model, storage);
    await s.sessionEvents.start();
    await waitUntil(() => model.doStreamCalls.length === 1);
    await s.sessionEvents.post(id, [due(1)]);
    const exited = s.exit(5000);
    await sleep(20);
    open();
    await exited;

    const messages = await (await storage.openConversation(id)).list();
    expect(messages.filter(({ role }) => role === 'assistant')).toHaveLength(1);
    // 摘要里提到的不算：看这次请求里有没有那条事件
    const seen = JSON.stringify(model.doStreamCalls[1]!.prompt).includes(plugin.text);
    expect(Number(seen) + (await leftIn(storage)).length).toBe(1);
  });

  /** 网页会话里留着 e1，再触发时要等摘要：open 以后才写完，把 e1 切到上一段去 */
  async function waitingSummary() {
    const { storage, id } = await leftover([{ ...plugin, id: 'e1' }]);
    const s = await setup(storage);
    const { promise, open } = gate();
    const waiting = vi.fn();
    const conversation = await s.sessions!.open(id);
    vi.spyOn(s.sessions!, 'open').mockResolvedValue({
      ...conversation,
      async inContext() {
        waiting();
        await promise;
        await (
          await storage.openConversation(id)
        ).addSegment({ startSeq: 2, startReason: 'idle', priorSummary: '摘要' });
        return false;
      },
    });
    await s.sessionEvents.start();
    await waitUntil(() => waiting.mock.calls.length > 0);
    return { ...s, storage, id, waiting, open };
  }

  it('退出时等摘要的也等它做完：照样另写一条留到下次，不再触发；到上限才写完的什么都不写', async () => {
    const s = await waitingSummary();
    s.sessionEvents.close();
    const settled = s.sessionEvents.settled(5000);
    s.open();
    await settled;
    expect(await s.kinds(s.id)).toEqual(['plugin', 'plugin']);
    expect(await leftIn(s.storage)).toEqual([(await s.messages(s.id))[1]!.id]);
    expect(s.delivered).toEqual([]);

    const late = await waitingSummary();
    late.sessionEvents.close();
    await late.sessionEvents.settled(10);
    late.open();
    await sleep(30);
    expect(await late.kinds(late.id)).toEqual(['plugin']);
    expect(await leftIn(late.storage)).toEqual(['e1']);
    expect(late.delivered).toEqual([]);
    expect(late.entries.filter(({ msg }) => msg === 'event.resume_failed')).toEqual([]);
  });

  it('等摘要的时候前端撤掉又登记、别的平台也来登记：同一批只触发一次', async () => {
    const s = await waitingSummary();
    s.sessionEvents.register('matrix', { deliver: () => {}, accepts: () => true });
    s.setWebEntrance({ deliver: (given) => void s.delivered.push(given), accepts: () => true });
    await sleep(20);
    s.open();
    await waitUntil(() => s.delivered.length > 0);
    await sleep(20);
    expect(s.delivered).toHaveLength(1);
    expect(s.waiting).toHaveBeenCalledTimes(1);
    expect(await s.kinds(s.id)).toEqual(['plugin', 'plugin']);
  });

  it('前端还没连上的等它连上再触发；这次运行里没有前端的一直留着', async () => {
    const { storage, id } = await leftover([{ ...plugin, id: 'e1' }], 'telegram');
    const without = await setup(storage);
    await without.sessionEvents.start();
    await sleep(20);
    expect(await leftIn(storage)).toEqual(['e1']);

    const s = await setup(storage);
    s.sessionEvents.expect('telegram');
    await s.sessionEvents.start();
    await sleep(20);
    const deliver = vi.fn();
    s.sessionEvents.register('telegram', { deliver, accepts: () => true });
    await waitUntil(() => deliver.mock.calls.length > 0);
    await sleep(20);
    expect(deliver.mock.calls).toMatchObject([[{ conversationId: id, fromSeq: 1 }]]);
  });

  it('退出时不再写新的，正在写的等它写完；到上限还没写进去的不再写', async () => {
    const s = await setup();
    const other = await s.storage.createConversation({ platform: 'web' });
    const [quick, slow] = [gate(), gate()];
    s.setWebEntrance({
      deliver: () => {},
      accepts: (id) => (id === s.id ? quick : slow).promise.then(() => true),
    });
    const first = s.sessionEvents.post(s.id, [due(1)]);
    const second = s.sessionEvents.post(s.id, [due(2)]);
    const stuck = s.sessionEvents.post(other, [due(3)]);
    await sleep(5);
    s.sessionEvents.close();
    const settled = s.sessionEvents.settled(50);
    quick.open();
    expect(await first).toMatchObject({ outcome: 'delivered' });
    const refused = [{ error: 'Error: 核心服务正在退出，不再写入事件' }];
    expect(await second).toEqual({ outcome: 'failed', events: refused });
    await settled;
    slow.open();
    expect(await stuck).toEqual({ outcome: 'failed', events: refused });
    expect(await s.kinds(other)).toEqual([]);
  });
});
