import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it } from 'vitest';
import { createMemoryStorage, type Storage } from '../../core/index.js';
import { fixture, testPrompts } from '../../core/test-prompts.js';
import { answer, fakeClock, finish, recordingLogger, testRefs } from '../test-kit.js';
import { createMemoryMerging, startMemoryMergeSchedule, type MergeNotice } from './merge.js';
import { createMemoryService } from './service.js';
import { memorySharing } from './shared.js';

// 几个会话的记忆合并以后整理一次（ADR-0042）：什么时候做、每一种结束以后记忆和「做没做完、试过几次」是什么样。检查和写入
// 同合并往事，在 merge.test.ts；接口和事件在 shared.test.ts；请求怎么拼在 src/core/memory-merge.test.ts

const t0 = '2026-12-19T00:30:00.000Z';
const alice = '1001';

const cleanups: Array<() => Promise<unknown> | unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

type StreamResult = Awaited<ReturnType<MockLanguageModelV4['doStream']>>;
type StreamPart = StreamResult['stream'] extends ReadableStream<infer P> ? P : never;

/** 一次请求怎么回：照原样输出，遇到 hang 就停在那里等中止；出错；先做完一件事再照它的结果回 */
type Step = Array<StreamPart | 'hang'> | Error | (() => Promise<StreamPart[]>);

let calls = 0;
/** 她在一步里调一次 merge_memories，给几份就一起调几次 */
const submit = (...inputs: unknown[]): StreamPart[] => [
  ...inputs.map((input): StreamPart => ({
    type: 'tool-call',
    toolCallId: `call-${++calls}`,
    toolName: 'merge_memories',
    input: JSON.stringify(input),
  })),
  finish('tool-calls') as StreamPart,
];
const declined = answer('无需整理') as StreamPart[];

function scripted(steps: Step[]) {
  return new MockLanguageModelV4({
    doStream: async ({ abortSignal }) => {
      const step = steps.shift();
      if (step === undefined) throw new Error('mock 模型没有更多脚本');
      if (step instanceof Error) throw step;
      const chunks = typeof step === 'function' ? await step() : step;
      return {
        stream: new ReadableStream<StreamPart>({
          start(controller) {
            for (const chunk of chunks) {
              if (chunk === 'hang') {
                const stop = () => controller.error(abortSignal!.reason);
                if (abortSignal!.aborted) stop();
                else abortSignal!.addEventListener('abort', stop);
                return;
              }
              controller.enqueue(chunk);
            }
            controller.close();
          },
        }),
      };
    },
  });
}

/**
 * 两个网页会话和 owner 的私聊，合并过：a 有两条和一段往事，b 有一条，私聊有一条和一段往事。steps 是模型依次怎么回，start
 * 当作启动一次核心服务（同一个存储，另一套执行）
 */
async function setup({
  steps = [],
  firstChunkMs = 60_000,
}: { steps?: Step[]; firstChunkMs?: number } = {}) {
  const setting: { owner?: string; memory: boolean } = { owner: alice, memory: true };
  const storage: Storage = createMemoryStorage({
    newRef: testRefs(),
    sharesMemory: memorySharing(() => setting.owner),
  });
  const clock = fakeClock(t0);
  const { logger, entries } = recordingLogger();
  const service = createMemoryService({
    storage,
    logger,
    now: () => clock.now(),
    owner: () => setting.owner,
  });
  const model = scripted(steps);
  const start = () => {
    const notices: MergeNotice[] = [];
    const merging = createMemoryMerging({
      storage,
      service,
      prompts: testPrompts('不该出现的人设'),
      settings: () => ({
        model,
        maxRetries: 0,
        timeouts: { firstChunkMs, chunkMs: 30_000, toolMs: 60_000 },
      }),
      logger,
      notify: (notice) => notices.push(notice),
      now: () => clock.now(),
      enabled: () => setting.memory,
    });
    cleanups.push(() => merging.close());
    return { ...merging, notices };
  };

  const [a, b] = [
    await storage.createConversation({ platform: 'web' }),
    await storage.createConversation({ platform: 'web' }),
  ];
  const chat = await storage.createConversation({
    platform: 'telegram',
    platformConversationId: alice,
    title: '小林',
  });
  const add = (conversationId: string, content: string) =>
    storage.addMemory({
      conversationId,
      content,
      by: 'assistant',
      at: '2026-11-20T02:00:00.000Z',
    });
  await add(a, '小林喜欢猫');
  await add(a, '小林住在杭州');
  await add(b, '小林养了一只猫，叫豆包');
  await add(chat, '小林搬到了杭州');
  for (const [conversationId, digest] of [
    [a, '十月换了工作。'],
    [chat, '十月入职，十一月去过南京。'],
  ] as const) {
    await storage.mergeMemories({
      conversationId,
      digest,
      updates: [],
      deletes: [],
      expected: { memories: [], digest: undefined },
      by: 'merge',
      at: '2026-12-01T00:00:00.000Z',
    });
  }
  const before = await seen(a);
  const join = () => service.shared.join({ owner: setting.owner ?? null });
  const undo = async () => service.shared.undo((await service.shared.state()).joined!.undo!.id);
  await join();
  const refOf = async (content: string) =>
    (await storage.listMemories(a)).find((memory) => memory.content === content)!.ref;
  /** 一个会话此刻看得到的内容：往事、各条 */
  async function seen(conversationId: string) {
    return {
      digest: (await storage.memoryDigest(conversationId))?.content,
      memories: (await storage.listMemories(conversationId)).map(({ content }) => content),
    };
  }
  /** 还没做完时是试过几次，做完了是 'done' */
  const progress = async () => (await storage.pendingMemoryTidy())?.attempts ?? 'done';
  const ends = () =>
    entries.filter(({ msg }) => msg === 'memory.tidy_end').map(({ fields }) => fields);
  /** 第 n 次请求（从 0 数）末尾，上一步的每次调用各回了她什么 */
  const told = (n: number) => {
    const message = model.doStreamCalls[n]!.prompt.at(-1)!;
    return (message.role === 'tool' ? message.content : []).flatMap((part) =>
      part.type === 'tool-result' && part.output.type === 'error-text' ? [part.output.value] : [],
    );
  };
  const requested = async (count: number) => {
    while (model.doStreamCalls.length < count) await new Promise((r) => setTimeout(r, 5));
  };
  return {
    ...{ storage, service, setting, clock, logger, entries, model, start, steps },
    ...{ a, b, chat, add, before, join, undo, refOf, seen, progress, ends, requested, told },
  };
}

type Setup = Awaited<ReturnType<typeof setup>>;

const untouched = {
  digest: '十月换了工作。\n十月入职，十一月去过南京。',
  memories: ['小林喜欢猫', '小林住在杭州', '小林养了一只猫，叫豆包', '小林搬到了杭州'],
};
const tidied = {
  digest: '十月换了工作，十一月去过南京。',
  memories: ['小林喜欢猫，养了一只叫豆包', '小林搬到了杭州'],
};
/** 整理成 tidied：说猫的、说杭州的各合成一条，往事合成一段 */
const tidyUp = async (s: Setup) =>
  submit({
    digest: tidied.digest,
    update: [{ ref: await s.refOf('小林喜欢猫'), content: tidied.memories[0] }],
    delete: [await s.refOf('小林养了一只猫，叫豆包'), await s.refOf('小林住在杭州')],
  });

describe('整理一次', () => {
  it('启动时把合并过、没整理过的整理一次，请求记在 owner 的私聊名下，再启动不再请求；日志不含内容、名称、用户 id', async () => {
    const s = await setup();
    s.steps.push(await tidyUp(s));
    const service = s.start();
    await service.tidy().done;

    expect(await s.seen(s.b)).toEqual(tidied);
    expect(await s.progress()).toBe('done');
    const [first, last] = s.model.doStreamCalls[0]!.prompt;
    expect(first).toMatchObject({ content: fixture('memory-join.md') });
    expect(JSON.stringify(last)).toContain(
      '往事：十月换了工作。\\n十月入职，十一月去过南京。\\n#b',
    );
    expect(await (await s.storage.openConversation(s.chat)).calls()).toMatchObject([
      { purpose: 'merge', outcome: 'completed' },
    ]);
    expect(service.notices).toEqual(
      ['tidy', 'tidy'].map((type) => ({ type, conversationId: s.chat })),
    );
    expect(service.tidying()).toBe(false);

    await s.start().tidy().done;
    expect(s.model.doStreamCalls).toHaveLength(1);
    expect(s.ends()).toEqual([{ result: 'submitted', attempts: 1 }]);
    for (const message of ['memory.merged', 'memory_merge.start', 'memory_merge.end']) {
      expect(s.entries.find(({ msg }) => msg === message)!.fields).toMatchObject({ tidy: true });
    }
    const log = JSON.stringify(s.entries);
    for (const secret of ['小林', '豆包', '十月', alice]) expect(log).not.toContain(secret);
  });

  it('改掉、删掉的和往事的旧版都在「最近的改动」里，标着合并，逐条恢复得回来', async () => {
    const s = await setup();
    s.steps.push(await tidyUp(s));
    await s.start().tidy().done;

    const { backups } = await s.service.panel.read(s.b);
    expect(backups.map(({ changedBy }) => changedBy)).toEqual(Array(4).fill('merge'));
    for (const { id } of backups) {
      expect(await s.service.panel.restore(s.b, id)).toMatchObject({ ok: true });
    }
    const restored = await s.seen(s.a);
    expect(restored.digest).toBe(untouched.digest);
    expect(new Set(restored.memories)).toEqual(new Set(untouched.memories));
  });

  it('撤销合并以后回到合并之前；合并以后在一个会话里新增、整理时并进了别处的话的，回到它自己写的那一版，删掉的在那个会话里恢复得回来', async () => {
    const s = await setup();
    await s.service.panel.add(s.b, '小林喜欢狗');
    await s.service.panel.add(s.b, '小林有一只猫');
    s.steps.push(
      submit({
        update: [{ ref: await s.refOf('小林喜欢狗'), content: '小林喜欢狗，也喜欢猫' }],
        delete: [await s.refOf('小林喜欢猫'), await s.refOf('小林有一只猫')],
      }),
    );
    await s.start().tidy().done;
    expect((await s.seen(s.a)).memories).toContain('小林喜欢狗，也喜欢猫');

    await s.undo();
    expect(await s.seen(s.a)).toEqual(s.before);
    expect((await s.seen(s.b)).memories).toEqual(['小林养了一只猫，叫豆包', '小林喜欢狗']);
    expect(await s.seen(s.chat)).toEqual({
      digest: '十月入职，十一月去过南京。',
      memories: ['小林搬到了杭州'],
    });
    const { backups } = await s.service.panel.read(s.b);
    const removed = backups.find(({ memory }) => memory.content === '小林有一只猫')!;
    expect(await s.service.panel.restore(s.b, removed.id)).toMatchObject({ ok: true });
    expect((await s.seen(s.b)).memories).toContain('小林有一只猫');
  });
});

const wrong = submit({ delete: ['ffffff'] });

describe('每一种结束', () => {
  it.each<{
    name: string;
    steps: Step[];
    result: string;
    progress: number | 'done';
    requests: number;
    firstChunkMs?: number;
  }>([
    {
      name: '她回了文字，没有要整理的',
      steps: [declined],
      ...{ result: 'declined', progress: 'done', requests: 1 },
    },
    {
      name: '交来的和现在一样',
      steps: [submit({ digest: untouched.digest.split('\n')[0], delete: ['x'] }), submit({})],
      ...{ result: 'submitted', progress: 'done', requests: 2 },
    },
    {
      name: '交过不合格的，再说无需整理',
      steps: [wrong, declined],
      ...{ result: 'failed', progress: 1, requests: 2 },
    },
    {
      name: '请求出错',
      steps: [new Error('连不上')],
      ...{ result: 'failed', progress: 1, requests: 1 },
    },
    {
      name: '超时',
      steps: [['hang']],
      firstChunkMs: 20,
      ...{ result: 'failed', progress: 1, requests: 1 },
    },
    {
      name: '3 次都没交成',
      steps: [wrong, wrong, wrong],
      ...{ result: 'failed', progress: 1, requests: 3 },
    },
  ])(
    '$name：记忆一字不变，$progress，请求 $requests 次',
    async ({ steps, result, progress, requests, firstChunkMs }) => {
      const s = await setup({ steps, firstChunkMs });
      const service = s.start();
      await service.tidy().done;

      expect(s.ends()).toEqual([{ result, attempts: 1 }]);
      expect(await s.progress()).toBe(progress);
      expect(s.model.doStreamCalls).toHaveLength(requests);
      expect(await s.seen(s.a)).toEqual(untouched);
      expect(service.notices).toHaveLength(2);
      expect(service.merging(s.a, true)).toBe(false);
    },
  );

  it('失败的下次启动再试，满 3 次不再请求；强行结束的也算一次，退出时中止的不算', async () => {
    const s = await setup({ steps: [['hang'], ['hang'], ['hang']] });
    const all = (await s.storage.listMemories(s.a)).map(({ ref }) => ref);
    for (let i = 0; i < 3; i++) s.steps.push(submit({ delete: all }));
    const leaving = s.start();
    void leaving.tidy();
    await s.requested(1);
    expect(await s.progress()).toBe(1);
    await leaving.close();
    expect(await s.progress()).toBe(0);
    expect(s.ends()).toEqual([{ result: 'aborted', attempts: 0 }]);

    // 强行结束的来不及收尾：这两套之后都没有动静
    for (const attempts of [1, 2]) {
      void s.start().tidy();
      await s.requested(1 + attempts);
      expect(await s.progress()).toBe(attempts);
    }
    await s.start().tidy().done;
    expect(s.ends().at(-1)).toEqual({
      ...{ result: 'failed', attempts: 3, refused: ['none-left'], givenUp: true },
    });
    await s.start().tidy().done;
    expect(await s.progress()).toBe(3);
    expect(s.model.doStreamCalls).toHaveLength(6);
    expect(await s.seen(s.a)).toEqual(untouched);
  });

  it('写和记做完是一起的：写了以后、请求结束之前就退出，也算做完了', async () => {
    const s = await setup();
    s.steps.push(await tidyUp(s));
    const service = s.start();
    const write = s.storage.mergeMemories;
    s.storage.mergeMemories = async (merge) => {
      const result = await write(merge);
      void service.close();
      return result;
    };
    await service.tidy().done;
    expect(s.entries.some(({ msg }) => msg === 'memory_merge.aborted')).toBe(true);
    expect(await s.progress()).toBe('done');
    expect(s.ends()).toEqual([{ result: 'submitted', attempts: 1 }]);
    expect(await s.seen(s.a)).toEqual(tidied);
  });
});

/** 合并后的那份换成这些记忆、这段往事；refs 是各条的编号 */
async function holding(s: Setup, memories: string[], digest?: string) {
  await s.service.panel.clear(s.a);
  for (const content of memories) await s.service.panel.add(s.a, content);
  if (digest !== undefined) {
    await s.storage.mergeMemories({
      ...{ conversationId: s.a, digest, updates: [], deletes: [] },
      expected: { memories: [], digest: undefined },
      by: 'merge',
      at: t0,
    });
  }
  return (await s.storage.listMemories(s.a)).map(({ ref }) => ref);
}
const numbered = (count: number) => Array.from({ length: count }, (_, i) => `第 ${i + 1} 条`);

describe('一看就不对的', () => {
  const text = (count: number, char = '字') => char.repeat(count);
  const deleting = (count: number) => (refs: string[]) => ({ delete: refs.slice(0, count) });
  const updating = (content: string) => (refs: string[]) => ({
    update: [{ ref: refs[0], content }],
  });
  const digesting = (digest: string) => () => ({ digest });
  /** 三段往事 */
  const parts = [text(20), text(31), text(30)].join('\n');

  type Case = { memories: string[]; digest?: string; change: (refs: string[]) => object };

  it.each<[string, Case]>([
    ['12 条删 6 条，刚好一半', { memories: numbered(12), change: deleting(6) }],
    ['9 条删 5 条，超过一半但不超过 5 条', { memories: numbered(9), change: deleting(5) }],
    ['3 条删 2 条，剩一条', { memories: numbered(3), change: deleting(2) }],
    ['20 字的更新成 10 字，刚好一半', { memories: [text(20), '二'], change: updating(text(10)) }],
    [
      '往事三段，最长的 31 字，换成 16 字：不和总长比',
      { memories: numbered(2), digest: parts, change: digesting(text(16)) },
    ],
    [
      '往事一段 3000 字换成 750 字：原来的按 1500 字算',
      { memories: numbered(2), digest: text(3000), change: digesting(text(750)) },
    ],
  ])('差一点的照常写：%s', async (_name, { memories, digest, change }) => {
    const s = await setup();
    const refs = await holding(s, memories, digest);
    const before = await s.seen(s.a);
    s.steps.push(submit(change(refs)));
    await s.start().tidy().done;
    expect(s.ends()).toEqual([{ result: 'submitted', attempts: 1 }]);
    expect(await s.seen(s.a)).not.toEqual(before);
  });

  type Stop = { reason: string; before: number; after: number };

  /** 每一种：她收到的报错几行、里面依次有哪些数（编号里的不算），日志里是哪几道拦的 */
  it.each<[string, Case, { lines: number; numbers: number[]; stops: Stop[] }]>([
    [
      '11 条删 6 条，超过 5 条又超过一半',
      { memories: numbered(11), change: deleting(6) },
      {
        ...{ lines: 1, numbers: [6, 11] },
        stops: [{ reason: 'too-many-deletes', before: 11, after: 5 }],
      },
    ],
    [
      '11 条全删：只报删光',
      { memories: numbered(11), change: deleting(11) },
      { lines: 1, numbers: [], stops: [{ reason: 'none-left', before: 11, after: 0 }] },
    ],
    [
      '3 条全删',
      { memories: numbered(3), change: deleting(3) },
      { lines: 1, numbers: [], stops: [{ reason: 'none-left', before: 3, after: 0 }] },
    ],
    [
      '21 字的更新成 10 字（按字数，不按 UTF-16 的长度）',
      { memories: [text(21), '二'], change: updating(text(10, '𠮷')) },
      { lines: 1, numbers: [21, 10], stops: [{ reason: 'shortened', before: 21, after: 10 }] },
    ],
    [
      '往事三段，最长的 31 字，换成 15 字：写的是三段合起来的字数',
      { memories: numbered(2), digest: parts, change: digesting(text(15)) },
      {
        ...{ lines: 1, numbers: [81, 15] },
        stops: [{ reason: 'digest-shortened', before: 81, after: 15 }],
      },
    ],
    [
      '往事一段 3000 字换成 749 字',
      { memories: numbered(2), digest: text(3000), change: digesting(text(749)) },
      {
        ...{ lines: 1, numbers: [3000, 749] },
        stops: [{ reason: 'digest-shortened', before: 3000, after: 749 }],
      },
    ],
    [
      '几种一起，还有编号不对的：一次说全',
      {
        memories: [text(21), ...numbered(10)],
        digest: text(30),
        change: (refs) => ({
          digest: text(9),
          ...updating(text(10))(refs),
          delete: [...refs.slice(1, 7), 'ffffff'],
        }),
      },
      {
        ...{ lines: 4, numbers: [30, 9, 6, 11, 21, 10] },
        stops: [
          { reason: 'digest-shortened', before: 30, after: 9 },
          { reason: 'too-many-deletes', before: 11, after: 5 },
          { reason: 'shortened', before: 21, after: 10 },
        ],
      },
    ],
  ])(
    '整次不写，同一步里后面合格的也不收，告诉她原因让她重交，3 次都这样算失败；日志写明是哪一道、原来和现在多少，不含内容：%s',
    async (_name, { memories, digest, change }, { lines, numbers, stops }) => {
      const s = await setup();
      const refs = await holding(s, memories, digest);
      const before = await s.seen(s.a);
      const fine = { delete: refs.slice(-1) };
      for (let i = 0; i < 3; i++) s.steps.push(submit(change(refs), fine));
      await s.start().tidy().done;
      expect(await s.seen(s.a)).toEqual(before);
      expect(await s.progress()).toBe(1);
      expect(s.model.doStreamCalls).toHaveLength(3);
      const [told] = s.told(1);
      expect(told!.split('\n')).toHaveLength(1 + lines);
      expect(told!.replace(/#\w{6}/g, '').match(/\d+/g) ?? []).toEqual(numbers.map(String));

      const logged = s.entries.filter(({ msg }) => msg === 'memory.merge_refused');
      expect(logged).toEqual(
        [...stops, ...stops, ...stops].map((stop) => ({
          level: 'warn',
          msg: 'memory.merge_refused',
          fields: {
            ...{ conversationId: s.chat, by: 'merge', tidy: true, replyId: expect.any(String) },
            ...stop,
          },
        })),
      );
      expect(s.ends()).toEqual([
        { result: 'failed', attempts: 1, refused: stops.map(({ reason }) => reason) },
      ]);
    },
  );

  it('改好了重交的照常写；最后不是被它们拦下的，结束的那一行不带', async () => {
    const s = await setup();
    const refs = await holding(s, numbered(11));
    s.steps.push(submit({ delete: refs }), submit({ delete: ['ffffff'] }));
    s.steps.push(submit(deleting(1)(refs)));
    await s.start().tidy().done;
    expect((await s.seen(s.a)).memories).toHaveLength(10);
    expect(await s.progress()).toBe('done');
    expect(s.ends()).toEqual([{ result: 'submitted', attempts: 1 }]);

    const t = await setup();
    const kept = await holding(t, numbered(11));
    t.steps.push(submit({ delete: kept }), ...[1, 2].map(() => submit({ delete: ['ffffff'] })));
    await t.start().tidy().done;
    expect(t.ends()).toEqual([{ result: 'failed', attempts: 1 }]);
  });

  it('整理期间新增的不算剩下的：她看到的全删了，一样拦下；她接着说无需整理，算失败', async () => {
    const s = await setup();
    const refs = await holding(s, numbered(2));
    s.steps.push(async () => {
      await s.service.panel.add(s.a, '新的一条');
      return submit({ delete: refs });
    }, declined);
    await s.start().tidy().done;
    expect((await s.seen(s.a)).memories).toEqual([...numbered(2), '新的一条']);
    expect(await s.progress()).toBe(1);
    expect(s.ends()).toEqual([{ result: 'failed', attempts: 1, refused: ['none-left'] }]);
  });
});

describe('一步里一起交来几次', () => {
  type Change = (refs: string[]) => object;

  /** 13 条，steps 是她每一步交哪几份；late 是第一步里第几份晚到。left 是最后还在的（第几条） */
  async function together(steps: Change[][], late?: number) {
    const s = await setup();
    const refs = await holding(s, numbered(13));
    const inputs = steps.map((changes) => changes.map((change) => change(refs)));
    s.steps.push(...inputs.map((step) => submit(...step)), declined);
    const delayed = late === undefined ? undefined : JSON.stringify(inputs[0]![late]);
    const { tidy } = s.service;
    s.service.tidy = (run) => {
      const editor = tidy(run);
      return {
        ...editor,
        submit: async (conversationId, input, step) => {
          if (JSON.stringify(input) === delayed) {
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
          return editor.submit(conversationId, input, step);
        },
      };
    };
    await s.start().tidy().done;
    const { memories } = await s.seen(s.a);
    const left = numbered(13).flatMap((content, i) => (memories.includes(content) ? [i] : []));
    return { ...s, left };
  }
  const all = Array.from({ length: 13 }, (_, i) => i);
  const without = (from: number, to: number) => all.filter((i) => i < from || i >= to);
  const deleting =
    (from: number, to: number): Change =>
    (refs) => ({ delete: refs.slice(from, to) });
  const wrongRef: Change = () => ({ delete: ['ffffff'] });
  const tooMany = deleting(0, 8);

  it.each<[string, Change[][], number | undefined, number[], number]>([
    [
      '都合格，合起来会删光：只写先到的',
      [[deleting(0, 5), deleting(5, 10), deleting(10, 13)]],
      ...([undefined, without(0, 5), 1] as const),
    ],
    [
      '都合格，第一份晚到',
      [[deleting(0, 5), deleting(5, 10)]],
      ...([0, without(5, 10), 1] as const),
    ],
    [
      '前一份被拦下：这一步后面的都不收，下一步再交的才收，也只收一份',
      [
        [tooMany, deleting(0, 5), deleting(5, 8)],
        [deleting(8, 10), deleting(10, 12)],
      ],
      ...([undefined, without(8, 10), 2] as const),
    ],
    ['被拦下的那份晚到：先到的已经写了', [[tooMany, deleting(8, 11)]], 0, without(8, 11), 1],
    ['前一份编号不对：后一份照收', [[wrongRef, deleting(0, 3)]], undefined, without(0, 3), 1],
    ['编号不对的那份晚到', [[wrongRef, deleting(0, 3)]], 0, without(0, 3), 1],
  ])('%s', async (_name, steps, late, left, requests) => {
    const s = await together(steps, late);
    expect(s.left).toEqual(left);
    expect(await s.progress()).toBe('done');
    expect(s.ends()).toEqual([{ result: 'submitted', attempts: 1 }]);
    expect(s.model.doStreamCalls).toHaveLength(requests);
    expect(s.entries.filter(({ msg }) => msg === 'memory.merged')).toHaveLength(1);
  });

  it('前一份被拦下、下一步没有重交：都没写；这一步后面的那份回的和被拦的一样，日志只记一次', async () => {
    const s = await together([[tooMany, deleting(8, 11)]]);
    expect(s.left).toEqual(all);
    const told = s.told(1);
    expect(told).toHaveLength(2);
    expect(told[1]).toBe(told[0]);
    expect(s.entries.filter(({ msg }) => msg === 'memory.merge_refused')).toHaveLength(1);
  });
});

describe('整理期间', () => {
  it('有人改了要动的一条：什么都不写，同一步里后面没人动过的也不收，马上重取一遍再请求；别的新增、更新、删除照常，都不丢', async () => {
    const s = await setup();
    s.steps.push(
      async () => {
        await s.service.panel.update(s.b, await s.refOf('小林喜欢猫'), '小林喜欢猫和狗');
        await s.service.panel.add(s.a, '期间新增的');
        const [cat, home] = [await s.refOf('小林喜欢猫和狗'), await s.refOf('小林住在杭州')];
        return submit(
          { update: [{ ref: cat, content: '小林喜欢猫' }], delete: [home] },
          { delete: [home] },
        );
      },
      async () => {
        // 这一遍不动它，不算冲突
        await s.service.panel.delete(s.a, [await s.refOf('小林搬到了杭州')]);
        return submit({ delete: [await s.refOf('小林住在杭州')] });
      },
    );
    await s.start().tidy().done;

    expect(JSON.stringify(s.model.doStreamCalls[1]!.prompt)).toContain('小林喜欢猫和狗');
    expect(await s.seen(s.a)).toEqual({
      digest: untouched.digest,
      memories: ['小林喜欢猫和狗', '小林养了一只猫，叫豆包', '期间新增的'],
    });
    expect(await s.progress()).toBe('done');
  });

  it('两遍都有人改：算失败一次，改的都在', async () => {
    const s = await setup();
    let round = 0;
    const edited = async () => {
      const { ref } = (await s.storage.listMemories(s.a))[0]!;
      await s.service.panel.update(s.b, ref, `改了${++round}`);
      return submit({ delete: [ref] });
    };
    s.steps.push(edited, edited, edited);
    await s.start().tidy().done;

    expect(s.model.doStreamCalls).toHaveLength(2);
    expect(s.ends()).toEqual([{ result: 'failed', attempts: 1 }]);
    expect(await s.progress()).toBe(1);
    expect((await s.seen(s.a)).memories).toEqual(['改了2', ...untouched.memories.slice(1)]);
  });

  const changes: Array<[name: string, change: (s: Setup) => Promise<unknown>]> = [
    ['撤销了', (s) => s.undo()],
    [
      '撤销了、又合并了',
      async (s) => {
        await s.undo();
        await s.join();
      },
    ],
    [
      'owner 换了人',
      async (s) => {
        s.setting.owner = '1002';
        await s.service.shared.ownerChanged();
      },
    ],
    [
      'owner 换了人，又合并了',
      async (s) => {
        s.setting.owner = '1002';
        await s.service.shared.ownerChanged();
        await s.join();
      },
    ],
    // 他没有私聊时，哪些会话在用这一份没有变
    ['owner 换了人，别的还没来得及跟着变', async (s) => (s.setting.owner = '1002')],
  ];
  it.each(
    changes.flatMap(([name, change]) =>
      (['交成了', '没有要改的', '交来的和现在一样'] as const).map((answered) => ({
        name,
        change,
        answered,
      })),
    ),
  )('$name，她$answered：什么都不写，不记做完，不算试过', async ({ change, answered }) => {
    const s = await setup();
    const answers = {
      交成了: await tidyUp(s),
      没有要改的: declined,
      交来的和现在一样: submit({}),
    };
    let changed: unknown;
    s.steps.push(async () => {
      await change(s);
      changed = [await s.seen(s.a), await s.seen(s.b), await s.seen(s.chat)];
      return answers[answered];
    });
    await s.start().tidy().done;

    expect([await s.seen(s.a), await s.seen(s.b), await s.seen(s.chat)]).toEqual(changed);
    expect(s.ends()).toEqual([{ result: 'dropped', attempts: 0 }]);
    // 撤销了又合并的是新的一次，它自己的还没有试过；只撤销的没有合并着
    const pending = await s.storage.pendingMemoryTidy();
    if ((await s.storage.memoryJoins()).some(({ undoneAt }) => !undoneAt)) {
      expect(pending).toMatchObject({ attempts: 0 });
    } else expect(pending).toBeUndefined();
    expect(s.model.doStreamCalls).toHaveLength(1);
  });

  it('作废的马上中止，等在后面的整理接着做新的那一次合并', async () => {
    const s = await setup({ steps: [['hang'], declined] });
    const service = s.start();
    void service.tidy();
    await s.requested(1);
    expect(service.tidying()).toBe(true);
    await s.undo();
    await s.join();
    service.dropTidy();
    expect(service.tidying()).toBe(false);
    await service.tidy().done;

    expect(s.ends().map(({ result }) => result)).toEqual(['dropped', 'declined']);
    expect(await s.progress()).toBe('done');
  });
});

describe('不用请求的', () => {
  it('不到两条记忆、两段往事时直接算做完，以后记得多了也不整理', async () => {
    const s = await setup();
    await s.service.panel.clear(s.a);
    await s.service.panel.add(s.a, '只有一条');
    const service = s.start();
    await service.tidy().done;
    expect(service.notices).toEqual([]);
    expect(s.ends()).toEqual([{ result: 'too-few', attempts: 0 }]);

    await s.service.panel.add(s.a, '后来的');
    await s.start().tidy().done;
    expect(s.model.doStreamCalls).toEqual([]);
  });

  it('只有一条、往事有两段的照样整理', async () => {
    const s = await setup({ steps: [declined] });
    const [, ...rest] = (await s.storage.listMemories(s.a)).map(({ ref }) => ref);
    await s.service.panel.delete(s.a, rest);
    await s.start().tidy().done;
    expect(await s.progress()).toBe('done');
    expect(s.model.doStreamCalls).toHaveLength(1);
  });

  it('没有会话在用这一份时不请求：是空的算做完，里面还有记忆的先留着', async () => {
    let owner: string | undefined = alice;
    const storage = createMemoryStorage({ sharesMemory: memorySharing(() => owner) });
    const { logger } = recordingLogger();
    const service = createMemoryService({ storage, logger, owner: () => owner });
    const tidy = () =>
      createMemoryMerging({
        storage,
        service,
        prompts: testPrompts(''),
        settings: () => {
          throw new Error('不该请求');
        },
        logger,
      }).tidy().done;
    await service.shared.joinFirst();
    await tidy();
    expect(await storage.pendingMemoryTidy()).toBeUndefined();

    const platformConversationId = alice;
    const chat = await storage.createConversation({ platform: 'telegram', platformConversationId });
    for (const content of ['一', '二']) await service.panel.add(chat, content);
    owner = '1002';
    await service.shared.ownerChanged();
    await service.shared.join({ owner });
    await tidy();
    expect(await storage.pendingMemoryTidy()).toEqual({ join: 2, attempts: 0, memories: 2 });
  });

  it('记忆的总开关关着时不做，不算试过；开着以后下次启动再做', async () => {
    const s = await setup({ steps: [declined] });
    s.setting.memory = false;
    await s.start().tidy().done;
    expect(await s.progress()).toBe(0);
    expect(s.model.doStreamCalls).toEqual([]);
    s.setting.memory = true;
    await s.start().tidy().done;
    expect(await s.progress()).toBe('done');
  });
});

describe('和合并往事同时只有一个', () => {
  it('整理期间不能合并往事，用同一份的会话都显示在合并；合并往事期间要整理的等它做完', async () => {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const answered = async () => {
      await gate;
      return declined;
    };
    const s = await setup({ steps: [answered, declined, declined] });
    const service = s.start();
    const tidy = service.tidy();
    await tidy.started;
    expect(service.merging(s.b, true)).toBe(true);
    expect(service.begin(s.chat, 'panel', true)).toBeUndefined();
    open();
    await tidy.done;

    await s.undo();
    await s.join();
    const merge = service.begin(s.chat, 'panel', true)!;
    const next = service.tidy();
    await next.started;
    expect(service.tidying()).toBe(false);
    await merge;
    await next.done;
    const instructions = s.model.doStreamCalls.map(({ prompt }) => prompt[0]!.content);
    expect(instructions.map((text) => text === fixture('memory-join.md'))).toEqual([
      true,
      false,
      true,
    ]);
  });

  it.each<[string, Step]>([
    ['整理完了', declined],
    ['整理失败了', new Error('连不上')],
  ])('启动时先整理，再补做错过的合并往事：%s照样补', async (_name, step) => {
    const s = await setup({ steps: [step, declined] });
    const service = s.start();
    const schedule = startMemoryMergeSchedule({
      storage: s.storage,
      merging: service,
      enabled: () => true,
      logger: s.logger,
      clock: s.clock,
      after: service.tidy().done,
    });
    cleanups.push(() => schedule.stop());
    s.clock.advance(0);
    await schedule.settled();

    expect(s.entries.find(({ msg }) => msg === 'memory_merge.schedule_end')!.fields).toEqual({
      ...{ merged: 0, nothing: 1, busy: 0, failed: 0 },
    });
    const [first, second] = s.model.doStreamCalls.map(({ prompt }) => prompt[0]!.content);
    expect(first).toBe(fixture('memory-join.md'));
    expect(second).not.toBe(first);
  });
});
