import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { type ToolContext, type Trigger } from '../../core/index.js';
import type { SettingsResponse } from '../types.js';
import { gate, waitUntil } from '../test-kit.js';
import {
  alice,
  bob,
  call,
  cleanUp,
  concluded,
  dispatch,
  namesOf,
  outputsOf,
  plain,
  refused,
  say,
  scripted,
  setup,
  type Step,
} from './test-workers.js';
import { workerEventNote } from './texts.js';

// 分派 worker（run_worker）：派、做完、中止、记账、上限、是谁要求的。她和 worker 各有哪些工具、她自己查的次数见
// arrange.test.ts

afterEach(cleanUp);

describe('派一个 worker', () => {
  it('worker 只看得到工作说明；结论前加一行说明交给她，全文进历史；她接着回答', async () => {
    const model = scripted({
      main: [dispatch({ instructions: '查甲' }), say('甲是乙')],
      workers: { 查甲: [call(['alpha', {}]), say('结论：甲是乙')] },
    });
    const { round, requests } = await setup({ model });

    const reply = await round();

    const { main, workers } = requests();
    expect(main).toHaveLength(2);
    expect(workers).toHaveLength(2);
    expect(workers[0]!.prompt).toHaveLength(2);
    expect(JSON.stringify(workers[0]!.prompt)).toContain('查甲');
    expect(JSON.stringify(workers[0]!.prompt)).not.toContain('帮我查查');
    expect(JSON.stringify(workers[0]!.prompt)).not.toContain('读书会');
    expect(outputsOf(reply)).toEqual([concluded('结论：甲是乙')]);
    expect(JSON.stringify(main[1]!.prompt.at(-1))).toContain('结论：甲是乙');
    expect(reply.parts.at(-1)).toMatchObject({ type: 'text', text: '甲是乙' });
  });

  it('同一步里派三个：同时执行，各自拿到自己的结论；一个失败不影响别的', async () => {
    const all = gate();
    let running = 0;
    const together = (step: Step) => async () => {
      if (++running === 3) all.open();
      await all.promise;
      return step;
    };
    const model = scripted({
      main: [
        dispatch({ instructions: '查甲' }, { instructions: '查乙' }, { instructions: '查丙' }),
      ],
      workers: {
        查甲: [together(say('甲的结论'))],
        查乙: [together(refused(403))],
        查丙: [together(say('丙的结论'))],
      },
    });
    const { round, store } = await setup({ model });

    const reply = await round();

    expect(outputsOf(reply)).toEqual([
      concluded('甲的结论'),
      expect.stringContaining('403') as string,
      concluded('丙的结论'),
    ]);
    const rows = (await store.calls()).filter(({ purpose }) => purpose === 'worker');
    expect(rows.map(({ outcome }) => outcome).sort()).toEqual(['completed', 'completed', 'failed']);
    expect(new Set(rows.map(({ replyId }) => replyId)).size).toBe(3);
  });

  it('工作说明超过 4000 字、是空的：报错，不派', async () => {
    const model = scripted({
      main: [dispatch({ instructions: '查'.repeat(4012) }, { instructions: ' \n' })],
    });
    const { round, requests } = await setup({ model });

    const [tooLong, empty] = outputsOf(await round());
    expect(tooLong).toContain('4012');
    expect(tooLong).toContain('12 字');
    expect(empty).toBe('工作说明不能为空');
    expect(requests().workers).toHaveLength(0);
  });
});

describe('worker 的工具', () => {
  it('开关关着的、记忆和图像描述生成的总开关关着时它们的工具、回复前的钩子去掉的，worker 也没有', async () => {
    const model = scripted({ main: [dispatch({ instructions: '查甲' })] });
    const { round, requests } = await setup({
      model,
      tools: [plain('alpha'), plain('beta'), plain('gamma')],
      env: {
        LUOLI_TOOL_ALPHA: 'off',
        LUOLI_MEMORY: 'off',
        LUOLI_IMAGE_CAPTIONS: 'off',
      },
      removeTools: ['beta', 'list_tasks'],
    });
    await round();

    expect(namesOf(requests().workers[0])).toEqual([
      'gamma',
      'create_task',
      'cancel_task',
      'update_task',
      'save_file',
      'save_text_file',
    ]);
  });
});

describe('开关 LUOLI_WORKER', () => {
  it('默认开：分派、中止两个工具排在最后，格式说明里多一句；运行中关掉，下一次回复就都没有，别的照旧；恢复又有', async () => {
    const model = scripted({ main: [] });
    const { round, requests, patch, service } = await setup({ model, env: { LUOLI_WORKER: '' } });
    await round();
    await patch({ LUOLI_WORKER: false });
    await round();
    await patch({ LUOLI_WORKER: null });
    await round();

    const [on, off, again] = requests().main;
    expect(namesOf(on)).toEqual([...namesOf(off), 'run_worker', 'stop_worker']);
    const others = (options: typeof on) =>
      options!.tools!.filter(({ name }) => name !== 'send_file' && !name.endsWith('_worker'));
    expect(others(on)).toEqual(others(off));
    expect(again!.tools).toEqual(on!.tools);
    const [withNote, without] = [on, off].map((options) => String(options!.prompt[0]!.content));
    expect(withNote).toContain(workerEventNote);
    expect(withNote!.replace(`\n${workerEventNote}`, '')).toBe(without);

    const settings = (await (await service.request('/api/settings')).json()) as SettingsResponse;
    expect(settings.items.find(({ name }) => name === 'LUOLI_WORKER')).toMatchObject({
      kind: 'switch',
      value: true,
      default: true,
    });
  });
});

describe('中止', () => {
  it('回复被中止：它派的 worker 跟着中止，执行中的工具收到中止；settled 等到 worker 记完账', async () => {
    let seen: ToolContext | undefined;
    const stuck = plain('stuck', (ctx) => {
      seen = ctx;
      return new Promise(() => {});
    });
    const model = scripted({
      main: [dispatch({ instructions: '查甲' })],
      workers: { 查甲: [call(['stuck', {}])] },
    });
    const { round, store, service } = await setup({ model, tools: [stuck] });
    const controller = new AbortController();
    const replying = round({ triggers: [alice], abortSignal: controller.signal });
    await waitUntil(() => seen !== undefined);
    controller.abort();

    const reply = await replying;
    expect(reply.metadata).toMatchObject({ aborted: true });
    expect(seen!.abortSignal.aborted).toBe(true);
    await service.workers!.settled();
    const rows = await store.calls();
    expect(rows.map(({ purpose, outcome }) => [purpose, outcome]).sort()).toEqual([
      ['reply', 'aborted'],
      ['worker', 'aborted'],
    ]);
  });
});

describe('记账', () => {
  it('worker 的调用记在它自己的 id 下；她的消息里两份用量分开；回复数、耗时不算 worker，今日的总数算上', async () => {
    const model = scripted({
      main: [dispatch({ instructions: '查甲' }, { instructions: '查乙' })],
      workers: { 查甲: [call(['alpha', {}]), say('甲')], 查乙: [refused(403)] },
    });
    const { round, store, service } = await setup({ model });

    const reply = await round();

    // mock 模型每次请求报输入 10、输出 2（test-kit 的 finish）；失败的那个没有结论，不算进去
    const calls = await store.calls();
    const own = calls.find(({ purpose }) => purpose === 'reply')!;
    const done = calls.find((row) => row.purpose === 'worker' && row.outcome === 'completed')!;
    expect(own.replyId).toBe(reply.id);
    expect(done.replyId).not.toBe(reply.id);
    expect(done).toMatchObject({ steps: 2, toolCalls: 1 });
    expect(reply.metadata!.usage).toMatchObject({
      input: own.inputTokens,
      output: own.outputTokens,
    });
    expect(reply.metadata!.toolUsage).toMatchObject({
      input: done.inputTokens,
      output: done.outputTokens,
    });
    expect((await store.toolCalls()).map(({ replyId, tool }) => [replyId, tool]).sort()).toEqual(
      [
        [reply.id, 'run_worker'],
        [reply.id, 'run_worker'],
        [done.replyId, 'alpha'],
      ].sort(),
    );

    const summary = await service.storage.callSummary('2000-01-01T00:00:00.000Z');
    expect(summary).toMatchObject({
      replies: 1,
      failedReplies: 0,
      inputTokens: own.inputTokens! + done.inputTokens!,
      tokensByPurpose: { worker: { inputTokens: done.inputTokens } },
    });
  });
});

describe('上限合在一起算', () => {
  const add = (from: number, count: number) =>
    call(
      ...Array.from({ length: count }, (_, i): [string, unknown] => [
        'add_memory',
        { content: `第 ${from + i} 条` },
      ]),
    );

  it('一次回复最多改 10 条记忆：她改了 6 条，worker 再改 5 条，第 11 条被拒', async () => {
    const model = scripted({
      main: [add(1, 6), dispatch({ instructions: '记住这些' })],
      workers: { 记住这些: [add(7, 5)] },
    });
    const { round, service, id, store } = await setup({ model });
    await round();

    expect(await service.storage.listMemories(id)).toHaveLength(10);
    const rows = await store.toolCalls();
    expect(rows.filter(({ tool }) => tool === 'add_memory').map(({ outcome }) => outcome)).toEqual([
      ...Array<string>(10).fill('completed'),
      'failed',
    ]);
  });
});

describe('检索历史、查看原图的上限合在一起算', () => {
  const search = (count: number) =>
    Array.from({ length: count }, (): [string, unknown] => ['search_history', { query: '香山' }]);
  const png = (seed: number) => ({
    data: Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, seed]),
    mediaType: 'image/png',
  });
  const refOf = ({ data }: { data: Uint8Array }) =>
    `#${createHash('sha256').update(data).digest('hex').slice(0, 8)}`;
  const view = (...refs: string[]): [string, unknown] => ['get_original_image', { ids: refs }];
  /** 这个工具执行完、出错的各几次（同时执行的谁先结束不一定） */
  const outcomesOf = async (store: Awaited<ReturnType<typeof setup>>['store'], name: string) => {
    const rows = (await store.toolCalls()).filter(({ tool }) => tool === name);
    const count = (wanted: string) => rows.filter(({ outcome }) => outcome === wanted).length;
    return { completed: count('completed'), failed: count('failed') };
  };

  it('检索历史合计 8 次：她 5 次，worker 再 4 次，第 9 次被拒', async () => {
    const model = scripted({
      main: [call(...search(5)), dispatch({ instructions: '翻旧账' })],
      workers: { 翻旧账: [call(...search(4))] },
    });
    const { round, store } = await setup({ model, history: true });
    await round();

    expect(await outcomesOf(store, 'search_history')).toEqual({ completed: 8, failed: 1 });
  });

  it('原图合计 10 张；她看过的 worker 还能看，同时做的两个 worker 各看各的，自己看过的不再给', async () => {
    const images = Array.from({ length: 9 }, (_, i) => png(i + 1));
    const refs = images.map(refOf);
    const [first, second] = [refs[0]!, refs[1]!];
    const model = scripted({
      main: [
        // 6 张
        call(view(...refs.slice(0, 5)), view(refs[5]!)),
        // 两个 worker 各看她看过的一张、再看一次；到 8 张
        dispatch({ instructions: '看图甲' }, { instructions: '看图乙' }),
        // 还剩 2 张
        dispatch({ instructions: '看图丙' }),
      ],
      workers: {
        看图甲: [call(view(first)), call(view(first))],
        看图乙: [call(view(first)), call(view(first))],
        看图丙: [call(view(first, second, refs[6]!)), say('看完了')],
      },
    });
    const { conversation, round, requests, store } = await setup({ model });
    await conversation.append({ author: alice.author, files: images.slice(0, 5) });
    await conversation.append({ author: alice.author, files: images.slice(5) });
    await round();

    // 她两次、两个 worker 各成一次、最后那个一次；两个 worker 第二次都是看过的
    expect(await outcomesOf(store, 'get_original_image')).toEqual({ completed: 5, failed: 2 });
    // 最后一个 worker 要三张，只剩两张
    const last = JSON.stringify(requests().workers.at(-1)!.prompt.at(-1));
    expect(last).toContain(`已附上 2 张原图：${first}、${second}`);
    expect(last).toContain('已达上限');
  });
});

describe('是谁要求的', () => {
  // 明天（本机时区）的一次性任务
  const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const [month, day] = [tomorrow.getMonth() + 1, tomorrow.getDate()].map((n) =>
    String(n).padStart(2, '0'),
  );
  const at = `${tomorrow.getFullYear()}-${month}-${day} 23:59`;
  const task = { action: '提醒交周报', kind: 'once', at };

  it('worker 创建任务的那一步断了：那次没有创建，重做时创建，任务只有一个，结论照常交给她', async () => {
    const model = scripted({
      main: [dispatch({ instructions: '建任务' })],
      workers: {
        建任务: [
          [{ type: 'error', error: new Error('有一段坏了') }, ...call(['create_task', task])],
          call(['create_task', task]),
          say('提醒交周报的任务已创建'),
        ],
      },
    });
    const { round, requests, service, id, store } = await setup({ model });
    await round();

    const tasks = await service.storage.listTasks({ conversationId: id });
    expect(tasks.map(({ action }) => action)).toEqual(['提醒交周报']);
    const { main, workers } = requests();
    expect(workers).toHaveLength(3);
    expect(workers[1]!.prompt).toEqual(workers[0]!.prompt);
    expect(workers[2]!.prompt.at(-1)).toMatchObject({
      role: 'tool',
      content: [
        {
          toolName: 'create_task',
          output: { value: expect.stringContaining(tasks[0]!.ref) as string },
        },
      ],
    });
    expect(JSON.stringify(main[1]!.prompt.at(-1))).toContain('提醒交周报的任务已创建');
    expect((await store.calls()).filter(({ purpose }) => purpose === 'worker')).toMatchObject([
      { outcome: 'completed', attempts: 3, steps: 2, toolCalls: 1 },
    ]);
  });

  it('几个人一起触发：requested_by 写了谁，就只把谁的交给 worker；uid、名字都认', async () => {
    const model = scripted({
      main: [
        dispatch(
          { instructions: '建任务甲', requested_by: 'u-bob' },
          { instructions: '建任务乙', requested_by: 'Alice' },
        ),
      ],
      workers: {
        建任务甲: [call(['create_task', { ...task, action: '甲' }])],
        建任务乙: [call(['create_task', { ...task, action: '乙' }])],
      },
    });
    const { round, service, id } = await setup({ model });
    await round({ triggers: [alice, bob] });

    const tasks = await service.storage.listTasks({ conversationId: id });
    expect(
      Object.fromEntries(tasks.map(({ action, source }) => [action, source.author.name])),
    ).toEqual({ 甲: 'Bob', 乙: 'Alice' });
  });

  it('没写时全部交下去；写了认不出的人：报错，不派', async () => {
    let triggers: readonly Trigger[] | undefined;
    const alpha = plain('alpha', (ctx) => {
      triggers = ctx.triggers;
      return '好';
    });
    const model = scripted({
      main: [
        dispatch({ instructions: '查甲' }),
        dispatch({ instructions: '查乙', requested_by: 'Carol' }),
      ],
      workers: { 查甲: [call(['alpha', {}])] },
    });
    const { round, requests } = await setup({ model, tools: [alpha] });
    const reply = await round({ triggers: [alice, bob] });

    expect(triggers).toEqual([alice, bob]);
    expect(outputsOf(reply)[1]).toBe(
      'requested_by 与本次触发的人不匹配：Alice（uid u-alice）、Bob（uid u-bob）',
    );
    expect(requests().workers).toHaveLength(2);
  });
});
