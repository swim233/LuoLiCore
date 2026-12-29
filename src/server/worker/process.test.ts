import { afterEach, describe, expect, it } from 'vitest';
import { TextAndImages, ToolError, type ToolContext } from '../../core/index.js';
import { openPanel, pngBytes, waitUntil } from '../test-kit.js';
import type { Hello, MessagesResponse, ToolResultInfo, WorkerDetail, WorkerRow } from '../types.js';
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
  say,
  seconds,
  textOf,
  toBackground,
  type Running,
  type Step,
} from './test-workers.js';
import { openWorkersDb } from './workers-db.js';

// worker 的过程和给面板的：写不进去时、详情和中止的接口、历史消息里带着的那一行、worker 事件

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

describe('写库', () => {
  const full = Object.assign(new Error('写不进去'), { errcode: 13, errstr: 'database is full' });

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
});
