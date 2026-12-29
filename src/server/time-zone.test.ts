import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { NewTask, Task } from '../core/index.js';
import { parseSetting } from './settings/test-model.js';
import {
  fakeClock,
  openPanel,
  testConfig,
  testService,
  waitUntil,
  type StreamPart,
} from './test-kit.js';
import { createTimeZoneControl, serverTimeZone, timeZoneName } from './time-zone.js';
import type { SettingsResponse, TaskRow, TodaySummary } from './types.js';

// 核心服务的时区（ADR-0034）：设置项 LUOLI_TIMEZONE 的校验，启动时记下的系统时区和清空时的恢复，改了以后周期任务按
// 新时区重算、一次性任务和截止日期不动、今天的汇总和任务重推、发给模型的时间跟着变。浏览器渲染的时区见 plugins/fetch
// 的测试，定时合并、历史检索见各自的测试。
// 每条用例自己设进程的时区（Asia/Shanghai 起），用完恢复：别的用例不受影响

let originalTz: string | undefined;
const dirs: string[] = [];
const cleanups: Array<() => Promise<unknown> | unknown> = [];
beforeEach(() => {
  originalTz = process.env.TZ;
  process.env.TZ = 'Asia/Shanghai';
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
});

const minute = 60_000;
const hour = 60 * minute;

describe('设置项的校验', () => {
  it('Intl 认的时区都收；认不出的、UTC 偏移量是「时区无效」', () => {
    for (const text of ['Asia/Singapore', 'asia/tokyo', 'UTC', 'US/Eastern', 'Asia/Kolkata']) {
      expect([text, parseSetting('LUOLI_TIMEZONE', text).ok]).toEqual([text, true]);
    }
    for (const text of ['Mars/Olympus', 'Asia/Singapore/x', '+08:00', '-0500', 'GMT+8']) {
      expect([text, parseSetting('LUOLI_TIMEZONE', text)]).toEqual([
        text,
        { ok: false, problem: { code: 'timezone' } },
      ]);
    }
  });

  it.skipIf(!('Temporal' in globalThis))(
    '照写的名字存，只把大小写改对：别名、旧名不换成 Intl 给的名字（Asia/Kolkata 不变成 Asia/Calcutta）',
    () => {
      for (const [text, value] of [
        ['Asia/Singapore', 'Asia/Singapore'],
        ['asia/tokyo', 'Asia/Tokyo'],
        ['Asia/Kolkata', 'Asia/Kolkata'],
        ['asia/kolkata', 'Asia/Kolkata'],
        ['Asia/Calcutta', 'Asia/Calcutta'],
        ['Europe/Kyiv', 'Europe/Kyiv'],
        ['Asia/Ho_Chi_Minh', 'Asia/Ho_Chi_Minh'],
        ['US/Eastern', 'US/Eastern'],
        ['us/eastern', 'US/Eastern'],
        ['utc', 'UTC'],
        ['etc/gmt+8', 'Etc/GMT+8'],
      ] as const) {
        expect([text, parseSetting('LUOLI_TIMEZONE', text)]).toEqual([text, { ok: true, value }]);
      }
    },
  );

  it('存的写法设进进程的时区以后，Date 本地方法和 Intl 都跟着；此刻的时区名字照存的写（小写的原样设进去会退回 UTC）', () => {
    const at = new Date('2026-01-15T00:00:00.000Z');
    for (const [text, hours] of [
      ['asia/tokyo', 9],
      ['asia/kolkata', 5],
      ['US/Eastern', 19],
      ['Etc/GMT+8', 16],
    ] as const) {
      process.env.TZ = timeZoneName(text)!;
      expect([text, at.getHours()]).toEqual([text, hours]);
      const intlHour = new Intl.DateTimeFormat('en', { hour: 'numeric', hourCycle: 'h23' });
      expect([text, Number(intlHour.format(at))]).toEqual([text, hours]);
      expect(serverTimeZone()).toBe(timeZoneName(text));
    }
    process.env.TZ = 'asia/tokyo';
    expect(at.getHours()).toBe(0);
  });
});

describe('系统时区和恢复', () => {
  it('启动时环境里没有 TZ：系统时区是本机的；设了再清空时删掉 TZ，回到本机的', () => {
    delete process.env.TZ;
    const local = serverTimeZone();
    const control = createTimeZoneControl();
    expect(control.system).toBe(local);

    expect(control.apply('Asia/Tokyo')).toEqual({ from: local, to: 'Asia/Tokyo' });
    expect(process.env.TZ).toBe('Asia/Tokyo');
    expect(new Date('2026-01-15T00:00:00.000Z').getHours()).toBe(9);

    expect(control.apply(undefined)).toEqual({ from: 'Asia/Tokyo', to: local });
    expect('TZ' in process.env).toBe(false);
  });
});

// ─── 经核心服务的接口改时区 ─────────────────────────────────────────────

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};

/** 每次都回「好」的模型 */
function replier(): MockLanguageModelV4 {
  const chunks: StreamPart[] = [
    { type: 'text-start', id: 't' },
    { type: 'text-delta', id: 't', delta: '好' },
    { type: 'text-end', id: 't' },
    { type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage },
  ];
  return new MockLanguageModelV4({
    doStream: async () => ({ stream: simulateReadableStream({ chunks }) }),
  });
}

/** 一次请求里全部文字（各条消息的文字部分连起来） */
function promptText(prompt: MockLanguageModelV4['doStreamCalls'][number]['prompt']): string {
  return prompt
    .flatMap((message) =>
      typeof message.content === 'string'
        ? [message.content]
        : message.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])),
    )
    .join('\n');
}

/**
 * 装一套：设置文件在临时目录里（file 给了时先写进去），进程此刻的时区（一般是上海）在建服务时记作系统时区，设置里有
 * 时区时照服务的做法设上；模型每次回「好」，任务的定时器用假时钟（2026-11-09 13:30 UTC，上海 21:30 周一），数据统计、
 * 任务的说法跟着进程的时区（照服务）。连着一个面板
 */
async function setup({ file }: { file?: Record<string, string> } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'luoli-tz-'));
  dirs.push(dir);
  const parsed = testConfig({ dir, file, systemUser: 'tzuser' });
  const clock = fakeClock('2026-11-09T13:30:00.000Z');
  const model = replier();
  const service = await testService({
    model,
    clock,
    now: () => clock.now(),
    timeZone: serverTimeZone,
    settings: { current: parsed.settings },
  });
  const events = (await openPanel(service.request, (cleanup) => cleanups.push(cleanup))).of;
  const tasks = service.tasks!;
  const patch = async (values: Record<string, unknown>) => {
    const response = await service.request('/api/settings', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ values }),
    });
    expect(response.status).toBe(200);
    // 任务服务那一串里的重算、之后推的事件都做完
    await tasks.settled();
    await service.relay.settled();
  };
  const conversationId = await service.observed.createConversation({ platform: 'web' });
  const createTask = (task: Omit<NewTask, 'conversationId' | 'source'>) =>
    service.storage.createTask({
      conversationId,
      source: { author: { name: 'Alice' }, messageId: 'm-1' },
      ...task,
    });
  const task = async (id: number) => (await service.storage.getTask(id))!;
  const logs = (msg: string) => service.entries.filter((entry) => entry.msg === msg);
  return { service, clock, model, events, tasks, patch, conversationId, createTask, task, logs };
}

/** 一个会话里 task 事件的条数 */
async function dueEvents(
  service: Awaited<ReturnType<typeof setup>>['service'],
  conversationId: string,
): Promise<number> {
  const entries = await (await service.storage.openConversation(conversationId)).entries();
  return entries.filter(({ message }) => message.metadata?.event?.type === 'task').length;
}

describe('改了时区以后', () => {
  it('周期任务按新时区的钟点重算下次触发，晚于截止的算完成；一次性任务、截止日期不动；推今天的汇总和每个任务；日志记一行', async () => {
    const s = await setup();
    // 上海：每天 08:00（下次 11-10 08:00）；每周一 08:00、到 12-31 为止（下次 11-16）；一次性 11-10 09:00；
    // 每天 22:00、到 11-09 为止（下次 11-09 22:00）
    const daily = await s.createTask({
      action: '喝水',
      schedule: { kind: 'daily', time: '08:00' },
      nextDueAt: '2026-11-10T00:00:00.000Z',
    });
    const weekly = await s.createTask({
      action: '周报',
      schedule: { kind: 'weekly', time: '08:00', weekday: 1, until: '2026-12-31T15:59:59.999Z' },
      nextDueAt: '2026-11-16T00:00:00.000Z',
    });
    const once = await s.createTask({
      action: '开会',
      schedule: { kind: 'once', at: '2026-11-10T01:00:00.000Z' },
      nextDueAt: '2026-11-10T01:00:00.000Z',
    });
    const ending = await s.createTask({
      action: '关灯',
      schedule: { kind: 'daily', time: '22:00', until: '2026-11-09T15:59:59.999Z' },
      nextDueAt: '2026-11-09T14:00:00.000Z',
    });
    s.tasks.start();
    await s.tasks.settled();

    await s.patch({ LUOLI_TIMEZONE: ' Asia/Tokyo ' });

    expect(process.env.TZ).toBe('Asia/Tokyo');
    // 东京此刻是 11-09 22:30：每天 08:00 的下次是东京 11-10 08:00，早一个小时
    expect((await s.task(daily.id)).nextDueAt).toBe('2026-11-09T23:00:00.000Z');
    expect((await s.task(weekly.id)).nextDueAt).toBe('2026-11-15T23:00:00.000Z');
    expect((await s.task(weekly.id)).schedule).toEqual(weekly.schedule);
    expect(await s.task(once.id)).toEqual(once);
    // 东京的 22:00 今天已过，下一次在 11-10，晚于截止：完成
    expect(await s.task(ending.id)).toMatchObject({
      status: 'done',
      endedAt: '2026-11-09T13:30:00.000Z',
    });
    expect((await s.task(ending.id)).nextDueAt).toBeUndefined();
    expect(s.logs('time_zone.changed').map((entry) => entry.fields)).toEqual([
      { from: 'Asia/Shanghai', to: 'Asia/Tokyo' },
    ]);

    // 面板：今天的汇总换成东京的；每个任务都推了一次，截止日期的说法跟着变（上海的 12-31 23:59 是东京的 01-01）
    await waitUntil(
      () =>
        s.events('today').length > 0 &&
        new Set(s.events<TaskRow>('task').map((row) => row.id)).size === 4,
    );
    expect(s.events<TodaySummary>('today').at(-1)).toMatchObject({
      timeZone: 'Asia/Tokyo',
      date: '2026-11-09',
    });
    const rows = new Map(s.events<TaskRow>('task').map((row) => [row.id, row]));
    expect([...rows.keys()].sort()).toEqual([daily.id, weekly.id, once.id, ending.id].sort());
    expect(rows.get(daily.id)).toMatchObject({ nextDueAt: '2026-11-09T23:00:00.000Z' });
    expect(rows.get(weekly.id)?.scheduleText).toBe('每周一 08:00，到 2027-01-01 为止');
    expect(rows.get(ending.id)?.status).toBe('done');
    const today = (await (await s.service.request('/api/today')).json()) as TodaySummary;
    expect(today.timeZone).toBe('Asia/Tokyo');

    // 定时器跟着重排：东京 08:00 到点一次
    s.clock.advance(9.5 * hour);
    await s.tasks.settled();
    await waitUntil(() => s.model.doStreamCalls.length === 1);
    expect(await dueEvents(s.service, s.conversationId)).toBe(1);
    expect((await s.task(daily.id)).nextDueAt).toBe('2026-11-10T23:00:00.000Z');
  });

  it('清空（恢复）时回到系统时区：周期任务再按它重算；GET 给出系统时区的名字，这一项没有值', async () => {
    const s = await setup();
    const daily = await s.createTask({
      action: '喝水',
      schedule: { kind: 'daily', time: '08:00' },
      nextDueAt: '2026-11-10T00:00:00.000Z',
    });
    s.tasks.start();
    await s.patch({ LUOLI_TIMEZONE: 'Asia/Tokyo' });
    expect((await s.task(daily.id)).nextDueAt).toBe('2026-11-09T23:00:00.000Z');

    await s.patch({ LUOLI_TIMEZONE: null });

    expect(process.env.TZ).toBe('Asia/Shanghai');
    expect((await s.task(daily.id)).nextDueAt).toBe('2026-11-10T00:00:00.000Z');
    const settings = (await (await s.service.request('/api/settings')).json()) as SettingsResponse;
    expect(settings.systemTimeZone).toBe('Asia/Shanghai');
    const item = settings.items.find((entry) => entry.name === 'LUOLI_TIMEZONE');
    expect(item).toMatchObject({ group: 'general', kind: 'text', source: 'default' });
    expect(item && 'value' in item && item.value).toBeFalsy();
    expect(s.logs('time_zone.changed').map((entry) => entry.fields)).toEqual([
      { from: 'Asia/Shanghai', to: 'Asia/Tokyo' },
      { from: 'Asia/Tokyo', to: 'Asia/Shanghai' },
    ]);
  });

  it('发给模型的时间按新时区：之后的请求里旧消息、新消息的 time 都是新时区的钟点', async () => {
    const s = await setup();
    const send = async (text: string, conversationId?: string) => {
      const response = await s.service.request('/api/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text, ...(conversationId ? { conversationId } : {}) }),
      });
      expect(response.status).toBe(200);
      await response.text();
      return response.headers.get('x-conversation-id')!;
    };
    const id = await send('第一句');
    await s.patch({ LUOLI_TIMEZONE: 'Asia/Tokyo' });
    await send('第二句', id);

    const entries = await (await s.service.storage.openConversation(id)).entries();
    const userTimes = entries
      .filter(({ message }) => message.role === 'user')
      .map(({ message }) => new Date(message.metadata!.createdAt!));
    /** 照给定的时区写成 time 属性的样子（2026-11-09 21:30 周一） */
    const timeIn = (at: Date, timeZone: string) => {
      const clock = new Intl.DateTimeFormat('sv-SE', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).format(at);
      const weekday = new Intl.DateTimeFormat('zh-CN', { timeZone, weekday: 'short' }).format(at);
      return `time="${clock} ${weekday}"`;
    };
    const [first, second] = s.model.doStreamCalls.map((call) => promptText(call.prompt));
    expect(first).toContain(timeIn(userTimes[0]!, 'Asia/Shanghai'));
    expect(second).toContain(timeIn(userTimes[0]!, 'Asia/Tokyo'));
    expect(second).toContain(timeIn(userTimes[1]!, 'Asia/Tokyo'));
    expect(second).not.toContain(timeIn(userTimes[0]!, 'Asia/Shanghai'));
  });
});

describe('启动时', () => {
  /** 上一次运行（上海）存下的：每天 08:00（下次 11-10）、每周一 08:00 到 12-31 为止（下次 11-16）、一次性 11-10 09:00 */
  async function previousRun(s: Awaited<ReturnType<typeof setup>>): Promise<Task[]> {
    return [
      await s.createTask({
        action: '喝水',
        schedule: { kind: 'daily', time: '08:00' },
        nextDueAt: '2026-11-10T00:00:00.000Z',
      }),
      await s.createTask({
        action: '周报',
        schedule: { kind: 'weekly', time: '08:00', weekday: 1, until: '2026-12-31T15:59:59.999Z' },
        nextDueAt: '2026-11-16T00:00:00.000Z',
      }),
      await s.createTask({
        action: '开会',
        schedule: { kind: 'once', at: '2026-11-10T01:00:00.000Z' },
        nextDueAt: '2026-11-10T01:00:00.000Z',
      }),
    ];
  }

  it('时区和上次运行时一样：开始时重算一遍，任务一个都不改，不记日志', async () => {
    const s = await setup();
    const tasks = await previousRun(s);

    s.tasks.start();
    await s.tasks.settled();

    for (const task of tasks) expect(await s.task(task.id)).toEqual(task);
    expect(s.logs('task.rezoned')).toEqual([]);
  });

  it('停机时设置文件里改成了东京：开始时周期任务按东京的钟点重算，一次性的不动；不推今天的汇总、不重推别的任务，不记改时区的那一行', async () => {
    const s = await setup({ file: { LUOLI_TIMEZONE: 'Asia/Tokyo' } });
    expect(serverTimeZone()).toBe('Asia/Tokyo');
    const [daily, weekly, once] = await previousRun(s);

    s.tasks.start();
    await s.tasks.settled();

    expect((await s.task(daily!.id)).nextDueAt).toBe('2026-11-09T23:00:00.000Z');
    expect((await s.task(weekly!.id)).nextDueAt).toBe('2026-11-15T23:00:00.000Z');
    expect((await s.task(weekly!.id)).schedule).toEqual(weekly!.schedule);
    expect(await s.task(once!.id)).toEqual(once);
    expect(s.logs('task.rezoned').map((entry) => entry.fields)).toEqual(
      [daily!, weekly!].map((task) => ({
        taskId: task.id,
        conversationId: s.conversationId,
        reason: 'startup',
        done: false,
      })),
    );
    expect(s.logs('time_zone.changed')).toEqual([]);
    // 改了的两个照常经存储推 task 事件；没有今天的汇总，没改的一次性任务也不推
    await s.service.relay.settled();
    await waitUntil(() => s.events('task').length === 2);
    expect(s.events<TaskRow>('task').map((row) => row.id)).toEqual([daily!.id, weekly!.id]);
    expect(s.events('today')).toEqual([]);

    // 定时器照东京的钟点：东京 08:00 到点一次
    s.clock.advance(9.5 * hour);
    await s.tasks.settled();
    await waitUntil(() => s.model.doStreamCalls.length === 1);
    expect(await dueEvents(s.service, s.conversationId)).toBe(1);
  });
});
