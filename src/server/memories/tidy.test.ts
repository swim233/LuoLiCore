import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it } from 'vitest';
import { createMemoryStorage, type Storage } from '../../core/index.js';
import { fixture, testPrompts } from '../../core/test-prompts.js';
import { answer, fakeClock, finish, recordingLogger, testRefs } from '../test-kit.js';
import { createMemoryMerging, type MergeNotice } from './merge.js';
import { createMemoryService } from './service.js';
import { memorySharing } from '../conversation-place.js';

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

/** 一次请求怎么回：照原样输出，遇到 hang 就停在那里等中止；先做完一件事再照它的结果回 */
type Step = Array<StreamPart | 'hang'> | (() => Promise<StreamPart[]>);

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
async function setup({ steps = [] }: { steps?: Step[] } = {}) {
  const storage: Storage = createMemoryStorage({
    newRef: testRefs(),
    sharesMemory: memorySharing(() => alice),
  });
  const clock = fakeClock(t0);
  const { logger, entries } = recordingLogger();
  const service = createMemoryService({
    storage,
    logger,
    now: () => clock.now(),
    owner: () => alice,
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
        timeouts: { firstChunkMs: 60_000, chunkMs: 30_000, toolMs: 60_000 },
      }),
      logger,
      notify: (notice) => notices.push(notice),
      now: () => clock.now(),
      enabled: () => true,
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
  const join = () => service.shared.join({ owner: alice });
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
    ...{ storage, service, entries, model, start, steps },
    ...{ a, b, chat, before, join, undo, refOf, seen, progress, ends, requested, told },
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

describe('每一种结束', () => {
  it('她回了文字，没有要整理的：记忆一字不变，done，请求 1 次', async () => {
    const s = await setup({ steps: [declined] });
    const service = s.start();
    await service.tidy().done;

    expect(s.ends()).toEqual([{ result: 'declined', attempts: 1 }]);
    expect(await s.progress()).toBe('done');
    expect(s.model.doStreamCalls).toHaveLength(1);
    expect(await s.seen(s.a)).toEqual(untouched);
    expect(service.notices).toHaveLength(2);
    expect(service.merging(s.a, true)).toBe(false);
  });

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
  const text = (count: number) => '字'.repeat(count);
  const deleting = (count: number) => (refs: string[]) => ({ delete: refs.slice(0, count) });

  type Case = { memories: string[]; digest?: string; change: (refs: string[]) => object };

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
      '往事一段 3000 字换成 749 字',
      { memories: numbered(2), digest: text(3000), change: () => ({ digest: text(749) }) },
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
          update: [{ ref: refs[0], content: text(10) }],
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
});
