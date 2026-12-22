import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createMemoryStorage,
  openSqliteStorage,
  type ModelCall,
  type Storage,
  type TokenTotals,
} from '../core/index.js';
import { testService } from './test-kit.js';
import type { StatsDay, StatsHistory, TodaySummary } from './types.js';

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

const tokens = (inputTokens: number, cacheReadTokens: number, outputTokens: number) => ({
  inputTokens,
  cacheReadTokens,
  outputTokens,
});
const zero = tokens(0, 0, 0);
const noPurposes = {
  reply: zero,
  summary: zero,
  curate: zero,
  caption: zero,
  merge: zero,
  worker: zero,
  title: zero,
};

/** 一次模型调用，默认是正常完成的回复 */
function call(startedAt: string, fields: Partial<ModelCall> = {}): ModelCall {
  return {
    purpose: 'reply',
    model: 'm',
    startedAt,
    durationMs: 1000,
    attempts: 1,
    outcome: 'completed',
    ...tokens(100, 60, 20),
    ...fields,
  };
}

/** 什么都没记到的 */
const blank = { inputTokens: undefined, cacheReadTokens: undefined, outputTokens: undefined };

async function setup({
  storage = createMemoryStorage(),
  timeZone = 'Asia/Shanghai',
  now,
}: {
  storage?: Storage;
  timeZone?: string | (() => string);
  now: () => Date;
}) {
  const { request, webState } = await testService({ storage, timeZone, now });
  const get = async <T>(path: string) => (await (await request(path)).json()) as T;
  return {
    storage,
    webState,
    history: () => get<StatsHistory>('/api/stats/history'),
    today: () => get<TodaySummary>('/api/today'),
    /** 建一个会话，返回它的 id 和记调用的函数 */
    async conversation(title?: string, platform = 'telegram') {
      const id = await storage.createConversation({ platform, ...(title && { title }) });
      const store = await storage.openConversation(id);
      return { id, record: (...args: Parameters<typeof call>) => store.recordCall(call(...args)) };
    },
  };
}

/** 有数的钟点：[钟点, 回复数, 输入 token] */
const busyHours = ({ hours }: StatsDay) =>
  hours!.replies.flatMap((replies, h) => {
    const { inputTokens } = hours!.tokens[h]!;
    return replies || inputTokens ? [[h, replies, inputTokens]] : [];
  });

describe('GET /api/stats/history：过去每一天的汇总', () => {
  it('每天按核心服务时区的 0 点分，口径同今天的；没有调用的日子不给；会话的标题只写一次', async () => {
    const s = await setup({ now: () => new Date('2026-11-08T04:00:00.000Z') });
    const group = await s.conversation('读书会');
    const web = await s.conversation(undefined, 'web');
    s.webState.setTitle(web.id, '网页会话的标题');
    const cli = await s.conversation(undefined, 'cli');

    // 上海的 0 点是 16:00Z。5 日：0 点整的回复，23:59:59.999 的失败的回复（什么都没记到）
    await group.record('2026-11-04T16:00:00.000Z', { durationMs: 2000, firstOutputMs: 300 });
    await group.record('2026-11-05T15:59:59.999Z', { outcome: 'failed', ...blank });
    // 6 日没有。7 日：六种用途都有，三个会话的回复
    const day = (time: string) => `2026-11-07T${time}:00.000Z`;
    await group.record(day('01:00'), { durationMs: 700 });
    await web.record(day('01:30'), { durationMs: 5000, firstOutputMs: 500 });
    await web.record(day('02:00'), { durationMs: 300, firstOutputMs: 100 });
    await cli.record(day('02:00'), { outcome: 'aborted', durationMs: 99_000, firstOutputMs: 1 });
    await group.record(day('03:00'), { purpose: 'summary', ...tokens(1000, 800, 50) });
    await group.record(day('03:00'), { purpose: 'curate', ...tokens(300, 0, 7) });
    await web.record(day('04:00'), { purpose: 'caption', ...tokens(40, 0, 9) });
    await web.record(day('05:00'), { purpose: 'merge', outcome: 'failed', ...blank });
    // worker 记在派它的会话下：不算回复、耗时，失败的也不算失败的回复
    await group.record(day('06:00'), {
      purpose: 'worker',
      durationMs: 90_000,
      firstOutputMs: 1,
      ...tokens(7000, 6000, 800),
    });
    await web.record(day('06:30'), { purpose: 'worker', outcome: 'failed', ...tokens(30, 0, 1) });
    // 今天的：0 点整、上午
    await cli.record('2026-11-07T16:00:00.000Z');
    await group.record('2026-11-08T02:00:00.000Z', { purpose: 'summary' });

    const { days, ...rest } = await s.history();
    expect(rest).toEqual({
      date: '2026-11-08',
      timeZone: 'Asia/Shanghai',
      callsBeforeToday: 12,
      firstDate: '2026-11-05',
      conversations: [
        { id: group.id, title: '读书会' },
        { id: web.id, title: '网页会话的标题' },
        { id: cli.id },
      ],
    });
    expect(days.map((day) => ({ ...day, hours: undefined }))).toEqual([
      {
        date: '2026-11-05',
        replies: 1,
        failedReplies: 1,
        tokensByPurpose: { ...noPurposes, reply: tokens(100, 60, 20) },
        replyTiming: {
          replies: 1,
          totalMs: 2000,
          maxMs: 2000,
          firstOutputReplies: 1,
          firstOutputTotalMs: 300,
        },
        // 第几个会话、回复数、输入、命中缓存、输出
        conversations: [[0, 1, 100, 60, 20]],
      },
      {
        date: '2026-11-07',
        replies: 3,
        failedReplies: 0,
        tokensByPurpose: {
          reply: tokens(400, 240, 80),
          summary: tokens(1000, 800, 50),
          curate: tokens(300, 0, 7),
          caption: tokens(40, 0, 9),
          merge: zero,
          worker: tokens(7030, 6000, 801),
          title: zero,
        },
        replyTiming: {
          replies: 3,
          totalMs: 6000,
          maxMs: 5000,
          firstOutputReplies: 2,
          firstOutputTotalMs: 600,
        },
        // CLI 会话只有一次中止的：没有回复，有 token
        conversations: [
          [1, 2, 270, 120, 50],
          [0, 1, 8400, 6860, 877],
          [2, 0, 100, 60, 20],
        ],
      },
    ]);
    // 钟点的：各 24 项，按调用开始的时刻
    for (const { hours } of days) {
      expect(hours!.replies).toHaveLength(24);
      expect(hours!.tokens).toHaveLength(24);
    }
    expect(busyHours(days[0]!)).toEqual([[0, 1, 100]]);
    expect(busyHours(days[1]!)).toEqual([
      [9, 2, 200],
      [10, 1, 200],
      [11, 0, 1300],
      [12, 0, 40],
      [14, 0, 7030],
    ]);
    // 今天的那几次在今天的汇总里
    expect(await s.today()).toMatchObject({ replies: 1, inputTokens: 200, callsBeforeToday: 12 });
  });

  it('只有最近 10 天给钟点的数，没有调用的日子也占一天；更早的只有一天的合计', async () => {
    const s = await setup({ now: () => new Date('2026-11-20T04:00:00.000Z') });
    const { record } = await s.conversation();
    // 今天是 20 日：最近 10 天是 10 日到 19 日
    for (const date of ['01', '09', '10', '19']) await record(`2026-11-${date}T04:00:00.000Z`);
    const { days } = await s.history();
    expect(days.map(({ date, hours }) => [date, hours !== undefined])).toEqual([
      ['2026-11-01', false],
      ['2026-11-09', false],
      ['2026-11-10', true],
      ['2026-11-19', true],
    ]);
  });

  it('一次调用都没有、只有今天有：没有第一天，每一天是空的', async () => {
    const s = await setup({ now: () => new Date('2026-11-08T04:00:00.000Z') });
    const empty = {
      date: '2026-11-08',
      timeZone: 'Asia/Shanghai',
      callsBeforeToday: 0,
      conversations: [],
      days: [],
    };
    expect(await s.history()).toEqual(empty);
    expect((await s.today()).callsBeforeToday).toBe(0);

    const { record } = await s.conversation();
    await record('2026-11-07T16:00:00.000Z');
    expect(await s.history()).toEqual(empty);
    expect(await s.today()).toMatchObject({ replies: 1, callsBeforeToday: 0 });
  });

  it('昨天开始、过了 0 点才写入的调用算在昨天：今天的汇总里 0 点以前的次数跟着变，重取的历史里有它', async () => {
    let now = new Date('2026-11-07T15:59:00.000Z');
    const s = await setup({ now: () => now });
    const { record } = await s.conversation();
    await record('2026-11-07T10:00:00.000Z');
    now = new Date('2026-11-07T16:00:30.000Z');
    const before = await s.history();
    expect(before).toMatchObject({ date: '2026-11-08', firstDate: '2026-11-07' });
    expect(before.callsBeforeToday).toBe(1);
    expect((await s.today()).callsBeforeToday).toBe(1);

    await record('2026-11-07T15:59:30.000Z', { durationMs: 80_000 });
    expect(await s.today()).toMatchObject({ replies: 0, callsBeforeToday: 2 });
    const after = await s.history();
    expect(after.callsBeforeToday).toBe(2);
    expect(after.days).toHaveLength(1);
    expect(after.days[0]).toMatchObject({ date: '2026-11-07', replies: 2 });
  });

  it('库里有不认得的用途：两个接口都照常，历史里的次数和今天的汇总里的仍然相等', async () => {
    const s = await setup({ now: () => new Date('2026-11-08T04:00:00.000Z') });
    const { record } = await s.conversation();
    const purpose = 'future' as ModelCall['purpose'];
    await record('2026-11-06T04:00:00.000Z', { purpose });
    await record('2026-11-07T04:00:00.000Z');
    await record('2026-11-08T02:00:00.000Z', { purpose });
    expect(await s.today()).toMatchObject({ replies: 0, callsBeforeToday: 2 });
    const { callsBeforeToday, days } = await s.history();
    expect(callsBeforeToday).toBe(2);
    expect(days.map(({ date, replies }) => [date, replies])).toEqual([
      ['2026-11-06', 0],
      ['2026-11-07', 1],
    ]);
  });

  it('改了时区：日子重新分，时区的名字跟着换', async () => {
    let timeZone = 'Asia/Shanghai';
    const s = await setup({
      timeZone: () => timeZone,
      now: () => new Date('2026-11-08T04:00:00.000Z'),
    });
    const { record } = await s.conversation();
    // 上海 7 日 23:50、8 日 0:10；加德满都都是 7 日，差 45 分钟的边界在 18:15Z
    await record('2026-11-07T15:50:00.000Z');
    await record('2026-11-07T16:10:00.000Z');
    await record('2026-11-07T18:14:59.999Z');
    await record('2026-11-07T18:15:00.000Z');
    const shanghai = await s.history();
    expect(shanghai).toMatchObject({ timeZone: 'Asia/Shanghai', callsBeforeToday: 1 });
    expect(shanghai.days.map(({ date, replies }) => [date, replies])).toEqual([['2026-11-07', 1]]);

    timeZone = 'Asia/Kathmandu';
    const kathmandu = await s.history();
    expect(kathmandu).toMatchObject({ timeZone: 'Asia/Kathmandu', callsBeforeToday: 3 });
    expect(kathmandu.days.map(({ date, replies }) => [date, replies])).toEqual([['2026-11-07', 3]]);
    // 21:35、21:55、23:59
    expect(busyHours(kathmandu.days[0]!)).toEqual([
      [21, 2, 200],
      [23, 1, 100],
    ]);
    expect((await s.today()).callsBeforeToday).toBe(3);
  });

  it('夏令时：重复的那一小时并进一项，跳过的是 0，那两天不漏也不重', async () => {
    let now = new Date('2026-11-02T20:00:00.000Z');
    const s = await setup({ timeZone: 'America/New_York', now: () => now });
    const { record } = await s.conversation();
    // 3 月 8 日：0:00、1:59、跳到 3:00、23:59
    for (const time of ['08T05:00', '08T06:59', '08T07:00', '09T03:59']) {
      await record(`2026-03-${time}:00.000Z`);
    }
    // 11 月 1 日：0:00、夏令时的 1:30、冬令时的 1:30、2:30、23:59
    for (const time of ['01T04:00', '01T05:30', '01T06:30', '01T07:30', '02T04:59']) {
      await record(`2026-11-${time}:00.000Z`);
    }
    // 11 月 2 日 0:00：今天
    await record('2026-11-02T05:00:00.000Z');
    const autumn = await s.history();
    expect(autumn.days.map(({ date, replies }) => [date, replies])).toEqual([
      ['2026-03-08', 4],
      ['2026-11-01', 5],
    ]);
    expect(busyHours(autumn.days[1]!)).toEqual([
      [0, 1, 100],
      [1, 2, 200],
      [2, 1, 100],
      [23, 1, 100],
    ]);

    now = new Date('2026-03-09T20:00:00.000Z');
    const spring = await s.history();
    expect(spring.days).toHaveLength(1);
    expect(busyHours(spring.days[0]!)).toEqual([
      [0, 1, 100],
      [1, 1, 100],
      [3, 1, 100],
      [23, 1, 100],
    ]);
  });

  it('会话在库里已经没有、调用还在（SQLite，只有手改过库才会这样）：总数照算，各会话里不列', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'luoli-stats-'));
    dirs.push(dir);
    const path = join(dir, 'luoli.db');
    const s = await setup({
      storage: openSqliteStorage(path),
      now: () => new Date('2026-11-08T04:00:00.000Z'),
    });
    const kept = await s.conversation('还在的');
    const gone = await s.conversation('没了的');
    await kept.record('2026-11-07T04:00:00.000Z');
    await gone.record('2026-11-07T05:00:00.000Z');
    await gone.record('2026-11-08T02:00:00.000Z');
    const db = new DatabaseSync(path);
    db.exec('PRAGMA foreign_keys = OFF');
    db.prepare('DELETE FROM segments WHERE conversation_id = ?').run(gone.id);
    db.prepare('DELETE FROM conversations WHERE id = ?').run(gone.id);
    db.close();

    const { days, conversations, callsBeforeToday } = await s.history();
    expect(callsBeforeToday).toBe(2);
    expect(conversations).toEqual([{ id: kept.id, title: '还在的' }]);
    expect(days[0]).toMatchObject({ replies: 2, conversations: [[0, 1, 100, 60, 20]] });
    expect(days[0]!.tokensByPurpose.reply).toEqual<TokenTotals>(tokens(200, 120, 40));
    // 今天的也是这样
    expect(await s.today()).toMatchObject({ replies: 1, conversations: [] });
  });
});
