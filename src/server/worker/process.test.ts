import { afterEach, describe, expect, it, vi } from 'vitest';
import { TextAndImages, ToolError, type ToolContext } from '../../core/index.js';
import { openPanel, pngBytes, recordingLogger, stallingStorage, waitUntil } from '../test-kit.js';
import { noSummaries } from '../tool-summary.js';
import type {
  Hello,
  LivePart,
  LiveTool,
  MessagesResponse,
  ToolResultInfo,
  WorkerDetail,
  WorkerRow,
} from '../types.js';
import { createProcesses, storedStep } from './process.js';
import {
  background,
  call,
  cleanUp,
  concluded,
  dispatch,
  eventsIn,
  held,
  minutes,
  onCleanup,
  outputsOf,
  plain,
  refIn,
  refused,
  say,
  seconds,
  textOf,
  toBackground,
  type Running,
  type Step,
} from './test-workers.js';
import { openWorkersDb } from './workers-db.js';

// worker 的过程和给面板的：每一步存下来的样子、写不进去时、详情和中止的接口、历史消息里带着的那一行、worker 事件

afterEach(cleanUp);

const get = async <T>(s: Running, path: string): Promise<T> => {
  const response = await s.service.request(path);
  expect(response.status).toBe(200);
  return (await response.json()) as T;
};
const detailOf = (s: Running, ref: string) =>
  get<WorkerDetail>(s, `/api/workers/${encodeURIComponent(ref)}`);
const stop = (s: Running, ref: string) =>
  s.service.request(`/api/workers/${encodeURIComponent(ref)}/stop`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
/** 历史消息的接口里，派 worker 的各次调用的结果信息，照派出的先后 */
async function callsOf(s: Running): Promise<ToolResultInfo[]> {
  const { messages } = await get<MessagesResponse>(s, `/api/conversations/${s.id}/messages`);
  return messages.flatMap(({ tools }) => Object.values(tools));
}

describe('一步存成的样子', () => {
  const at = '2026-12-22T08:40:00.000Z';
  const tool = (index: number, less: Partial<LiveTool> = {}): LiveTool => ({
    type: 'tool',
    step: 3,
    callId: `c${index}`,
    name: 'fetch',
    input: '{"url":"https://example.com"}',
    startedAt: at,
    endedAt: at,
    ok: true,
    output: { text: '字'.repeat(2000), chars: 9000, truncated: true },
    ...less,
  });
  const sizeOf = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
  const limit = 100 * 1024;

  it('思考、文字最多留 4000 个字符，记着原来多长；没超的照原样', () => {
    const parts: LivePart[] = [
      { type: 'reasoning', step: 3, text: '想'.repeat(4001), startedAt: at, endedAt: at },
      { type: 'text', step: 3, text: '先查一下' },
      tool(1),
    ];
    expect(storedStep(3, parts)).toEqual({
      step: 3,
      parts: [
        { ...parts[0], text: '想'.repeat(4000), chars: 4001, truncated: true },
        { ...parts[1], chars: 4, truncated: false },
        parts[2],
      ],
    });
  });

  it('整步超过 100 KB：从最后一个工具往前去掉结果的文字，标着截短，够了就停', () => {
    const step = storedStep(
      3,
      Array.from({ length: 30 }, (_, index) => tool(index)),
    );
    expect(sizeOf(step)).toBeLessThanOrEqual(limit);
    const kept = step.parts.map((part) => part.type === 'tool' && part.output!.text !== '');
    const firstEmpty = kept.indexOf(false);
    expect(firstEmpty).toBeGreaterThan(10);
    expect(kept.slice(firstEmpty)).not.toContain(true);
    expect(step.parts.at(-1)).toEqual(
      tool(29, { output: { text: '', chars: 9000, truncated: true } }),
    );
    expect(step.omitted).toBeUndefined();
  });

  it('去掉结果还不够：再去掉参数；仍不够才去掉末尾的几段，记下几段', () => {
    const long = { input: `{"q":"${'字'.repeat(1990)}"}` };
    const inputs = storedStep(
      3,
      Array.from({ length: 30 }, (_, index) => tool(index, long)),
    );
    expect(sizeOf(inputs)).toBeLessThanOrEqual(limit);
    expect(inputs.parts).toHaveLength(30);
    expect(inputs.parts[0]).toMatchObject(long);
    expect(inputs.parts.at(-1)).toMatchObject({ input: '…' });

    const many = storedStep(
      3,
      Array.from({ length: 1000 }, (_, index) => tool(index)),
    );
    expect(sizeOf(many)).toBeLessThanOrEqual(limit);
    expect(many.omitted).toBeGreaterThan(0);
    expect(many.parts.length + many.omitted!).toBe(1000);
  });
});

describe('写库', () => {
  const worker = { workerId: 'w1', conversationId: 'c1', replyId: 'r1', ref: 'a3f9c2' };
  const locked = Object.assign(new Error('database is locked'), {
    errcode: 5,
    errstr: 'database is locked',
  });
  const full = Object.assign(new Error('写不进去'), { errcode: 13, errstr: 'database is full' });

  /** 走完两步；addStep 依次照 results 失败，用完了就写得进去 */
  async function twoSteps(...results: Error[]) {
    vi.useFakeTimers();
    onCleanup(() => vi.useRealTimers());
    const written: number[] = [];
    const { logger, entries } = recordingLogger();
    const processes = createProcesses({
      db: {
        addStep(_workerId, step) {
          const error = results.shift();
          if (error) throw error;
          written.push(step);
        },
        stepsOf: () => [],
        lastStep: () => undefined,
      },
      logger,
      now: () => new Date(),
      redact: (text) => text,
      summarize: noSummaries,
    });
    const watcher = processes.watch(worker, () => {});
    for (const step of [1, 2]) {
      watcher.begin(step);
      const attempt = watcher.attempt(step);
      attempt({ type: 'text-start', id: 't' });
      attempt({ type: 'text-delta', id: 't', delta: `私密的第 ${step} 步` });
      watcher.done(step, [attempt]);
    }
    processes.end(worker.workerId);
    // 流里只记下：这时还没有写，但已经看得到
    expect(written).toEqual([]);
    expect(processes.steps('w1').map(({ step }) => step)).toEqual([1, 2]);
    expect(processes.progress('w1')).toEqual({ step: 2 });
    return { written, entries, processes };
  }

  it('库被别的进程锁着：过一秒再写，次序不变；一直锁着就不要这一步了，接着写下一步', async () => {
    const once = await twoSteps(locked);
    await vi.advanceTimersByTimeAsync(1100);
    expect(once.written).toEqual([1, 2]);
    expect(once.entries).toEqual([]);

    const always = await twoSteps(locked, locked, locked);
    await vi.advanceTimersByTimeAsync(3000);
    expect(always.written).toEqual([2]);
    expect(always.entries).toHaveLength(1);
  });

  it('写不进去：一步只记一行，有编号、第几步和错误的种类，没有内容；退出时不等锁', async () => {
    const { written, entries, processes } = await twoSteps(full, locked);
    const closed = processes.close();
    await vi.advanceTimersByTimeAsync(10);
    await closed;
    expect(written).toEqual([]);
    const fields = {
      conversationId: 'c1',
      replyId: 'w1',
      parentReplyId: 'r1',
      ref: 'a3f9c2',
    };
    expect(entries).toEqual([
      {
        level: 'error',
        msg: 'worker.step_failed',
        fields: { ...fields, step: 1, errorType: 'database is full' },
      },
      {
        level: 'error',
        msg: 'worker.step_failed',
        fields: { ...fields, step: 2, errorType: 'database is locked' },
      },
    ]);
  });

  it('退出时等排着的写完', async () => {
    const db = openWorkersDb(':memory:');
    let tries = 0;
    const s = await background(
      { main: [dispatch({ instructions: '查甲' })], workers: { 查甲: [say('甲是乙')] } },
      {
        workersDb: {
          ...db,
          addStep(...args) {
            if (++tries === 1) throw locked;
            db.addStep(...args);
          },
        },
      },
    );
    await s.chat();
    await waitUntil(() => tries === 1);
    s.workers.close();
    await s.workers.settled();
    expect(tries).toBe(2);
    expect(s.service.entries.filter(({ level }) => level === 'error')).toEqual([]);
  });

  it('整个库都写不进去：结论照常交给她', async () => {
    const db = openWorkersDb(':memory:');
    const s = await background(
      {
        main: [dispatch({ instructions: '查甲' }), say('甲是乙')],
        workers: { 查甲: [call(['alpha', {}]), say('私密的结论')] },
      },
      {
        workersDb: {
          ...db,
          addStep: () => {
            throw full;
          },
          end: () => {
            throw full;
          },
        },
      },
    );
    expect(outputsOf(await s.chat())).toEqual([concluded('私密的结论')]);
    await waitUntil(
      () => s.service.entries.filter(({ msg }) => msg === 'worker.step_failed').length === 2,
    );
    const failures = s.service.entries.filter(({ level }) => level === 'error');
    expect(failures.map(({ msg }) => msg).sort()).toEqual([
      'worker.record_failed',
      'worker.step_failed',
      'worker.step_failed',
    ]);
    expect(JSON.stringify(failures)).not.toContain('私密');
  });
});

describe('详情', () => {
  it('每一步的思考、文字、工具调用：显示名、摘要、结果、图片、报错（抹掉密钥）；连同工作说明、结论、文件；要登录，编号照原来的认法', async () => {
    const key = 'sk-very-secret-key';
    const thinking: Step = [
      { type: 'reasoning-start', id: 'r' },
      { type: 'reasoning-delta', id: 'r', delta: '先想想' },
      { type: 'reasoning-end', id: 'r' },
      ...call(['look', {}], ['broken', {}]),
    ];
    const s = await background(
      {
        main: [dispatch({ instructions: '查甲\n写成文件' }), say('好')],
        workers: {
          查甲: [
            thinking,
            call(['save_text_file', { files: [{ filename: '甲.md', content: '甲' }] }]),
            say('甲是乙'),
          ],
        },
      },
      {
        env: { LUOLI_API_KEY: key },
        tools: [
          {
            ...plain(
              'look',
              () =>
                new TextAndImages({
                  text: '一张图',
                  images: [{ data: pngBytes(4, 3), mediaType: 'image/png' }],
                }),
            ),
            title: '看图',
            summary: ({ output }) => (output === undefined ? '看' : `看到${String(output)}`),
          },
          plain('broken', () => {
            throw new ToolError(`401 ${key}\n第二行`);
          }),
        ],
      },
    );
    const reply = await s.chat();
    const [info] = await callsOf(s);
    const { ref } = info!.worker!;
    const detail = await detailOf(s, ref);
    const [first, second, third] = detail.steps;

    expect(detail).toMatchObject({
      ref,
      conversationId: s.id,
      replyId: reply.id,
      excerpt: '查甲 写成文件',
      instructions: '查甲\n写成文件',
      status: 'completed',
      step: 3,
      usage: { output: 6 },
      conclusion: '甲是乙',
      files: [
        {
          name: '甲.md',
          mediaType: 'text/markdown',
          bytes: 3,
          ref: expect.stringMatching(/^#/) as string,
        },
      ],
    });
    expect(detail.steps.map(({ step }) => step)).toEqual([1, 2, 3]);
    expect(first!.parts).toMatchObject([
      {
        type: 'reasoning',
        text: '先想想',
        chars: 3,
        truncated: false,
        endedAt: expect.any(String) as string,
      },
      {
        type: 'tool',
        name: 'look',
        title: '看图',
        summary: '看到一张图',
        input: '{}',
        ok: true,
        output: { text: '一张图', truncated: false },
        images: [{ src: expect.stringMatching(/^\/api\/files\//) as string, width: 4, height: 3 }],
      },
      { type: 'tool', name: 'broken', ok: false, error: '401 ***' },
    ]);
    expect(second!.parts).toMatchObject([{ type: 'tool', name: 'save_text_file', ok: true }]);
    expect(third!.parts).toMatchObject([{ type: 'text', text: '甲是乙' }]);
    expect(detail).toMatchObject(info!.worker!);

    expect((await detailOf(s, ref.slice(1).toUpperCase())).ref).toBe(ref);
    for (const missing of ['ffffff', '甲']) {
      expect((await s.service.request(`/api/workers/${encodeURIComponent(missing)}`)).status).toBe(
        404,
      );
    }
    expect((await s.service.bare(`/api/workers/${ref.slice(1)}`)).status).toBe(401);
  });

  it('失败的写着原因，做过的几步都在', async () => {
    const s = await background({
      main: [dispatch({ instructions: '查甲' })],
      workers: { 查甲: [call(['alpha', {}]), refused(400)] },
    });
    await s.chat();
    const [info] = await callsOf(s);
    expect(await detailOf(s, info!.worker!.ref)).toMatchObject({
      status: 'failed',
      error: '请求模型失败（状态码 400）',
      step: 1,
      steps: [{ step: 1, parts: [{ name: 'alpha', ok: true }] }],
    });
  });

  it('清理掉以后：查不到，历史里那次调用也不带了', async () => {
    const s = await background({ main: [dispatch({ instructions: '查甲' })] });
    await s.chat();
    const [info] = await callsOf(s);
    s.clock.advance(31 * 24 * 60 * minutes);
    await s.workers.start();

    expect((await callsOf(s))[0]!.worker).toBeUndefined();
    expect((await s.service.request(`/api/workers/${info!.worker!.ref.slice(1)}`)).status).toBe(
      404,
    );
  });
});

describe('worker 事件', () => {
  it('开始时推一次，之后一秒最多一次，结束时马上推；后来才连上的，hello 里有正在做的那一行', async () => {
    const [quick, working, last] = [held(), held(), held(say('甲是乙'))];
    const s = await background(
      {
        main: [dispatch({ instructions: '查甲' }), say('稍后')],
        workers: { 查甲: [call(['stuck', {}], ['quick', {}]), last.step] },
      },
      {
        tools: [
          { ...plain('stuck', working.step), title: '慢工具' },
          { ...plain('quick', quick.step), title: '快工具' },
        ],
      },
    );
    const connect = () => openPanel(s.service.request, onCleanup);
    const panel = await connect();
    const rows = () => panel.of<WorkerRow>('worker');
    const seen = () => rows().map(({ status, step, tool }) => [status, step, tool?.title]);
    const replying = s.chat();
    await waitUntil(quick.reached);
    await waitUntil(() => rows().length === 1);
    expect(seen()).toEqual([['running', undefined, undefined]]);

    await s.advance(1 * seconds);
    await waitUntil(() => rows().length === 2);
    expect(seen()[1]).toEqual(['running', 1, '快工具']);
    const late = await connect();
    expect((late.received[0]!.data as Hello).workers).toEqual([rows()[1]]);

    // 过了一秒才变的，当场就推
    await s.advance(1 * seconds);
    quick.open();
    await waitUntil(() => rows().length === 3);
    expect(seen()[2]).toEqual(['running', 1, '慢工具']);

    await s.advance(58 * seconds);
    await replying;
    await waitUntil(() => rows().length === 4);
    expect(seen()[3]).toEqual(['background', 1, '慢工具']);

    // 工具结束、进到下一步合成一次
    working.open();
    await waitUntil(last.reached);
    await s.advance(1 * seconds);
    await waitUntil(() => rows().length === 5);
    expect(seen()[4]).toEqual(['background', 2, undefined]);

    last.open();
    await waitUntil(() => rows().length === 6);
    expect(rows()[5]).toMatchObject({
      status: 'completed',
      step: 2,
      endedAt: s.clock.now().toISOString(),
    });
    await s.told();
    await s.advance(1 * minutes);
    expect(rows()).toHaveLength(6);
    expect(late.of('worker')).toEqual(rows().slice(2));
    expect(((await connect()).received[0]!.data as Hello).workers).toEqual([]);
  });
});

describe('在面板上中止', () => {
  it('还在等的：她那次调用报错，接着把话回完；做到一半的那一步留着；已经结束的、没有的中止不了', async () => {
    const working = held();
    let aborted = false;
    const s = await background(
      {
        main: [dispatch({ instructions: '查甲' }), say('被中止了')],
        workers: { 查甲: [call(['stuck', {}])] },
      },
      {
        tools: [
          plain('stuck', (ctx: ToolContext) => {
            ctx.abortSignal.addEventListener('abort', () => (aborted = true));
            return working.step();
          }),
        ],
      },
    );
    const panel = await openPanel(s.service.request, onCleanup);
    const replying = s.chat();
    await waitUntil(working.reached);
    const { ref } = panel.of<WorkerRow>('worker')[0]!;
    // 没走完的那一步也看得到
    const [running] = (await detailOf(s, ref)).steps;
    expect(running).toMatchObject({ step: 1, parts: [{ name: 'stuck', input: '{}' }] });
    expect(running!.parts[0]).not.toHaveProperty('endedAt');
    const response = await stop(s, ref);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ref, status: 'aborted' });
    const reply = await replying;

    expect(outputsOf(reply)).toEqual(['worker 已在面板上被中止，没有结论。不要自行重新分派。']);
    expect(textOf(reply)).toBe('被中止了');
    expect(aborted).toBe(true);
    expect(await detailOf(s, ref)).toMatchObject({
      status: 'aborted',
      steps: [{ step: 1, parts: [{ name: 'stuck', ok: false, error: '工具调用未完成' }] }],
    });
    expect((await callsOf(s))[0]!.worker).toMatchObject({ ref, status: 'aborted', step: 1 });
    expect(panel.of<WorkerRow>('worker').at(-1)).toMatchObject({ status: 'aborted', step: 1 });
    expect(await s.events()).toEqual([]);
    expect((await stop(s, ref)).status).toBe(409);
    expect((await stop(s, 'ffffff')).status).toBe(404);
  });

  it('后台的：写进会话让她知道，不叫她来说；同一批里别的照常来说，最后结束的是被中止的也一样', async () => {
    const [a, b, c] = [held(), held(say('乙的结论')), held()];
    const s = await background({
      main: [
        dispatch({ instructions: '查甲' }, { instructions: '查乙' }, { instructions: '查丙' }),
        say('稍后'),
      ],
      workers: { 查甲: [a.step], 查乙: [b.step], 查丙: [c.step] },
    });
    const { refs } = await toBackground(s, 3);
    const twice = await Promise.all([stop(s, refs[0]!), stop(s, refs[0]!)]);
    expect(twice.map(({ status }) => status)).toEqual([200, 409]);
    await waitUntil(async () => (await s.events()).length === 1);
    await s.advance(1 * minutes);

    const [event] = await s.events();
    expect(textOf(event)).toBe(
      `以下 worker 已在面板上被中止，不会有结论。无需主动告知用户；用户问起这些 worker 时据此回答，不要自行重新分派。\n\nworker ${refs[0]}\n工作说明：查甲`,
    );
    expect(event!.metadata!.event).toEqual({ type: 'worker-stopped' });
    expect(s.requests().main).toHaveLength(2);

    b.open();
    await waitUntil(async () => (await detailOf(s, refs[1]!)).status === 'completed');
    expect((await stop(s, refs[2]!)).status).toBe(200);
    await waitUntil(() => s.requests().main.length === 3);
    await waitUntil(s.idle);
    const told = (await s.events()).map(textOf).filter((text) => text.startsWith('worker 已结束'));
    expect(told).toHaveLength(1);
    expect(told[0]).toContain('共 1 个');
    expect(refIn(told[0])).toBe(refs[1]);
    expect(eventsIn(s.requests().main.at(-1)!)).toContainEqual(
      expect.stringContaining('已在面板上被中止'),
    );
  });

  it('整批都中止，她正在回复别的：各写一条，回复完也不补一次', async () => {
    const [a, b, busy] = [held(), held(), held()];
    const main: Step[] = [
      dispatch({ instructions: '查甲' }, { instructions: '查乙' }),
      say('稍后'),
    ];
    const s = await background(
      { main, workers: { 查甲: [a.step], 查乙: [b.step] } },
      { tools: [plain('busy', busy.step)] },
    );
    const { refs } = await toBackground(s, 2);
    main.push(call(['busy', {}]), say('回完了'));
    const replying = s.chat('别的事');
    await waitUntil(busy.reached);
    for (const ref of refs) expect((await stop(s, ref)).status).toBe(200);
    await waitUntil(async () => (await s.events()).length === 2);
    busy.open();
    await replying;
    await s.advance(1 * minutes);

    expect((await s.events()).map((event) => refIn(textOf(event)))).toEqual(refs);
    expect(s.requests().main).toHaveLength(4);
    expect((await s.list()).filter(({ role }) => role === 'assistant').map(textOf)).toEqual([
      '稍后',
      '回完了',
    ]);
  });

  it('别的已经排着、她这次读历史时读到了，回复途中中止一个：写进去的那条不让她再回一次', async () => {
    const [a, b, busy] = [held(say('甲是乙')), held(), held()];
    const { storage, stall } = stallingStorage();
    const main: Step[] = [
      dispatch({ instructions: '查甲' }),
      say('稍后'),
      dispatch({ instructions: '查乙' }),
      say('稍后'),
      call(['busy', {}]),
      say('做完了，甲是乙'),
    ];
    const s = await background(
      { main, workers: { 查甲: [a.step], 查乙: [b.step] } },
      { storage, tools: [plain('busy', busy.step)] },
    );
    await toBackground(s, 1);
    const { refs } = await toBackground(s, 1);
    const reading = stall();
    const asking = s.chat('甲好了吗');
    await waitUntil(reading.reached);
    a.open();
    await waitUntil(async () => (await s.events()).length === 1);
    await s.service.tasks!.settled();
    reading.open();
    await waitUntil(busy.reached);
    expect((await stop(s, refs[0]!)).status).toBe(200);
    await waitUntil(async () => (await s.events()).length === 2);
    busy.open();
    await asking;

    expect(s.requests().main).toHaveLength(6);
  });

  it.each([
    ['还在等的', false],
    ['后台的', true],
  ])('正好在它做完的那一刻点（%s）：算已经结束，结论照常交给她，不写中止', async (_name, later) => {
    const slow = held(say('甲是乙'));
    const db = openWorkersDb(':memory:');
    const results: unknown[] = [];
    const s: Running = await background(
      {
        main: [dispatch({ instructions: '查甲' }), say('稍后')],
        workers: { 查甲: [slow.step] },
      },
      {
        workersDb: {
          ...db,
          end(ref, ...rest) {
            results.push(s.workers.panel.stop(ref));
            return db.end(ref, ...rest);
          },
        },
      },
    );
    const replying = later ? toBackground(s, 1) : s.chat();
    await waitUntil(slow.reached);
    if (later) await replying;
    slow.open();
    if (later) await s.told();
    await replying;
    await s.advance(1 * minutes);

    expect(results).toEqual([{ ok: false, reason: 'ended' }]);
    const [info] = await callsOf(s);
    expect(await detailOf(s, info!.worker!.ref)).toMatchObject({
      status: 'completed',
      conclusion: '甲是乙',
    });
    const events = (await s.events()).map(textOf);
    if (later) expect(events).toEqual([expect.stringMatching(/^worker 已结束，共 1 个。/)]);
    else {
      expect(events).toEqual([]);
      expect(outputsOf((await s.list()).at(-1)!)).toEqual([concluded('甲是乙')]);
    }
  });
});
