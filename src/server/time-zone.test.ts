import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { NewTask, Task } from '../core/index.js';
import { parseServerConfig } from './config.js';
import { parseSetting } from './settings/definitions.js';
import { readSettingsFile } from './settings/file.js';
import { fakeClock, testService } from './test-kit.js';
import { createTimeZoneControl, serverTimeZone, timeZoneName } from './time-zone.js';
import type { SettingsResponse, TaskRow, TodaySummary } from './types.js';

// 核心服务的时区（ADR-0034）：设置项 LUOLI_TIMEZONE 的校验，启动时记下的系统时区和清空时的恢复，改了以后周期任务按
// 新时区重算、一次性任务和截止日期不动、今日概况和任务重推、发给模型的时间跟着变，改时区和到点同时发生时不重复、
// 不漏。浏览器渲染的时区见 plugins/fetch 的测试，定时合并、历史检索见各自的测试。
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
      expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBeDefined();
      expect(serverTimeZone()).toBe(timeZoneName(text));
    }
    process.env.TZ = 'asia/tokyo';
    expect(at.getHours()).toBe(0);
  });

  it('启动时：环境变量、设置文件里写的照同一套校验，去掉首尾空白，空的算未填写；不合规的报「时区无效」', () => {
    const dir = mkdtempSync(join(tmpdir(), 'luoli-tz-start-'));
    dirs.push(dir);
    const parse = (env: Record<string, string>, file?: Record<string, string>) => {
      const path = join(dir, `settings-${Math.random()}.json`);
      if (file) writeFileSync(path, JSON.stringify(file));
      return parseServerConfig(
        {
          LUOLI_BASE_URL: 'https://api.example.com/v1',
          LUOLI_MODEL: 'some-model',
          LUOLI_SETTINGS_FILE: path,
          ...env,
        },
        { systemUser: () => 'tzuser', file: readSettingsFile(path) },
      );
    };
    const valueOf = (parsed: ReturnType<typeof parse>) =>
      parsed.ok ? parsed.settings.values().LUOLI_TIMEZONE : parsed.error;

    expect(valueOf(parse({ LUOLI_TIMEZONE: '  asia/tokyo  ' }))).toBe('Asia/Tokyo');
    expect(valueOf(parse({ LUOLI_TIMEZONE: '   ' }))).toBeUndefined();
    expect(valueOf(parse({}))).toBeUndefined();
    expect(valueOf(parse({ LUOLI_TIMEZONE: 'Asia/Tokyo' }, { LUOLI_TIMEZONE: 'UTC' }))).toBe('UTC');
    const bad = parse({ LUOLI_TIMEZONE: 'Mars/Olympus' });
    expect(bad.ok).toBe(false);
    expect(!bad.ok && bad.error).toContain('LUOLI_TIMEZONE 时区无效');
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

  it('启动时环境里有 TZ：系统时区就是它；清空时设回它', () => {
    process.env.TZ = 'America/New_York';
    const control = createTimeZoneControl();
    expect(control.system).toBe('America/New_York');

    control.apply('Asia/Tokyo');
    expect(serverTimeZone()).toBe('Asia/Tokyo');
    expect(control.apply(undefined)).toEqual({ from: 'Asia/Tokyo', to: 'America/New_York' });
    expect(process.env.TZ).toBe('America/New_York');
    expect(new Date('2026-01-15T00:00:00.000Z').getHours()).toBe(19);
  });

  it('启动时环境里的 TZ 写得认不出（大小写不对、没有这个时区）：进程按 UTC 走，此刻的时区是 UTC，今日概况带上它；系统时区照环境里的原样', async () => {
    for (const text of ['asia/singapore', 'Foo/Bar']) {
      process.env.TZ = text;
      expect([text, new Date('2026-01-15T00:00:00.000Z').getHours()]).toEqual([text, 0]);
      expect([text, serverTimeZone()]).toEqual([text, 'UTC']);
      expect([text, createTimeZoneControl().system]).toEqual([text, text]);
    }

    process.env.TZ = 'asia/singapore';
    const s = await setup();
    const today = (await (await s.service.request('/api/today')).json()) as TodaySummary;
    expect(today.timeZone).toBe('UTC');
    const settings = (await (await s.service.request('/api/settings')).json()) as SettingsResponse;
    expect(settings.systemTimeZone).toBe('asia/singapore');
  });

  it.each([
    // 进程是 UTC+8：此刻（假时钟 11-09 13:30 UTC）是本地 21:30，今天从 11-08 16:00 UTC 起
    ['CST-8', 21, 'Etc/GMT-8', '2026-11-08T16:00:00.000Z'],
    // 进程是 UTC−8：此刻是本地 05:30，今天从 11-09 08:00 UTC 起
    ['UTC+8', 5, 'Etc/GMT+8', '2026-11-09T08:00:00.000Z'],
  ] as const)(
    '启动时环境里的 TZ 是 POSIX 写法（%s）：进程照它的偏移走，此刻的时区按整点偏移叫 Etc/GMT∓N；今日概况的今天从进程本地的 0 点起；改成 UTC、再清空都算时区变了',
    async (text, localHour, name, since) => {
      process.env.TZ = text;
      expect(new Date('2026-11-09T13:30:00.000Z').getHours()).toBe(localHour);
      expect(serverTimeZone()).toBe(name);
      expect(createTimeZoneControl().system).toBe(text);

      const s = await setup();
      const today = (await (await s.service.request('/api/today')).json()) as TodaySummary;
      expect(today).toMatchObject({ timeZone: name, date: '2026-11-09', since });
      expect(new Date(today.since).getHours()).toBe(0);
      const settings = (await (
        await s.service.request('/api/settings')
      ).json()) as SettingsResponse;
      expect(settings.systemTimeZone).toBe(text);

      await s.patch({ LUOLI_TIMEZONE: 'UTC' });
      await s.patch({ LUOLI_TIMEZONE: null });

      expect(process.env.TZ).toBe(text);
      expect(s.logs('time_zone.changed').map((entry) => entry.fields)).toEqual([
        { from: name, to: 'UTC' },
        { from: 'UTC', to: name },
      ]);
      // 两次都真的变了：各推一次今日概况
      await waitUntil(() => s.events('today').length === 2, '两次今日概况');
      expect(s.events<TodaySummary>('today').map((summary) => summary.timeZone)).toEqual([
        'UTC',
        name,
      ]);
    },
  );

  it.each([
    // POSIX 的 GMT+8 是 UTC−8，Intl 却给 +08:00（正负号相反）；GMT-8 反过来；空的 TZ 进程按 UTC 走，Intl 给 Etc/Unknown
    ['GMT+8', 'GMT+8', 'Etc/GMT+8', 'GMT+8'],
    ['GMT-8', 'GMT-8', 'Etc/GMT-8', 'GMT-8'],
    ['空的', '', 'UTC', 'UTC'],
  ] as const)(
    '启动时环境里的 TZ 让 Intl 给出不能用的名字（%s）：同样照进程此刻的偏移起名字，名字算出的钟点和进程的一样，今日概况照常；系统时区照环境里的原样',
    async (_label, text, name, system) => {
      process.env.TZ = text;
      const at = new Date('2026-11-09T13:30:00.000Z');
      expect(serverTimeZone()).toBe(name);
      const hour = new Intl.DateTimeFormat('en-US', {
        timeZone: serverTimeZone(),
        hour: 'numeric',
        hourCycle: 'h23',
      }).format(at);
      expect(Number(hour)).toBe(at.getHours());
      expect(createTimeZoneControl().system).toBe(system);

      const s = await setup();
      const response = await s.service.request('/api/today');
      expect(response.status).toBe(200);
      const today = (await response.json()) as TodaySummary;
      expect(today.timeZone).toBe(name);
      expect(new Date(today.since).getHours()).toBe(0);
      const settings = (await (
        await s.service.request('/api/settings')
      ).json()) as SettingsResponse;
      expect(settings.systemTimeZone).toBe(system);
    },
  );

  it('POSIX 写法的偏移超出 Etc/GMT 的范围（UTC−12 到 UTC+14）：不支持，算 UTC', () => {
    process.env.TZ = 'AAA-15';
    expect(new Date('2026-11-09T13:30:00.000Z').getHours()).toBe(4);
    expect(serverTimeZone()).toBe('UTC');
  });
});

// ─── 经核心服务的接口改时区 ─────────────────────────────────────────────

type StreamResult = Awaited<ReturnType<MockLanguageModelV4['doStream']>>;
type StreamPart = StreamResult['stream'] extends ReadableStream<infer P> ? P : never;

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

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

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

async function waitUntil(check: () => boolean, what: string, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`等待${what}超时`);
    await sleep(5);
  }
}

/** 连上 SSE，在后台一直读，收到的事件按顺序记下 */
async function panel(request: (path: string) => Response | Promise<Response>) {
  const response = await request('/api/events');
  const reader = response.body!.getReader();
  cleanups.push(() => reader.cancel().catch(() => {}));
  const decoder = new TextDecoder();
  const received: Array<{ event: string; data: unknown }> = [];
  let buffer = '';
  void (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        for (let at = buffer.indexOf('\n\n'); at >= 0; at = buffer.indexOf('\n\n')) {
          const lines = buffer.slice(0, at).split('\n');
          buffer = buffer.slice(at + 2);
          const event = lines.find((line) => line.startsWith('event: '))?.slice(7);
          const data = lines
            .filter((line) => line.startsWith('data: '))
            .map((line) => line.slice(6))
            .join('\n');
          if (event) received.push({ event, data: JSON.parse(data) });
        }
      }
    } catch {
      // 测试结束时取消
    }
  })();
  await waitUntil(() => received.length > 0, 'hello');
  return <T>(event: string) =>
    received.filter((item) => item.event === event).map((item) => item.data as T);
}

/**
 * 装一套：设置文件在临时目录里（file 给了时先写进去），进程此刻的时区（一般是上海）在建服务时记作系统时区，设置里有
 * 时区时照服务的做法设上；模型每次回「好」，任务的定时器用假时钟（2026-11-09 13:30 UTC，上海 21:30 周一），今日概况、
 * 任务的说法跟着进程的时区（照服务）。连着一个面板
 */
async function setup({ file }: { file?: Record<string, string> } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'luoli-tz-'));
  dirs.push(dir);
  const path = join(dir, 'settings.json');
  if (file) writeFileSync(path, JSON.stringify(file));
  const parsed = parseServerConfig(
    {
      LUOLI_BASE_URL: 'https://api.example.com/v1',
      LUOLI_MODEL: 'some-model',
      LUOLI_SETTINGS_FILE: path,
    },
    { systemUser: () => 'tzuser', file: readSettingsFile(path) },
  );
  if (!parsed.ok) throw new Error(parsed.error);
  const clock = fakeClock('2026-11-09T13:30:00.000Z');
  const model = replier();
  const service = await testService({
    model,
    clock,
    now: () => clock.now(),
    timeZone: serverTimeZone,
    settings: { current: parsed.settings },
  });
  const events = await panel(service.request);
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
  it('周期任务按新时区的钟点重算下次触发，晚于截止的算完成；一次性任务、截止日期不动；推今日概况和每个任务；日志记一行', async () => {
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

    // 面板：今日概况换成东京的；每个任务都推了一次，截止日期的说法跟着变（上海的 12-31 23:59 是东京的 01-01）
    await waitUntil(
      () =>
        s.events('today').length > 0 &&
        new Set(s.events<TaskRow>('task').map((row) => row.id)).size === 4,
      '今日概况和任务的事件',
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
    await waitUntil(() => s.model.doStreamCalls.length === 1, '到点的回复');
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

  it('不合规的不存、不动进程的时区：回「时区无效」', async () => {
    const s = await setup();
    const response = await s.service.request('/api/settings', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ values: { LUOLI_TIMEZONE: '+08:00' } }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      problems: [{ name: 'LUOLI_TIMEZONE', code: 'timezone', text: '时区无效' }],
    });
    expect(process.env.TZ).toBe('Asia/Shanghai');
    expect(s.logs('time_zone.changed')).toEqual([]);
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

  it.each([
    ['设置文件里改成了东京', { LUOLI_TIMEZONE: 'Asia/Tokyo' }, undefined],
    ['系统时区换成了东京', undefined, 'Asia/Tokyo'],
  ] as const)(
    '停机时%s：开始时周期任务按东京的钟点重算，一次性的不动；不推今日概况、不重推别的任务，不记改时区的那一行',
    async (_name, file, systemTz) => {
      if (systemTz) process.env.TZ = systemTz;
      const s = await setup(file ? { file } : {});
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
      // 改了的两个照常经存储推 task 事件；没有今日概况，没改的一次性任务也不推
      await s.service.relay.settled();
      await waitUntil(() => s.events('task').length === 2, '改了的任务的事件');
      expect(s.events<TaskRow>('task').map((row) => row.id)).toEqual([daily!.id, weekly!.id]);
      expect(s.events('today')).toEqual([]);

      // 定时器照东京的钟点：东京 08:00 到点一次
      s.clock.advance(9.5 * hour);
      await s.tasks.settled();
      await waitUntil(() => s.model.doStreamCalls.length === 1, '到点的回复');
      expect(await dueEvents(s.service, s.conversationId)).toBe(1);
    },
  );
});

describe('改时区和到点同时发生', () => {
  /**
   * 上海每天 08:00 的任务，下次是 11-10 08:00（UTC 00:00）。改时区照修改生效时的做法：先设进程的时区，再让任务服务重算
   * （排进它那一串），两步之间不让出（同 time-zone.ts 的 followTimeZone）
   */
  async function dueSetup() {
    const s = await setup();
    const daily: Task = await s.createTask({
      action: '喝水',
      schedule: { kind: 'daily', time: '08:00' },
      nextDueAt: '2026-11-10T00:00:00.000Z',
    });
    const rezone = (name: string) => {
      process.env.TZ = name;
      void s.tasks.timeZoneChanged();
    };
    return { ...s, daily, rezone };
  }

  it('定时器先触发（到点的处理排上、还没做）、紧接着改时区：只到点一次，下一次按新时区算', async () => {
    const s = await dueSetup();
    s.tasks.start();
    await s.tasks.settled();

    s.clock.advance(10.5 * hour);
    s.rezone('Asia/Tokyo');
    await s.tasks.settled();
    await waitUntil(() => s.model.doStreamCalls.length === 1, '到点的回复');

    expect(await dueEvents(s.service, s.conversationId)).toBe(1);
    // 到点时（东京 09:00）算出的下一次：东京 11-11 08:00
    expect((await s.task(s.daily.id)).nextDueAt).toBe('2026-11-10T23:00:00.000Z');
    s.clock.advance(hour);
    await s.tasks.settled();
    expect(await dueEvents(s.service, s.conversationId)).toBe(1);
  });

  it('先改时区（重算排上、还没做）、紧接着定时器触发：重算时它已经到点了，不动它，照常到点一次（不漏）', async () => {
    const s = await dueSetup();
    s.tasks.start();
    await s.tasks.settled();

    s.rezone('Asia/Tokyo');
    s.clock.advance(10.5 * hour);
    await s.tasks.settled();
    await waitUntil(() => s.model.doStreamCalls.length === 1, '到点的回复');

    expect(await dueEvents(s.service, s.conversationId)).toBe(1);
    expect((await s.task(s.daily.id)).nextDueAt).toBe('2026-11-10T23:00:00.000Z');
    s.clock.advance(hour);
    await s.tasks.settled();
    expect(await dueEvents(s.service, s.conversationId)).toBe(1);
  });

  it('下次到点已经过了、还没开始盯（停机以后刚启动）时经接口改时区：重算不动它，开始以后照常到点一次', async () => {
    const s = await dueSetup();
    s.clock.advance(10.5 * hour);
    await s.patch({ LUOLI_TIMEZONE: 'Asia/Tokyo' });
    expect((await s.task(s.daily.id)).nextDueAt).toBe('2026-11-10T00:00:00.000Z');

    s.tasks.start();
    await s.tasks.settled();
    await waitUntil(() => s.model.doStreamCalls.length === 1, '到点的回复');

    expect(await dueEvents(s.service, s.conversationId)).toBe(1);
    expect((await s.task(s.daily.id)).nextDueAt).toBe('2026-11-10T23:00:00.000Z');
  });
});
