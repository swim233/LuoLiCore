import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it } from 'vitest';
import type { Task } from '../../core/index.js';
import { fixture } from '../../core/test-prompts.js';
import type { CreateTaskInput, UpdateTaskInput } from '../tasks/service.js';
import { fakeClock, gate, openPanel, sleep, waitUntil } from '../test-kit.js';
import type {
  ConversationRow,
  ConversationsResponse,
  LiveEvent,
  MessagesResponse,
  TaskRow,
  WorkerRow,
} from '../types.js';
import {
  alice,
  background,
  cleanUp,
  dispatch,
  held,
  minutes,
  onCleanup,
  refused,
  say,
  seconds,
  start,
  textOf,
  toBackground,
  type BackgroundOptions,
  type Running,
} from '../worker/test-workers.js';
import { openWorkersDb } from '../worker/workers-db.js';

// 任务的标题、worker 的标题和摘要：什么时候生成、交什么进去、试几次、内容改了以后、重启、退出，和显示在哪几处。经真的服务
// 装配，概括用另一个 mock 模型，和洛璃、worker 的请求分开数

afterEach(cleanUp);

type Reply = string | Error | { gate: Promise<void>; text: string };

/** 概括用的模型：照交来的文字回；gate 是放行才回，被中止时随之失败 */
function gister(replyOf: (source: string) => Reply) {
  const requests: Array<{ system: string; source: string }> = [];
  let running = 0;
  let most = 0;
  const model = new MockLanguageModelV4({
    doStream: async ({ prompt, abortSignal }) => {
      const texts = prompt.map(({ content }) =>
        typeof content === 'string'
          ? content
          : content.map((part) => ('text' in part ? part.text : '')).join(''),
      );
      requests.push({ system: texts[0]!, source: texts[1]! });
      const reply = replyOf(texts[1]!);
      running++;
      most = Math.max(most, running);
      try {
        if (reply instanceof Error) throw reply;
        if (typeof reply === 'string') return stream(reply);
        await new Promise<void>((resolve, reject) => {
          void reply.gate.then(resolve);
          abortSignal?.addEventListener('abort', () => reject(abortSignal.reason as Error));
        });
        return stream(reply.text);
      } finally {
        running--;
      }
    },
  });
  const stream = (text: string) => ({ stream: simulateReadableStream({ chunks: say(text) }) });
  return {
    model,
    requests,
    sources: () => requests.map(({ source }) => source),
    most: () => most,
  };
}

const long = '每天早上看一眼杭州西湖的天气，有雨时提醒带伞';
const other = '每周五下午整理这一周读过的文章，列出要点';

/** 装一套；没写到的概括回「标题」 */
async function setup(
  replyOf: (source: string) => Reply = () => '标题',
  script: Parameters<typeof background>[0] = { main: [] },
  options: BackgroundOptions = {},
) {
  const gist = gister(replyOf);
  const s = await background(script, { ...options, gists: gist.model });
  const tasks = s.service.tasks!;
  const panel = await openPanel(s.service.request, onCleanup);
  const get = async <T>(path: string) => (await (await s.service.request(path)).json()) as T;
  return {
    ...s,
    gist,
    gists: s.service.gists!,
    panel,
    async create(action: string, input: Partial<CreateTaskInput> = {}): Promise<Task> {
      const created = await tasks.create({
        ...(input.kind === undefined ? { kind: 'daily', time: '09:00' } : {}),
        conversationId: s.id,
        triggers: [alice],
        action,
        ...input,
      } as CreateTaskInput);
      if (!created.ok) throw new Error(created.error);
      return created.task;
    },
    async update(task: Task, changes: Partial<UpdateTaskInput>) {
      const updated = await tasks.update({ conversationId: s.id, ref: task.ref, ...changes });
      if (!updated.ok) throw new Error(updated.error);
    },
    /** 任务列表里这个任务的标题 */
    async titleOf(task: Task) {
      const { tasks: rows } = await get<{ tasks: TaskRow[] }>('/api/tasks');
      return rows.find(({ id }) => id === task.id)!.title;
    },
    /** 推给面板的这个任务的样子，按先后 */
    pushed: (task: Task) => panel.of<TaskRow>('task').filter(({ id }) => id === task.id),
    rows: (ref: string) => panel.of<WorkerRow>('worker').filter((row) => row.ref === ref),
    /** 「此刻」里触发回复的任务、worker，按先后 */
    triggered: () =>
      panel
        .of<LiveEvent>('live')
        .flatMap((event) => (event.type === 'start' ? (event.tasks ?? []) : [])),
    messages: async () =>
      (await get<MessagesResponse>(`/api/conversations/${s.id}/messages`)).messages,
    listed: async () =>
      (await get<ConversationsResponse>('/api/conversations')).conversations.find(
        ({ id }) => id === s.id,
      )!,
  };
}
type Service = Awaited<ReturnType<typeof setup>>;

/** 等这次运行里的第 count 次概括收尾 */
async function asked(s: Service, count: number) {
  await waitUntil(
    () => s.service.entries.filter(({ msg }) => msg === 'title.end').length === count,
  );
  // 记完日志到写进 web.db 之间没有别的等待
  await new Promise((resolve) => setImmediate(resolve));
}

/** 等一小会儿：没有要发的请求。读提示词文件是真的读盘，马上看还没发出去 */
const quiet = () => sleep(50);

/** 临时文件里的 web.db，重启以后接着用 */
function tempWebDb() {
  const dir = mkdtempSync(join(tmpdir(), 'luoli-gists-'));
  onCleanup(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'web.db');
}

/** 当作核心服务重启：同一个存储、会话、web.db、workers.db */
const restarted = (s: Service | Running, clock = fakeClock(start)): BackgroundOptions => ({
  storage: s.service.storage,
  conversationId: s.id,
  clock,
});

describe('任务的标题', () => {
  it('新建以后生成：交任务内容、12 字；记在这个会话下；好了推给面板，列表里带着', async () => {
    const s = await setup(() => '杭州西湖天气');
    const task = await s.create(long);
    await waitUntil(() => s.pushed(task).at(-1)?.title === '杭州西湖天气');

    expect(s.gist.requests).toEqual([
      { system: fixture('gist.md').replace('{{limit}}', '12'), source: long },
    ]);
    expect(await s.titleOf(task)).toBe('杭州西湖天气');
    expect(s.pushed(task).at(-1)!.action).toBe(long);
    expect(await s.store.calls()).toMatchObject([{ purpose: 'title', outcome: 'completed' }]);
    // 日志里有是哪个任务，没有内容和标题
    expect(s.service.entries.find(({ msg }) => msg === 'title.end')!.fields).toMatchObject({
      conversationId: s.id,
      gist: 'task-title',
      taskId: task.id,
    });
    expect(JSON.stringify(s.service.entries)).not.toMatch(/西湖/);
  });

  it('只有一行、12 字以内的不请求，没有标题；两行的照样请求', async () => {
    const s = await setup();
    const short = await s.create('一二三四五六七八九十甲乙');
    const lines = await s.create('看天气\n提醒带伞');
    await waitUntil(async () => (await s.titleOf(lines)) === '标题');

    expect(s.gist.sources()).toEqual(['看天气\n提醒带伞']);
    expect(await s.titleOf(short)).toBeUndefined();
  });

  it('内容改了：旧标题马上不用，照新的生成；生成到一半又改了，旧的晚回来也不算；只改时间、处理方式不重来', async () => {
    const [second, third] = [gate(), gate()];
    const s = await setup((source) => {
      if (source === other) return { gate: second.promise, text: '旧的' };
      if (source.startsWith('第三版')) return { gate: third.promise, text: '第三版标题' };
      return '西湖天气';
    });
    const task = await s.create(long);
    await waitUntil(async () => (await s.titleOf(task)) === '西湖天气');
    await s.update(task, { kind: 'daily', time: '10:00' });
    await s.update(task, { mode: 'decide' });
    expect(await s.titleOf(task)).toBe('西湖天气');

    await s.update(task, { action: other });
    expect(await s.titleOf(task)).toBeUndefined();
    // 改的那一刻推的就已经没有旧标题了
    await waitUntil(() => s.pushed(task).at(-1)?.action === other);
    expect(s.pushed(task).at(-1)).not.toHaveProperty('title');
    await waitUntil(() => s.gist.requests.length === 2);
    const newest = `第三版：${long}`;
    await s.update(task, { action: newest });
    await waitUntil(() => s.gist.requests.length === 3);
    second.open();
    third.open();
    await waitUntil(async () => (await s.titleOf(task)) === '第三版标题');

    await asked(s, 3);
    expect(s.gist.sources()).toEqual([long, other, newest]);
    // 旧的那一次改的时候就中止了，不等它回
    const calls = await s.store.calls();
    expect(calls.map(({ outcome }) => outcome)).toEqual(['completed', 'aborted', 'completed']);
    expect(await s.titleOf(task)).toBe('第三版标题');
    // 触发以后内容又改了的，「此刻」写的是那时的内容，不配现在的标题
    expect(s.gists.titleOf({ id: task.id, ref: '', action: long })).toBeUndefined();
    // 改成本来就短的：不请求，显示原文
    await s.update(task, { action: '看天气' });
    expect(await s.titleOf(task)).toBeUndefined();
    expect(s.panel.of<TaskRow>('task').map(({ title }) => title)).not.toContain('旧的');
  });

  it('出错、没有主题的隔 1 分钟再试，合计 3 次，次数存着：重启以后接着算，内容改了才重新数', async () => {
    const webDbPath = tempWebDb();
    const replies: Reply[] = [refused(500), '无'];
    const s = await setup(() => replies.shift()!, undefined, { webDbPath });
    const task = await s.create(long);
    await asked(s, 1);
    await s.advance(59 * seconds);
    await quiet();
    expect(s.gist.requests).toHaveLength(1);
    await s.advance(1 * seconds);
    await asked(s, 2);
    await s.gists.close();

    // 重启：还剩一次，马上试；用完了，再过多久、再重启都不再试
    const next = await setup(() => refused(500), undefined, { ...restarted(s), webDbPath });
    await next.gists.start();
    await asked(next, 1);
    await next.advance(10 * minutes);
    await next.gists.start();
    await next.update(task, { kind: 'daily', time: '10:00' });
    await next.advance(10 * minutes);
    await quiet();
    expect(next.gist.requests).toHaveLength(1);
    expect(await next.titleOf(task)).toBeUndefined();

    await next.update(task, { action: other });
    await asked(next, 2);
    await next.advance(1 * minutes);
    await asked(next, 3);
  });

  it('退出时中止的不算一次：重启以后仍能试 3 次', async () => {
    const webDbPath = tempWebDb();
    const s = await setup(() => ({ gate: gate().promise, text: '' }), undefined, { webDbPath });
    await s.create(long);
    await waitUntil(() => s.gist.requests.length === 1);
    await s.gists.close();
    expect(await s.store.calls()).toMatchObject([{ purpose: 'title', outcome: 'aborted' }]);

    const next = await setup(() => refused(500), undefined, { ...restarted(s), webDbPath });
    await next.gists.start();
    for (const count of [1, 2, 3]) {
      await waitUntil(() => next.gist.requests.length === count);
      await asked(next, count);
      await next.advance(1 * minutes);
    }
    await quiet();
    expect(next.gist.requests).toHaveLength(3);
  });

  it('取消了就停：正在生成的中止，等着再试的不再试；触发完了的一次性任务接着试', async () => {
    const s = await setup((source) =>
      source === long ? { gate: gate().promise, text: '晚到的' } : refused(500),
    );
    const cancelled = await s.create(long);
    const waiting = await s.create(other);
    const once = `${other}，只做这一次`;
    await s.create(once, { kind: 'once', at: '2026-12-22 16:41' });
    // 第一个占着一个位子，后两个先后失败，等着再试
    await asked(s, 2);
    for (const { id } of [cancelled, waiting]) await s.service.tasks!.cancel(id);
    await asked(s, 3);
    expect((await s.store.calls()).at(-1)).toMatchObject({ outcome: 'aborted' });
    s.service.tasks!.start();
    await s.advance(2 * minutes);
    await waitUntil(() => s.gist.requests.length === 4);
    await quiet();

    expect(s.gist.sources().slice(3)).toEqual([once]);
    expect(await s.titleOf(cancelled)).toBeUndefined();
  });

  it('启动以后补：有这个功能以前建的，还在进行的才补，已经结束的不补', async () => {
    const before = await background({ main: [] });
    const make = async (action: string) => {
      const created = await before.service.tasks!.create({
        kind: 'daily',
        time: '09:00',
        conversationId: before.id,
        triggers: [alice],
        action,
      });
      if (!created.ok) throw new Error(created.error);
      return created.task;
    };
    const active = await make(long);
    const ended = await make(other);
    await before.service.tasks!.cancel(ended.id);

    const s = await setup(undefined, undefined, restarted(before));
    expect(s.gist.requests).toEqual([]);
    await s.gists.start();
    await waitUntil(async () => (await s.titleOf(active)) === '标题');
    expect(s.gist.sources()).toEqual([long]);
  });
});

const instructions = `查甲：${long}`;

describe('worker 的标题和摘要', () => {
  it('派出时照工作说明生成标题（前 2000 个字符），做完时照结论生成摘要（50 字、前 4000 个）；结束了的也推', async () => {
    const work = `查甲。\n${'长'.repeat(3000)}`;
    const conclusion = `甲是乙。\n${'详'.repeat(1500)}${'0123456789 '.repeat(300)}`;
    const slow = held(say(conclusion));
    const hold = gate();
    const s = await setup(
      (source) => (source.startsWith('查甲') ? '甲的调查' : { gate: hold.promise, text: '甲是乙' }),
      { main: [dispatch({ instructions: work }), say('稍等')], workers: { 查甲: [slow.step] } },
    );
    const { refs } = await toBackground(s, 1);
    const ref = refs[0]!;
    await asked(s, 1);
    await s.advance(1 * seconds);
    await waitUntil(() => s.rows(ref).at(-1)?.title === '甲的调查');
    expect(s.gist.sources()).toEqual([work.slice(0, 2000)]);

    slow.open();
    // 结束的那一行先推，摘要晚到，到了再推一次
    await waitUntil(() => s.rows(ref).at(-1)?.status === 'completed');
    expect(s.rows(ref).at(-1)).not.toHaveProperty('summary');
    const ended = s.rows(ref).length;
    hold.open();
    await waitUntil(() => s.rows(ref).length > ended);
    expect(s.rows(ref).slice(ended)).toEqual([
      expect.objectContaining({ status: 'completed', title: '甲的调查', summary: '甲是乙' }),
    ]);
    expect(s.gist.requests[1]).toEqual({
      system: fixture('gist.md').replace('{{limit}}', '50'),
      source: conclusion.slice(0, 4000),
    });
    expect(s.workers.panel.detail(ref)).toMatchObject({ title: '甲的调查', summary: '甲是乙' });
    // 她和 worker 的请求里都没有标题
    await s.told();
    expect(JSON.stringify(s.model.doStreamCalls.map(({ prompt }) => prompt))).not.toContain(
      '甲的调查',
    );
  });

  it('结论只有一行、50 字以内的直接当摘要，不请求，跟着结束的那一行一起推；失败、中止的没有摘要', async () => {
    const [failing, stopped] = [held(refused(400)), held()];
    const s = await setup(undefined, {
      main: [
        dispatch({ instructions }, { instructions: `查乙：${long}` }, { instructions: '查丙' }),
      ],
      workers: { 查甲: [failing.step], 查乙: [stopped.step], 查丙: [say(' 丙是丁。 ')] },
    });
    const replying = s.chat();
    await waitUntil(() => failing.reached() && stopped.reached());
    const refOf = (name: string) =>
      s.panel.of<WorkerRow>('worker').find(({ excerpt }) => excerpt.startsWith(name))!.ref;
    s.workers.panel.stop(refOf('查乙'));
    failing.open();
    await replying;
    await asked(s, 2);

    expect(s.rows(refOf('查丙')).filter(({ endedAt }) => endedAt)).toEqual([
      expect.objectContaining({ status: 'completed', summary: '丙是丁。' }),
    ]);
    // 「查丙」本来就短，没有标题
    expect(s.workers.panel.detail(refOf('查丙'))).not.toHaveProperty('title');
    // 两个是同时发的，谁先到不一定
    expect(new Set(s.gist.sources())).toEqual(new Set([instructions, `查乙：${long}`]));
    for (const [name, status] of [
      ['查甲', 'failed'],
      ['查乙', 'aborted'],
    ] as const) {
      const detail = s.workers.panel.detail(refOf(name));
      expect(detail).toMatchObject({ status, title: '标题' });
      expect(detail).not.toHaveProperty('summary');
    }
  });

  it('一次派 5 个：同时最多 2 个概括的请求，别的排队；派出、交结论都不等它', async () => {
    const hold = gate();
    const works = ['甲', '乙', '丙', '丁', '戊'].map((name) => `查${name}：${long}`);
    const s = await setup((source) => ({ gate: hold.promise, text: source.slice(0, 2) }), {
      main: [dispatch(...works.map((work) => ({ instructions: work }))), say('都查到了')],
    });
    // 一个概括都没回，她已经把结论说完了
    expect((await s.chat()).parts.at(-1)).toMatchObject({ text: '都查到了' });
    expect(s.gist.requests).toHaveLength(2);
    hold.open();
    await asked(s, 5);
    expect(s.gist.most()).toBe(2);
    const titles = s.panel.of<WorkerRow>('worker').flatMap(({ title }) => title ?? []);
    expect(new Set(titles)).toEqual(new Set(['查甲', '查乙', '查丙', '查丁', '查戊']));
  });

  it('退出时没生成完的、退出途中才做完的，重启以后接着生成，作废了的也有标题；以前派的没有记过的不补', async () => {
    const webDbPath = tempWebDb();
    const workersDb = openWorkersDb(':memory:');
    const [slow, late, hold] = [held(), held(say(other.repeat(3))), gate()];
    const s = await setup(
      () => ({ gate: hold.promise, text: '' }),
      {
        main: [
          dispatch({ instructions }),
          say('查到了'),
          dispatch({ instructions: `查乙：${long}` }),
          say('稍等'),
          dispatch({ instructions: `查丙：${long}` }),
          say('查到了'),
        ],
        workers: { 查甲: [say(long.repeat(3))], 查乙: [slow.step], 查丙: [late.step] },
      },
      { webDbPath, workersDb },
    );
    workersDb.add({
      workerId: 'w-old',
      conversationId: s.id,
      replyId: 'r-old',
      origin: { triggers: [], fromTask: false, decide: false, at: start },
      instructions: `以前派的：${long}`,
      startedAt: start,
    });
    await s.chat();
    await toBackground(s, 1);
    // 概括已经关了，还在等的这一个才做完
    const replying = s.chat();
    await waitUntil(late.reached);
    await s.gists.close();
    late.open();
    await replying;
    s.workers.close();
    await s.workers.settled();

    const next = await setup(
      (source) => `${source.slice(0, 2)}的`,
      { main: [] },
      { ...restarted(s), webDbPath, workersDb },
    );
    await next.workers.start();
    await next.gists.start();
    await asked(next, 5);
    const rows = workersDb.refs().map((ref) => next.workers.panel.detail(ref)!);
    const rowOf = (name: string) => rows.find(({ excerpt }) => excerpt.startsWith(name));
    expect(rowOf('查甲')).toMatchObject({
      status: 'completed',
      title: '查甲的',
      summary: '每天的',
    });
    expect(rowOf('查乙')).toMatchObject({ status: 'voided', title: '查乙的' });
    expect(rowOf('查丙')).toMatchObject({ title: '查丙的', summary: '每周的' });
    expect(rowOf('以前')).not.toHaveProperty('title');
  });

  it('记录满 30 天清掉时，标题和摘要一起清', async () => {
    const s = await setup(undefined, {
      main: [dispatch({ instructions })],
      workers: { 查甲: [say(long.repeat(3))] },
    });
    await s.chat();
    await asked(s, 2);
    const { gists } = s.service.webState;
    const [ref] = s.panel.of<WorkerRow>('worker').map((row) => row.ref.slice(1));
    const stored = () => [
      gists.text({ kind: 'worker-title', id: ref! }, instructions),
      gists.text({ kind: 'worker-summary', id: ref! }, long.repeat(3)),
    ];
    expect(stored()).toEqual(['标题', '标题']);
    s.clock.advance(31 * 24 * 60 * minutes);
    await s.workers.start();
    expect(stored()).toEqual([undefined, undefined]);
  });
});

describe('显示在哪几处', () => {
  it('任务的事件：时间线里的那一条、会话列表的预览、「此刻」触发的任务', async () => {
    const hold = gate();
    const s = await setup(() => ({ gate: hold.promise, text: '西湖天气' }), {
      main: [say('今天没有雨')],
    });
    const task = await s.create(long, { kind: 'daily', time: '16:41' });
    // 她还没回复：预览的最后一条就是事件
    await s.conversation.append({
      event: { type: 'task-missed', taskId: task.id, ref: task.ref },
      text: `任务超时：${long}`,
    });
    expect((await s.listed()).last).not.toHaveProperty('title');
    // 标题晚到：预览那一行也重新推
    hold.open();
    await waitUntil(
      () => s.panel.of<ConversationRow>('conversation').at(-1)?.last?.title === '西湖天气',
    );
    expect((await s.listed()).last).toMatchObject({ event: 'task-missed', title: '西湖天气' });
    expect((await s.messages()).at(-1)).toMatchObject({
      task: { action: long, title: '西湖天气' },
    });

    s.service.tasks!.start();
    await s.advance(1 * minutes);
    await waitUntil(async () => (await s.list()).length === 3 && s.idle());
    expect(s.triggered()).toMatchObject([{ id: task.id, action: long, title: '西湖天气' }]);
    // 她说的话不是事件，预览里没有标题
    expect((await s.listed()).last).not.toHaveProperty('title');
  });

  it('worker 的事件：第一个的编号和标题，清理掉以后只剩编号；插件写的都没有', async () => {
    const [a, b] = [held(say(long.repeat(3))), held()];
    const s = await setup((source) => `${source.slice(0, 2)}的`, {
      main: [
        dispatch({ instructions }, { instructions: `查乙：${long}` }),
        say('稍等'),
        say('查到了'),
      ],
      workers: { 查甲: [a.step], 查乙: [b.step] },
    });
    const { refs } = await toBackground(s, 2);
    await asked(s, 2);
    a.open();
    b.open();
    await s.told();

    const event = (await s.messages()).find(({ message }) => message.metadata?.event)!;
    expect(event).toMatchObject({ workerRef: refs[0], workerTitle: '查甲的' });
    expect(s.triggered()).toMatchObject([{ event: 'worker', ref: refs[0], title: '查甲的' }]);
    // 历史里分派的那两次调用带着
    const [reply] = (await s.messages()).filter(({ tools }) => Object.keys(tools).length > 0);
    expect(Object.values(reply!.tools).map(({ worker }) => worker?.title)).toEqual([
      '查甲的',
      '查乙的',
    ]);

    // 会话列表的预览：最后一条是它时带着标题。她已经说完了，照原样再写一条
    await s.conversation.append({
      event: { type: 'worker' },
      text: textOf(event.message),
    });
    expect((await s.listed()).last).toMatchObject({ event: 'worker', title: '查甲的' });

    await s.conversation.append({
      event: { type: 'plugin', plugin: 'fake' },
      text: `来自插件 fake：看看\nworker ${refs[0]}：已完成`,
    });
    const plugin = (await s.messages()).at(-1);
    expect(plugin).not.toHaveProperty('workerRef');
    expect(plugin).not.toHaveProperty('workerTitle');
    expect((await s.listed()).last).not.toHaveProperty('title');

    // 清理掉以后：没有标题，编号照给
    s.clock.advance(31 * 24 * 60 * minutes);
    await s.workers.start();
    const cleaned = (await s.messages()).find(({ id }) => id === event.id)!;
    expect(cleaned).toMatchObject({ workerRef: refs[0] });
    expect(cleaned).not.toHaveProperty('workerTitle');
  });
});

it('web.db 写不进去、读不出来：只记日志，派 worker、交结论、任务列表照常', async () => {
  const s = await setup(undefined, {
    main: [dispatch({ instructions }), say('查到了')],
    workers: { 查甲: [say(long.repeat(3))] },
  });
  const { gists } = s.service.webState;
  const broken = () => {
    throw new Error('disk I/O error');
  };
  for (const name of ['text', 'begin', 'finish', 'miss', 'remove'] as const) gists[name] = broken;
  const task = await s.create(long);
  expect(await s.titleOf(task)).toBeUndefined();
  expect((await s.chat()).parts.at(-1)).toMatchObject({ text: '查到了' });
  expect(s.panel.of<WorkerRow>('worker').at(-1)).toMatchObject({ status: 'completed' });
  expect(s.gist.requests).toEqual([]);
  expect(s.service.entries.filter(({ msg }) => msg === 'gist.failed').length).toBeGreaterThan(0);
  expect(JSON.stringify(s.service.entries)).not.toMatch(/西湖/);
});
