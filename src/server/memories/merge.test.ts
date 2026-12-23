import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createMemoryStorage,
  MemoryMergeConflict,
  silentLogger,
  ToolError,
  type Storage,
  type ToolContext,
  type ToolDefinition,
} from '../../core/index.js';
import { parseServerConfig } from '../config.js';
import { readSettingsFile } from '../settings/file.js';
import type { Settings } from '../settings/settings.js';
import { fakeClock, recordingLogger, testRefs, testService, testStorage } from '../test-kit.js';
import type {
  ConversationResponse,
  MemoriesResponse,
  MemoryEvent,
  MemoryClearResponse,
  MemoryDeleteResponse,
  MemoryErrorResponse,
  MemoryMergeEndEvent,
  MemoryMergeStartEvent,
  MemoryMergeStartResponse,
  MemoryResponse,
  MemoryUndoResponse,
} from '../types.js';
import { startMemoryMergeSchedule, type MemoryMerging } from './merge.js';
import { createMergeTool, mergeDescriptions, tidyDescriptions } from './merge-tool.js';
import { createMemoryService } from './service.js';
import { createMemoryTools } from './tools.js';

// 合并往事：merge_memories 的检查和写入（经真的记忆的服务、内存存储）、三个工具和整理碰不到往事、面板的接口
// （列出、改往事、删往事、清空和撤销、手动合并）、定时（假时钟）。模型是 mock 的。编号用 testRefs：记忆的第 n 条是
// b 加 5 位的 n

// 固定时区：今天、cutoff、04:00 都按核心服务的时区
let originalTz: string | undefined;
beforeAll(() => {
  originalTz = process.env.TZ;
  process.env.TZ = 'Asia/Shanghai';
});
afterAll(() => {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
});

const cleanups: Array<() => Promise<unknown> | unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** 上海时间 2026-12-19（周六）08:30：cutoff 是 2026-12-05 */
const t0 = '2026-12-19T00:30:00.000Z';
const minute = 60_000;
const hour = 60 * minute;

// ─── merge_memories 的检查和写入 ─────────────────────────────────────────

/**
 * 一个会话，三条普通记忆（b00001、b00002、b00003，11 月新增）。merge 开始一次合并（取快照）；submit 照工具的样子交，
 * 回结果的文字或 { error }（不合格），冲突时回 'conflict'
 */
async function serviceSetup() {
  const storage = createMemoryStorage({ newRef: testRefs(), sharesMemory: () => true });
  const { logger, entries } = recordingLogger();
  const clock = fakeClock(t0);
  const service = createMemoryService({ storage, logger, now: () => clock.now() });
  const conversationId = await storage.createConversation({ platform: 'web' });
  for (const [content, by] of [
    ['Alice（uid 1）喜欢猫；2026-11-21（周六）去了杭州', 'assistant'],
    ['Bob（uid 2）问过显卡的价格', 'curate'],
    ['回答尽量简短', 'panel'],
  ] as const) {
    await storage.addMemory({ conversationId, content, by, at: '2026-11-20T02:00:00.000Z' });
  }
  const ctx: ToolContext = {
    conversation: { id: conversationId },
    replyId: 'm1',
    triggers: [],
    abortSignal: new AbortController().signal,
    logger: silentLogger,
    env: {},
  };
  /** 开始一次合并：取快照，返回交改动的函数 */
  async function merge() {
    const editor = service.merge({ replyId: 'm1' });
    await editor.snapshot(conversationId);
    const tool = createMergeTool((input, step) => editor.submit(conversationId, input, step));
    return submitting(tool);
  }
  const submitting =
    (tool: ToolDefinition) =>
    async (input: unknown): Promise<string | { error: string } | 'conflict'> => {
      try {
        return (await tool.execute(tool.input.parse(input), ctx)) as string;
      } catch (error) {
        if (error instanceof MemoryMergeConflict) return 'conflict';
        if (error instanceof ToolError) return { error: error.message };
        throw error;
      }
    };
  /** 开始一次合并以后的整理，同 merge；会话要在用合并后的那份 */
  async function tidy() {
    const join = (await storage.sharedMemoryJoin(conversationId))!;
    const editor = service.tidy({ replyId: 'm1', join });
    await editor.snapshot(conversationId);
    return submitting(
      createMergeTool((input, step) => editor.submit(conversationId, input, step), { tidy: true }),
    );
  }
  /** 存储里此刻的样子：普通记忆、往事、留底 */
  const state = async () => ({
    memories: await storage.listMemories(conversationId),
    digest: await storage.memoryDigest(conversationId),
    backups: await storage.listMemoryBackups(conversationId),
  });
  return { storage, service, conversationId, merge, tidy, state, clock, entries, ctx };
}

const head = '未执行任何改动：';

describe('merge_memories：不合格的', () => {
  it.each([
    ['往事超过 1500 字', { digest: '字'.repeat(1501) }, '往事超过 1500 字（当前 1501 字），请缩短'],
    ['往事为空（整理以后）', { digest: ' \n​ ' }, '往事为空'],
    [
      '编号不在快照里、认不出（更新的在前，删除的在后，不重复）',
      {
        digest: '往事',
        update: [{ ref: '#FFFFFF', content: '一' }],
        delete: ['abc', 'ffffff'],
      },
      '此会话没有记忆 #ffffff、abc',
    ],
    [
      '更新后的内容超过 200 字',
      { digest: '往事', update: [{ ref: 'b00003', content: '字'.repeat(201) }] },
      '记忆 #b00003 的内容超过 200 字（当前 201 字），请缩短',
    ],
    [
      '更新后的内容为空',
      { digest: '往事', update: [{ ref: 'b00001', content: '  ' }] },
      '记忆 #b00001 的内容为空；须删除时填写在 delete 中',
    ],
    [
      '两条更新后的内容相同',
      {
        digest: '往事',
        update: [
          { ref: 'b00001', content: 'Alice（uid 1）和 Bob（uid 2）都喜欢猫' },
          { ref: 'b00002', content: 'Alice（uid 1）和 Bob（uid 2）都喜欢猫' },
        ],
      },
      '记忆 #b00001 与 #b00002 内容相同',
    ],
    [
      '往事、更新后的内容里日期和星期对不上',
      {
        digest: '2026-12-12（周日）开了读书会',
        update: [{ ref: 'b00001', content: 'Alice（uid 1）2026-11-21（周五）去了杭州' }],
      },
      '内容中的日期与星期不一致：2026-12-12 是周六，不是周日；2026-11-21 是周六，不是周五，请核对后重新填写',
    ],
  ])('%s：报错第一行固定、下面一行一个问题，什么都没写', async (_name, input, line) => {
    const s = await serviceSetup();
    const before = await s.state();
    const submit = await s.merge();

    expect(await submit(input)).toEqual({ error: `${head}\n- ${line}` });
    expect(await s.state()).toEqual(before);
  });

  it('几种同时不合格：全部列出（编号、同时更新和删除、各条内容和 uid、内容相同、日期），什么都没写', async () => {
    const s = await serviceSetup();
    const before = await s.state();
    const submit = await s.merge();

    const result = await submit({
      digest: '2026-12-12（周日）开了读书会',
      update: [
        { ref: 'b00001', content: '' },
        // 和 b00001 此刻的内容相同（b00001 的更新不合格，照此刻的算），也丢了自己的 uid 2
        { ref: 'b00002', content: 'Alice（uid 1）喜欢猫；2026-11-21（周六）去了杭州' },
        { ref: 'nope', content: '一' },
        { ref: 'b00003', content: '三' },
      ],
      delete: ['b00003', '#a00009'],
    });

    expect(result).toEqual({
      error: [
        head,
        '- 此会话没有记忆 nope、#a00009',
        '- 记忆 #b00003 不能同时更新和删除',
        '- 记忆 #b00001 的内容为空；须删除时填写在 delete 中',
        '- 记忆 #b00002 更新后缺少 uid 2，须照原文保留',
        '- 记忆 #b00002 与 #b00001 内容相同',
        '- 内容中的日期与星期不一致：2026-12-12 是周六，不是周日，请核对后重新填写',
      ].join('\n'),
    });
    expect(await s.state()).toEqual(before);

    // 往事的问题排在最前
    expect(await submit({ digest: '', delete: ['zzz'] })).toEqual({
      error: [head, '- 往事为空', '- 此会话没有记忆 zzz'].join('\n'),
    });
  });

  it('删掉的那条的内容不算重复：更新成它原来的内容可以', async () => {
    const s = await serviceSetup();
    const submit = await s.merge();
    expect(
      await submit({
        digest: '往事',
        update: [{ ref: 'b00003', content: 'Bob（uid 2）问过显卡的价格' }],
        delete: ['b00002'],
      }),
    ).toBe('已合并：往事已更新，更新 1 条、删除 1 条记忆。');
  });

  it('uid 的认法：只查原来的第一个 uid（这条讲的那个人）；「uid」后面跟数字，大小写、冒号、空白都认，前面紧挨着英文字母的不算', async () => {
    const s = await serviceSetup();
    const add = (content: string) =>
      s.storage.addMemory({
        conversationId: s.conversationId,
        content,
        by: 'assistant',
        at: '2026-11-20T03:00:00.000Z',
      });
    const carol = await add('Carol（UID：3，@carol）和 Dave（uid 4）一起买了礼物');
    // fluid 5 不是 uid，第一个 uid 是 6
    const erin = await add('fluid 5 号是 Erin（uid 6）的');
    const before = await s.state();
    const submit = await s.merge();
    const update = (ref: string, content: string) =>
      submit({ digest: '往事', update: [{ ref, content }] });

    expect(await update(carol.ref, 'Carol 和 Dave（uid 4）')).toEqual({
      error: `${head}\n- 记忆 #${carol.ref} 更新后缺少 uid 3，须照原文保留`,
    });
    expect(await update(erin.ref, 'fluid 5 号')).toEqual({
      error: `${head}\n- 记忆 #${erin.ref} 更新后缺少 uid 6，须照原文保留`,
    });
    expect(await s.state()).toEqual(before);
    // 写法换了也算还在；后面 Dave 的 uid 删了不报
    expect(await update(carol.ref, 'Carol（uid3）买了礼物')).toBe(
      '已合并：往事已更新，更新 1 条记忆。',
    );
  });
});

describe('merge_memories：合并以后的整理', () => {
  it('工具和三个参数的说明各用各的：合并往事一套，整理一套，没有一句相同', () => {
    const texts = (options?: { tidy: boolean }) => {
      const tool = createMergeTool(() => Promise.reject(new Error('不该执行')), options);
      const { properties } = z.toJSONSchema(tool.input) as {
        properties: Record<string, { description: string }>;
      };
      return {
        tool: tool.description,
        ...Object.fromEntries(
          Object.entries(properties).map(([name, { description }]) => [name, description]),
        ),
      };
    };
    expect(texts()).toEqual(mergeDescriptions);
    expect(texts({ tidy: true })).toEqual(tidyDescriptions);
    for (const [name, text] of Object.entries(tidyDescriptions)) {
      expect(text).not.toBe(mergeDescriptions[name as keyof typeof mergeDescriptions]);
    }
  });

  it('没有往事时须留空，填了算不合格；编号不在时不说「此会话」；别的检查一样', async () => {
    const s = await serviceSetup();
    await s.service.shared.joinFirst();
    const before = await s.state();
    const submit = await s.tidy();
    for (const digest of ['凭空写的往事', '字'.repeat(1501)]) {
      expect(
        await submit({
          digest,
          update: [{ ref: 'b00001', content: 'Alice 喜欢猫；2026-11-21（周六）去了杭州' }],
          delete: ['ffffff'],
        }),
      ).toEqual({
        error: [
          head,
          '- 没有往事，digest 须留空',
          '- 没有记忆 #ffffff',
          '- 记忆 #b00001 更新后缺少 uid 1，须照原文保留',
        ].join('\n'),
      });
    }
    expect(await s.state()).toEqual(before);
    expect(await submit({ digest: ' ', delete: ['b00002'] })).toBe('已合并：删除 1 条记忆。');
    expect((await s.state()).digest).toBeUndefined();
  });

  it('有往事时可以不填，往事不动；填了的不能是空的、不能超过 1500 字，整段换成新的', async () => {
    const s = await serviceSetup();
    await (
      await s.merge()
    )({ digest: '原来的往事' });
    await s.service.shared.joinFirst();
    const submit = await s.tidy();
    expect(await submit({ digest: ' ' })).toEqual({ error: `${head}\n- 往事为空` });
    expect(await submit({ digest: '字'.repeat(1501) })).toEqual({
      error: `${head}\n- 往事超过 1500 字（当前 1501 字），请缩短`,
    });
    expect(await submit({ delete: ['b00002'] })).toBe('已合并：删除 1 条记忆。');
    expect((await s.state()).digest).toMatchObject({ content: '原来的往事' });
    // 一次整理只写一次
    await expect(submit({ digest: '新的往事' })).rejects.toThrow('已经写成');
    expect((await s.state()).digest).toMatchObject({ content: '原来的往事' });
    expect(await (await s.tidy())({ digest: '新的往事' })).toBe('已合并：往事已更新。');
    expect((await s.state()).digest).toMatchObject({ content: '新的往事' });
  });
});

describe('merge_memories：写入', () => {
  it('往事新增、更新、删除一次写完：谁写的、谁改的是 merge；被改的、被删的进留底（merge）；推 memory 事件经包过的存储', async () => {
    const s = await serviceSetup();
    const submit = await s.merge();
    const [a, b, c] = (await s.state()).memories;

    expect(
      await submit({
        digest: '  十一月 Bob 问过显卡的价格。\n',
        update: [{ ref: '#B00001', content: 'Alice（uid 1）喜欢猫' }],
        delete: ['b00002', 'b00002'],
      }),
    ).toBe('已合并：往事已更新，更新 1 条、删除 1 条记忆。');

    const after = await s.state();
    const at = new Date(t0).toISOString();
    expect(after.memories).toEqual([
      { ...a, content: 'Alice（uid 1）喜欢猫', updatedAt: at, updatedBy: 'merge' },
      c,
    ]);
    expect(after.digest).toEqual({
      ref: 'b00004',
      content: '十一月 Bob 问过显卡的价格。',
      createdAt: at,
      updatedAt: at,
      createdBy: 'merge',
      updatedBy: 'merge',
      digest: true,
    });
    expect(after.backups.map(({ kind, changedBy, memory }) => [kind, changedBy, memory])).toEqual([
      ['delete', 'merge', b],
      ['update', 'merge', a],
    ]);
    expect(s.entries.filter((entry) => entry.msg === 'memory.merged')).toEqual([
      {
        level: 'info',
        msg: 'memory.merged',
        fields: {
          conversationId: s.conversationId,
          by: 'merge',
          replyId: 'm1',
          digest: true,
          updated: 1,
          deleted: 1,
        },
      },
    ]);
  });

  it('再合并：往事的旧版进留底；往事没变时不写「往事已更新」；只换往事时只写它', async () => {
    const s = await serviceSetup();
    await (
      await s.merge()
    )({ digest: '第一版往事' });
    const first = (await s.state()).digest!;
    s.clock.advance(hour);

    expect(
      await (
        await s.merge()
      )({
        digest: '第一版往事',
        update: [{ ref: 'b00001', content: 'Alice（uid 1）喜欢猫' }],
      }),
    ).toBe('已合并：更新 1 条记忆。');
    expect((await s.state()).digest).toEqual(first);

    s.clock.advance(hour);
    expect(await (await s.merge())({ digest: '第二版往事' })).toBe('已合并：往事已更新。');
    const after = await s.state();
    expect(after.digest).toEqual({
      ...first,
      content: '第二版往事',
      updatedAt: new Date(Date.parse(t0) + 2 * hour).toISOString(),
    });
    expect(after.backups[0]).toMatchObject({ kind: 'update', changedBy: 'merge', memory: first });
    expect(after.backups[0]!.memory.digest).toBe(true);

    s.clock.advance(hour);
    expect(await (await s.merge())({ digest: '第二版往事', delete: ['b00002'] })).toBe(
      '已合并：删除 1 条记忆。',
    );
  });

  it('往事、更新、删除都和现在一样：「往事和记忆均未改动。」，什么都没写', async () => {
    const s = await serviceSetup();
    await (
      await s.merge()
    )({ digest: '往事' });
    const before = await s.state();
    s.clock.advance(hour);

    expect(
      await (
        await s.merge()
      )({
        digest: ' 往事 ',
        update: [{ ref: 'b00003', content: '回答尽量简短' }],
      }),
    ).toBe('往事和记忆均未改动。');
    expect(await s.state()).toEqual(before);
  });

  it('不受一次回复 10 条的限制，也不受整理的那几道界线管：能删一大半，往事能写得短很多', async () => {
    const s = await serviceSetup();
    for (let index = 0; index < 12; index++) {
      await s.storage.addMemory({
        conversationId: s.conversationId,
        content: `第 ${index} 条`,
        by: 'assistant',
        at: '2026-11-20T03:00:00.000Z',
      });
    }
    const refs = (await s.state()).memories.map((memory) => memory.ref).slice(3);
    const submit = await s.merge();
    expect(await submit({ digest: '字'.repeat(300), delete: refs })).toBe(
      '已合并：往事已更新，删除 12 条记忆。',
    );
    expect(await submit({ digest: '往事' })).toBe('已合并：往事已更新。');
  });

  it('同一次合并里再交（先后、同时）：照前一次写完的样子核对，不算冲突', async () => {
    const s = await serviceSetup();
    const submit = await s.merge();
    expect(
      await submit({ digest: '往事', update: [{ ref: 'b00001', content: 'Alice（uid 1）一' }] }),
    ).toBe('已合并：往事已更新，更新 1 条记忆。');
    expect(
      await submit({
        digest: '往事又改',
        update: [{ ref: 'b00001', content: 'Alice（uid 1）一改' }],
      }),
    ).toBe('已合并：往事已更新，更新 1 条记忆。');

    // 同时交（同一步里的两次调用）：排成先后
    const again = await s.merge();
    expect(
      await Promise.all([
        again({ digest: '第三版', delete: ['b00002'] }),
        again({ digest: '第四版', update: [{ ref: 'b00001', content: 'Alice（uid 1）一又改' }] }),
      ]),
    ).toEqual(['已合并：往事已更新，删除 1 条记忆。', '已合并：往事已更新，更新 1 条记忆。']);
    const after = await s.state();
    expect(after.digest?.content).toBe('第四版');
    expect(after.memories.map((memory) => memory.content)).toEqual([
      'Alice（uid 1）一又改',
      '回答尽量简短',
    ]);
    expect(s.entries.filter((entry) => entry.msg === 'memory.merge_conflict')).toEqual([]);
  });
});

describe('merge_memories：冲突', () => {
  it('要更新的那条在取快照以后被别人改过：冲突，整次不写', async () => {
    const s = await serviceSetup();
    const submit = await s.merge();
    await s.service.panel.update(s.conversationId, 'b00001', '面板改的');
    const before = await s.state();

    expect(
      await submit({
        digest: '往事',
        update: [{ ref: 'b00001', content: '一' }],
        delete: ['b00002'],
      }),
    ).toBe('conflict');
    expect(await s.state()).toEqual(before);
  });

  it('要删的那条在取快照以后被删了：冲突，整次不写', async () => {
    const s = await serviceSetup();
    const submit = await s.merge();
    await s.service.assistant({ replyId: 'r1' }).delete(s.conversationId, ['b00002']);
    const before = await s.state();

    expect(await submit({ digest: '往事', delete: ['b00002'] })).toBe('conflict');
    expect(await s.state()).toEqual(before);
  });

  it('往事在取快照以后被面板改过（或删了）：冲突，整次不写', async () => {
    const s = await serviceSetup();
    await (
      await s.merge()
    )({ digest: '往事' });
    const submit = await s.merge();
    const digest = (await s.state()).digest!;
    await s.service.panel.update(s.conversationId, digest.ref, '面板改的往事');
    const before = await s.state();

    expect(await submit({ digest: '合并的往事', update: [{ ref: 'b00001', content: '一' }] })).toBe(
      'conflict',
    );
    expect(await s.state()).toEqual(before);

    const again = await s.merge();
    await s.service.panel.delete(s.conversationId, [digest.ref]);
    expect(await again({ digest: '合并的往事' })).toBe('conflict');
    expect((await s.state()).digest).toBeUndefined();
  });

  it('别的、这次不动的记忆被改了：不算冲突', async () => {
    const s = await serviceSetup();
    const submit = await s.merge();
    await s.service.panel.update(s.conversationId, 'b00003', '回答长一点也行');

    expect(await submit({ digest: '往事', delete: ['b00002'] })).toBe(
      '已合并：往事已更新，删除 1 条记忆。',
    );
  });
});

describe('三个工具、整理碰不到往事；普通记忆满 100 条时往事不占名额', () => {
  it('回复里、整理时按往事的编号更新、删除：「此会话没有记忆」；查重、上限不算往事', async () => {
    const s = await serviceSetup();
    await (
      await s.merge()
    )({ digest: '回答尽量简短的往事' });
    const digest = (await s.state()).digest!;
    const tools = Object.fromEntries(
      createMemoryTools(() => s.service).map((tool) => [tool.name, tool]),
    );
    const call = async (name: string, input: unknown, purpose: 'reply' | 'curate') => {
      const tool = tools[name]!;
      try {
        return await tool.execute(tool.input.parse(input), { ...s.ctx, replyId: 'r1', purpose });
      } catch (error) {
        return { error: (error as Error).message };
      }
    };

    for (const purpose of ['reply', 'curate'] as const) {
      expect(
        await call('update_memory', { memory: `#${digest.ref}`, content: '改掉往事' }, purpose),
      ).toEqual({ error: `此会话没有记忆 #${digest.ref}` });
      expect(await call('delete_memory', { memories: [digest.ref] }, purpose)).toEqual({
        error: `此会话没有记忆 #${digest.ref}，未删除任何记忆`,
      });
    }
    // 和往事的内容相同不算重复
    expect(await call('add_memory', { content: '回答尽量简短的往事' }, 'reply')).toMatch(/^已新增/);
    expect((await s.state()).digest).toEqual(digest);

    // 普通记忆加到 100 条：往事不占名额
    const editor = s.service.curate({ replyId: 'c1' });
    for (let index = (await s.state()).memories.length; index < 100; index++) {
      expect((await editor.add(s.conversationId, `第 ${index} 条`)).ok).toBe(true);
    }
    expect(await s.storage.countMemories(s.conversationId)).toBe(100);
    expect(await editor.add(s.conversationId, '第 101 条')).toEqual({
      ok: false,
      problem: { code: 'full' },
    });
  });
});

// ─── 面板的接口、手动合并 ──────────────────────────────────────────────────

type StreamResult = Awaited<ReturnType<MockLanguageModelV4['doStream']>>;
type StreamPart = StreamResult['stream'] extends ReadableStream<infer P> ? P : never;
type Script = StreamPart[] | Error | { gate: Promise<void>; then: StreamPart[] };

const finish = (reason: 'stop' | 'tool-calls'): StreamPart => ({
  type: 'finish',
  finishReason: { unified: reason, raw: undefined },
  usage: {
    inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: 2, text: 2, reasoning: undefined },
  },
});
const answer = (text: string): StreamPart[] => [
  { type: 'text-start', id: 't' },
  { type: 'text-delta', id: 't', delta: text },
  { type: 'text-end', id: 't' },
  finish('stop'),
];
let callIds = 0;
const submitCall = (input: unknown): StreamPart[] => [
  {
    type: 'tool-call',
    toolCallId: `merge-${++callIds}`,
    toolName: 'merge_memories',
    input: JSON.stringify(input),
  },
  finish('tool-calls'),
];

/** 依次回应每次请求：段数组原样输出；Error 则请求失败；gate 先等它放行 */
function scripted(...steps: Script[]): MockLanguageModelV4 {
  let index = 0;
  return new MockLanguageModelV4({
    doStream: async () => {
      const step = steps[index++];
      if (step === undefined) throw new Error('mock 模型没有更多脚本');
      if (step instanceof Error) throw step;
      if ('gate' in step) {
        await step.gate;
        return { stream: simulateReadableStream({ chunks: step.then }) };
      }
      return { stream: simulateReadableStream({ chunks: step }) };
    },
  });
}

type MergeEvent =
  | { event: 'merge_start'; data: MemoryMergeStartEvent }
  | { event: 'merge_end'; data: MemoryMergeEndEvent };

/**
 * 连上 SSE，记下收到的 memory、merge_start、merge_end 事件。memory() 等推完以后取走 memory 事件；merges() 取走
 * 合并的两种事件（按收到的先后）；ended(n) 等收到第 n 个 merge_end
 */
async function listen(service: Awaited<ReturnType<typeof testService>>) {
  const response = await service.request('/api/events');
  const reader = response.body!.getReader();
  cleanups.push(() => reader.cancel());
  const received: MemoryEvent[] = [];
  const merges: MergeEvent[] = [];
  let ends = 0;
  let buffer = '';
  const decoder = new TextDecoder();
  void (async () => {
    for (let r = await reader.read(); !r.done; r = await reader.read()) {
      buffer += decoder.decode(r.value, { stream: true });
      const blocks = buffer.split('\n\n');
      buffer = blocks.pop()!;
      for (const block of blocks) {
        const lines = block.split('\n');
        const event = lines.find((line) => line.startsWith('event: '))?.slice(7);
        const data = lines.find((line) => line.startsWith('data: '))?.slice(6);
        if (!data) continue;
        if (event === 'memory') received.push(JSON.parse(data) as MemoryEvent);
        if (event === 'merge_start' || event === 'merge_end') {
          merges.push({ event, data: JSON.parse(data) } as MergeEvent);
          if (event === 'merge_end') ends++;
        }
      }
    }
  })().catch(() => {});
  while (service.events.size === 0) await new Promise((r) => setTimeout(r, 5));
  return {
    async memory(): Promise<MemoryEvent[]> {
      await service.relay.settled();
      await new Promise((r) => setTimeout(r, 30));
      return received.splice(0);
    },
    merges: () => merges.splice(0),
    async ended(count = 1): Promise<void> {
      const deadline = performance.now() + 5000;
      while (ends < count) {
        if (performance.now() > deadline) throw new Error('等 merge_end 超时');
        await new Promise((r) => setTimeout(r, 5));
      }
    },
  };
}

/** 照服务的接法装一套（假时钟），建好一个网页会话；settings 给了时设置从它取 */
async function apiSetup({
  model = scripted(),
  settings,
}: { model?: MockLanguageModelV4; settings?: Settings } = {}) {
  const clock = fakeClock(t0);
  const service = await testService({
    clock,
    model,
    ...(settings ? { settings: { current: settings } } : {}),
  });
  cleanups.push(() => service.sessions?.close(0, 300));
  cleanups.push(() => service.merging.close());
  const conversationId = await service.observed.createConversation({ platform: 'web' });
  const call = async <T>(method: string, path: string, body?: unknown) => {
    const response = await service.request(`/api${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: (await response.json()) as T };
  };
  const path = `/conversations/${conversationId}/memories`;
  const api = {
    get: () => call<MemoriesResponse>('GET', path),
    update: (ref: string, content: string) =>
      call<MemoryResponse | MemoryErrorResponse>('PUT', `${path}/${ref}`, { content }),
    remove: (ref: string) => call<MemoryDeleteResponse>('DELETE', `${path}/${ref}`, {}),
    clear: () => call<MemoryClearResponse>('DELETE', path, {}),
    undo: (token: string) =>
      call<MemoryUndoResponse | MemoryErrorResponse>('POST', `${path}/undo`, { undo: token }),
    merge: () => call<MemoryMergeStartResponse | MemoryErrorResponse>('POST', `${path}/merge`, {}),
    restore: (backupId: number) =>
      call<MemoryResponse | MemoryErrorResponse>(
        'POST',
        `/conversations/${conversationId}/memory-backups/${backupId}/restore`,
        {},
      ),
  };
  /** 直接往存储里写一条普通记忆（at 是新增的时间） */
  const seed = (content: string, at: string) =>
    service.storage.addMemory({ conversationId, content, by: 'assistant', at });
  /** 直接合并出一条往事 */
  const digestOf = async (content: string) => {
    await service.storage.mergeMemories({
      conversationId,
      digest: content,
      updates: [],
      deletes: [],
      expected: {
        memories: [],
        digest: await service.storage.memoryDigest(conversationId),
      },
      by: 'merge',
      at: '2026-12-12T00:00:00.000Z',
    });
    return (await service.storage.memoryDigest(conversationId))!;
  };
  return { service, clock, conversationId, api, seed, digestOf, model };
}

describe('面板的接口：往事', () => {
  it('列出时往事单独给出，不在普通记忆里；留底里往事的旧版标着；limits 带往事的上限', async () => {
    const s = await apiSetup();
    const memory = await s.seed('回答尽量简短', '2026-11-20T02:00:00.000Z');
    const first = await s.digestOf('第一版');
    await s.digestOf('第二版');

    const { status, body } = await s.api.get();
    expect(status).toBe(200);
    expect(body.memories).toEqual([memory]);
    expect(body.digest).toEqual({ ...first, content: '第二版' });
    expect(body.backups).toEqual([
      expect.objectContaining({ kind: 'update', changedBy: 'merge', memory: first }),
    ]);
    expect(body.backups[0]!.memory.digest).toBe(true);
    expect(body.limits.digestMaxChars).toBe(1500);
  });

  it('面板改往事走更新：上限 1500 字，不查日期；普通的仍是 200', async () => {
    const s = await apiSetup();
    const memory = await s.seed('回答尽量简短', '2026-11-20T02:00:00.000Z');
    const digest = await s.digestOf('往事');

    const long = await s.api.update(digest.ref, '字'.repeat(1501));
    expect(long).toEqual({
      status: 400,
      body: { code: 'too-long', error: '记忆内容超过 1500 字（当前 1501 字）', chars: 1501 },
    });
    const ok = await s.api.update(
      digest.ref.toUpperCase(),
      `${'字'.repeat(1480)} 2026-12-12（周日）`,
    );
    expect(ok.status).toBe(200);
    expect((ok.body as MemoryResponse).memory).toMatchObject({
      ref: digest.ref,
      updatedBy: 'panel',
      createdBy: 'merge',
      digest: true,
    });
    expect((await s.service.storage.listMemories(s.conversationId)).length).toBe(1);

    expect((await s.api.update(memory.ref, '字'.repeat(201))).body).toMatchObject({
      code: 'too-long',
      error: '记忆内容超过 200 字（当前 201 字）',
    });
  });

  it('删往事走删除，带撤销；撤销时原样放回成往事', async () => {
    const s = await apiSetup();
    const digest = await s.digestOf('往事');

    const removed = await s.api.remove(digest.ref);
    expect(removed.status).toBe(200);
    expect(removed.body.deleted).toEqual(digest);
    expect(await s.service.storage.memoryDigest(s.conversationId)).toBeUndefined();

    const undone = await s.api.undo(removed.body.undo);
    expect(undone).toEqual({ status: 200, body: { memories: [digest] } });
    expect(await s.service.storage.memoryDigest(s.conversationId)).toEqual(digest);
  });

  it('清空连往事一起清；撤销时原样放回；期间已经有了另一条往事时整次不放回（编号已被占用）', async () => {
    const s = await apiSetup();
    const memory = await s.seed('回答尽量简短', '2026-11-20T02:00:00.000Z');
    const digest = await s.digestOf('往事');

    const cleared = await s.api.clear();
    expect(cleared.body.deleted).toEqual([memory, digest]);
    expect(await s.api.undo(cleared.body.undo!)).toEqual({
      status: 200,
      body: { memories: [memory, digest] },
    });
    expect(await s.service.storage.memoryDigest(s.conversationId)).toEqual(digest);

    const again = await s.api.clear();
    await s.digestOf('期间合并的往事');
    expect(await s.api.undo(again.body.undo!)).toEqual({
      status: 409,
      body: { code: 'ref-taken', error: '编号已被占用，无法撤销' },
    });
    expect(await s.service.storage.listMemories(s.conversationId)).toEqual([]);
    expect((await s.service.storage.memoryDigest(s.conversationId))?.content).toBe(
      '期间合并的往事',
    );
  });

  it('恢复往事的「更新」留底：内容放回往事；往事已经不在时「此记忆已被删除，无法恢复」', async () => {
    const s = await apiSetup();
    const first = await s.digestOf('第一版');
    await s.digestOf('第二版');
    const [backup] = (await s.api.get()).body.backups;

    expect(await s.api.restore(backup!.id)).toEqual({ status: 200, body: { memory: first } });

    await s.digestOf('第三版');
    const [again] = (await s.api.get()).body.backups;
    await s.api.remove(first.ref);
    expect(await s.api.restore(again!.id)).toEqual({
      status: 409,
      body: { code: 'memory-missing', error: '此记忆已被删除，无法恢复' },
    });
  });
});

describe('手动合并', () => {
  const started = { status: 202, body: { result: 'started' } };

  it('马上回 202 已开始；随即推 merge_start（by panel），做完推 merge_end 带结果；请求里是全部记忆；memory 事件的条数只数普通的', async () => {
    const model = scripted(
      submitCall({
        digest: '十一月 Alice 去了杭州。',
        update: [{ ref: 'b00001', content: 'Alice（uid 1）喜欢猫' }],
        delete: ['b00002'],
      }),
    );
    const s = await apiSetup({ model });
    await s.seed('Alice（uid 1）喜欢猫；2026-11-21（周六）去了杭州', '2026-11-20T02:00:00.000Z');
    await s.seed('Bob（uid 2）问过显卡的价格', '2026-11-25T02:00:00.000Z');
    await s.seed('回答尽量简短', '2026-12-18T02:00:00.000Z');
    const events = await listen(s.service);

    expect(await s.api.merge()).toEqual(started);
    await events.ended();

    const id = s.conversationId;
    expect(events.merges()).toEqual([
      { event: 'merge_start', data: { conversationId: id, by: 'panel' } },
      {
        event: 'merge_end',
        data: {
          conversationId: id,
          by: 'panel',
          result: 'merged',
          digest: true,
          updated: 1,
          deleted: 1,
        },
      },
    ]);
    expect(model.doStreamCalls).toHaveLength(1);
    expect(JSON.stringify(model.doStreamCalls[0]!.prompt)).toContain('#b00003（新增 2026-12-18');
    const { body } = await s.api.get();
    expect(body).not.toHaveProperty('merging');
    expect(body.memories.map((memory) => memory.content)).toEqual([
      'Alice（uid 1）喜欢猫',
      '回答尽量简短',
    ]);
    expect(body.digest?.content).toBe('十一月 Alice 去了杭州。');
    // 会话的行、memory 事件带的条数只数普通的
    expect(await events.memory()).toEqual([{ conversationId: id, count: 2 }]);
    const row = (await (
      await s.service.request(`/api/conversations/${id}`)
    ).json()) as ConversationResponse;
    expect(row.conversation.memories).toBe(2);
    const calls = await (await s.service.storage.openConversation(id)).calls();
    expect(calls).toMatchObject([{ purpose: 'merge', outcome: 'completed' }]);
  });

  it('同一步里调了两次 merge_memories：两次都写，merge_end 是合并了、条数是两次之和，不记冲突', async () => {
    const model = scripted([
      ...submitCall({ digest: '往事甲', delete: ['b00002'] }).slice(0, -1),
      ...submitCall({
        digest: '往事乙',
        update: [{ ref: 'b00001', content: 'Alice（uid 1）喜欢猫' }],
        delete: ['b00003'],
      }),
    ]);
    const s = await apiSetup({ model });
    await s.seed('Alice（uid 1）喜欢猫；2026-11-21（周六）去了杭州', '2026-11-20T02:00:00.000Z');
    await s.seed('Bob（uid 2）问过显卡的价格', '2026-11-25T02:00:00.000Z');
    await s.seed('Carol（uid 3）去过上海', '2026-11-26T02:00:00.000Z');
    await s.seed('回答尽量简短', '2026-12-18T02:00:00.000Z');
    const events = await listen(s.service);

    expect(await s.api.merge()).toEqual(started);
    await events.ended();

    expect(events.merges().at(-1)!.data).toMatchObject({
      result: 'merged',
      digest: true,
      updated: 1,
      deleted: 2,
    });
    expect(model.doStreamCalls).toHaveLength(1);
    const { body } = await s.api.get();
    expect(body.memories.map((memory) => memory.content)).toEqual([
      'Alice（uid 1）喜欢猫',
      '回答尽量简短',
    ]);
    expect(['往事甲', '往事乙']).toContain(body.digest?.content);
    const logged = s.service.entries.map((entry) => entry.msg);
    expect(logged.filter((msg) => msg === 'memory.merged')).toHaveLength(2);
    expect(logged).not.toContain('memory.merge_conflict');
    expect(logged).not.toContain('memory_merge.conflict');
    expect(
      s.service.entries.find((entry) => entry.msg === 'memory_merge.end')?.fields,
    ).toMatchObject({ outcome: 'submitted', toolCalls: 2 });
  });

  it('交来的更新丢了 uid：工具报错、什么都没写，她照报错重交以后合并了', async () => {
    const model = scripted(
      submitCall({ digest: '往事', update: [{ ref: 'b00001', content: '喜欢猫' }] }),
      submitCall({ digest: '往事', update: [{ ref: 'b00001', content: 'Alice（uid 1）喜欢猫' }] }),
    );
    const s = await apiSetup({ model });
    await s.seed('Alice（uid 1）喜欢猫；2026-11-21（周六）去了杭州', '2026-11-20T02:00:00.000Z');
    const events = await listen(s.service);

    expect(await s.api.merge()).toEqual(started);
    await events.ended();

    expect(model.doStreamCalls).toHaveLength(2);
    expect(JSON.stringify(model.doStreamCalls[1]!.prompt)).toContain(
      '记忆 #b00001 更新后缺少 uid 1，须照原文保留',
    );
    expect(events.merges().at(-1)!.data).toMatchObject({ result: 'merged', updated: 1 });
    expect((await s.api.get()).body.memories.map((memory) => memory.content)).toEqual([
      'Alice（uid 1）喜欢猫',
    ]);
  });

  it('不用合并：没有新增日期早于 14 天前的记忆时照样 202、推开始和结束（no-candidates），不发请求；她回了文字；交来的和现在一样', async () => {
    const recent = await apiSetup();
    await recent.seed('回答尽量简短', '2026-12-05T02:00:00.000Z');
    const recentEvents = await listen(recent.service);
    expect(await recent.api.merge()).toEqual(started);
    await recentEvents.ended();
    expect(recentEvents.merges().map(({ event, data }) => [event, data])).toEqual([
      ['merge_start', { conversationId: recent.conversationId, by: 'panel' }],
      [
        'merge_end',
        {
          conversationId: recent.conversationId,
          by: 'panel',
          result: 'nothing',
          reason: 'no-candidates',
        },
      ],
    ]);
    expect(recent.model.doStreamCalls).toEqual([]);

    const declined = await apiSetup({ model: scripted(answer('无需合并')) });
    await declined.seed('Alice（uid 1）喜欢猫', '2026-11-20T02:00:00.000Z');
    const declinedEvents = await listen(declined.service);
    expect(await declined.api.merge()).toEqual(started);
    await declinedEvents.ended();
    expect(declinedEvents.merges().at(-1)!.data).toMatchObject({
      result: 'nothing',
      reason: 'declined',
    });

    const unchanged = await apiSetup({ model: scripted(submitCall({ digest: '往事' })) });
    await unchanged.seed('Alice（uid 1）喜欢猫', '2026-11-20T02:00:00.000Z');
    await unchanged.digestOf('往事');
    const unchangedEvents = await listen(unchanged.service);
    expect(await unchanged.api.merge()).toEqual(started);
    await unchangedEvents.ended();
    expect(unchangedEvents.merges().at(-1)!.data).toMatchObject({
      result: 'nothing',
      reason: 'unchanged',
    });
  });

  it('正在合并：列出时带 merging；再点 409「正在合并往事，请稍后」，不排队、不推事件；结束以后 merging 没了，能再点', async () => {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const model = scripted({ gate, then: answer('无需合并') }, answer('无需合并'));
    const s = await apiSetup({ model });
    await s.seed('Alice（uid 1）喜欢猫', '2026-11-20T02:00:00.000Z');
    const events = await listen(s.service);

    expect(await s.api.merge()).toEqual(started);
    expect((await s.api.get()).body.merging).toBe(true);
    while (model.doStreamCalls.length === 0) await new Promise((r) => setTimeout(r, 5));
    expect(await s.api.merge()).toEqual({
      status: 409,
      body: { code: 'merging', error: '正在合并往事，请稍后' },
    });
    open();
    await events.ended();
    expect(events.merges().map(({ event }) => event)).toEqual(['merge_start', 'merge_end']);
    expect(model.doStreamCalls).toHaveLength(1);
    expect((await s.api.get()).body).not.toHaveProperty('merging');

    expect(await s.api.merge()).toEqual(started);
    await events.ended(2);
    expect(model.doStreamCalls).toHaveLength(2);
  });

  it('失败：请求出错、冲突时 merge_end 是 failed（error、conflict），详情只进日志', async () => {
    const failing = await apiSetup({ model: scripted(new Error('连不上')) });
    await failing.seed('Alice（uid 1）喜欢猫', '2026-11-20T02:00:00.000Z');
    const failingEvents = await listen(failing.service);
    expect(await failing.api.merge()).toEqual(started);
    await failingEvents.ended();
    expect(failingEvents.merges().at(-1)!.data).toEqual({
      conversationId: failing.conversationId,
      by: 'panel',
      result: 'failed',
      reason: 'error',
    });
    expect(failing.service.entries.some((entry) => entry.msg === 'memory_merge.failed')).toBe(true);

    // 冲突：她交之前面板改了要更新的那一条
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const model = scripted({
      gate,
      then: submitCall({ digest: '往事', update: [{ ref: 'b00001', content: '一' }] }),
    });
    const conflict = await apiSetup({ model });
    await conflict.seed('Alice（uid 1）喜欢猫', '2026-11-20T02:00:00.000Z');
    const conflictEvents = await listen(conflict.service);
    expect(await conflict.api.merge()).toEqual(started);
    while (model.doStreamCalls.length === 0) await new Promise((r) => setTimeout(r, 5));
    await conflict.api.update('b00001', '面板改的');
    open();
    await conflictEvents.ended();
    expect(conflictEvents.merges().at(-1)!.data).toMatchObject({
      result: 'failed',
      reason: 'conflict',
    });
    expect(conflict.service.entries.some((entry) => entry.msg === 'memory_merge.conflict')).toBe(
      true,
    );
    expect(await conflict.service.storage.memoryDigest(conflict.conversationId)).toBeUndefined();
  });

  it('不看记忆的开关和定期合并的开关', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'luoli-merge-')), 'settings.json');
    cleanups.push(() => rmSync(dirname(path), { recursive: true, force: true }));
    const parsed = parseServerConfig(
      {
        LUOLI_BASE_URL: 'https://api.example.com/v1',
        LUOLI_MODEL: 'some-model',
        LUOLI_SETTINGS_FILE: path,
        LUOLI_MEMORY: 'off',
        LUOLI_MEMORY_MERGE: 'off',
      },
      { systemUser: () => 'alice', file: readSettingsFile(path) },
    );
    if (!parsed.ok) throw new Error(parsed.error);
    const s = await apiSetup({ model: scripted(answer('无需合并')), settings: parsed.settings });
    await s.seed('Alice（uid 1）喜欢猫', '2026-11-20T02:00:00.000Z');
    const events = await listen(s.service);

    expect(await s.api.merge()).toEqual(started);
    await events.ended();
    expect(events.merges().at(-1)!.data).toMatchObject({ result: 'nothing', reason: 'declined' });
  });
});

// ─── 定时 ────────────────────────────────────────────────────────────────

/** 定时合并：存储（内存的）里几个会话，合并的执行是假的（记下合并了哪些会话，够格的才算） */
async function scheduleSetup({
  start,
  last,
  enabled = () => true,
}: {
  start: string;
  last?: string;
  enabled?: () => boolean;
}) {
  const storage: Storage = testStorage();
  if (last) await storage.setLastScheduledMerge(last);
  const clock = fakeClock(start);
  const { logger, entries } = recordingLogger();
  const merged: string[] = [];
  const merging: Pick<MemoryMerging, 'begin'> = {
    begin(conversationId) {
      merged.push(conversationId);
      return Promise.resolve({ result: 'nothing', reason: 'no-candidates' });
    },
  };
  const a = await storage.createConversation({ platform: 'web' });
  const b = await storage.createConversation({ platform: 'web' });
  const schedule = startMemoryMergeSchedule({ storage, merging, enabled, logger, clock });
  cleanups.push(() => schedule.stop());
  /** 往前走 ms（一分钟一分钟地走，每次等这一次检查和那一轮合并做完），途中到时候的检查都做 */
  const advance = async (ms: number) => {
    let left = ms;
    do {
      const step = Math.min(left, minute);
      clock.advance(step);
      await schedule.settled();
      await schedule.settled();
      left -= step;
    } while (left > 0);
  };
  return { storage, clock, merged, entries, schedule, advance, conversations: [a, b] };
}

describe('定时合并', () => {
  it('每天 04:00（核心服务的时区）一次：逐个合并全部会话，记下这一次的时间；第二天 04:00 再来', async () => {
    // 上海时间 12-19 03:00，昨天做过
    const s = await scheduleSetup({
      start: '2026-12-18T19:00:00.000Z',
      last: '2026-12-17T20:00:00.000Z',
    });
    await s.advance(0);
    expect(s.merged).toEqual([]);

    await s.advance(59 * minute);
    expect(s.merged).toEqual([]);
    await s.advance(minute);
    expect(s.merged).toEqual(s.conversations);
    expect(await s.storage.lastScheduledMerge()).toBe('2026-12-18T20:00:00.000Z');

    // 当天不再做
    for (let i = 0; i < 30; i++) await s.advance(hour / 2);
    expect(s.merged).toHaveLength(2);
    // 第二天 04:00
    await s.advance(9 * hour);
    expect(s.merged).toHaveLength(4);
  });

  it('改了进程的时区（ADR-0034，设置里的时区）：04:00 按此刻的时区算，下一次检查就跟着变', async () => {
    // 上海 12-19 03:30，是东京的 04:30；昨天做过
    const s = await scheduleSetup({
      start: '2026-12-18T19:30:00.000Z',
      last: '2026-12-17T20:00:00.000Z',
    });
    await s.advance(0);
    expect(s.merged).toEqual([]);

    process.env.TZ = 'Asia/Tokyo';
    try {
      await s.advance(minute);
      expect(s.merged).toEqual(s.conversations);
      expect(await s.storage.lastScheduledMerge()).toBe('2026-12-18T19:31:00.000Z');
    } finally {
      process.env.TZ = 'Asia/Shanghai';
    }
  });

  it('开关关着：不合并（不发请求），这一次照样记下，当天拨开也不补', async () => {
    let on = false;
    const s = await scheduleSetup({
      start: '2026-12-18T19:59:00.000Z',
      last: '2026-12-17T20:00:00.000Z',
      enabled: () => on,
    });
    await s.advance(0);
    await s.advance(minute);
    expect(s.merged).toEqual([]);
    expect(await s.storage.lastScheduledMerge()).toBe('2026-12-18T20:00:00.000Z');
    on = true;
    await s.advance(hour);
    expect(s.merged).toEqual([]);
  });

  it('启动时今天的 04:00 已过、上次在那之前（含从没做过）：启动后补做一次，当天不再做', async () => {
    const never = await scheduleSetup({ start: '2026-12-19T02:00:00.000Z' });
    await never.advance(0);
    expect(never.merged).toEqual(never.conversations);
    expect(await never.storage.lastScheduledMerge()).toBe('2026-12-19T02:00:00.000Z');
    for (let i = 0; i < 10; i++) await never.advance(hour);
    expect(never.merged).toHaveLength(2);

    const yesterday = await scheduleSetup({
      start: '2026-12-19T02:00:00.000Z',
      last: '2026-12-17T20:00:00.000Z',
    });
    await yesterday.advance(0);
    expect(yesterday.merged).toHaveLength(2);
  });

  it('启动时今天已经做过、或今天的 04:00 还没到：不补（昨天错过的不补，等 04:00）', async () => {
    const done = await scheduleSetup({
      start: '2026-12-19T02:00:00.000Z',
      last: '2026-12-18T20:30:00.000Z',
    });
    await done.advance(0);
    await done.advance(hour);
    expect(done.merged).toEqual([]);

    const early = await scheduleSetup({
      start: '2026-12-18T18:00:00.000Z',
      last: '2026-12-16T20:00:00.000Z',
    });
    await early.advance(0);
    await early.advance(hour);
    expect(early.merged).toEqual([]);
    await early.advance(hour);
    expect(early.merged).toHaveLength(2);
  });
});

describe('定时合并经真的合并', () => {
  it('定时合并在跑时：列出时带 merging，面板点合并往事回 409', async () => {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const model = scripted({ gate, then: answer('无需合并') });
    const s = await apiSetup({ model });
    await s.seed('Alice（uid 1）喜欢猫', '2026-11-20T02:00:00.000Z');
    const events = await listen(s.service);
    const schedule = startMemoryMergeSchedule({
      storage: s.service.storage,
      merging: s.service.merging,
      enabled: () => true,
      logger: recordingLogger().logger,
      clock: s.clock,
    });
    cleanups.push(() => schedule.stop());

    s.clock.advance(0);
    while (model.doStreamCalls.length === 0) await new Promise((r) => setTimeout(r, 5));
    expect((await s.api.get()).body.merging).toBe(true);
    expect((await s.api.merge()).status).toBe(409);
    open();
    await events.ended();
    await schedule.settled();
    expect((await s.api.get()).body).not.toHaveProperty('merging');
    expect(events.merges().map(({ event, data }) => [event, data.by])).toEqual([
      ['merge_start', 'schedule'],
      ['merge_end', 'schedule'],
    ]);
  });

  it('不够格的会话不发请求；够格的逐个合并，一个失败不影响别的', async () => {
    const model = scripted(new Error('连不上'), answer('无需合并'));
    const s = await apiSetup({ model });
    // 第一个会话（apiSetup 建的）、第二个会话够格，第三个不够格
    const second = await s.service.observed.createConversation({ platform: 'web' });
    const third = await s.service.observed.createConversation({ platform: 'web' });
    await s.seed('Alice（uid 1）喜欢猫', '2026-11-20T02:00:00.000Z');
    await s.service.storage.addMemory({
      conversationId: second,
      content: 'Bob（uid 2）喜欢狗',
      by: 'assistant',
      at: '2026-11-20T02:00:00.000Z',
    });
    await s.service.storage.addMemory({
      conversationId: third,
      content: '最近才记的',
      by: 'assistant',
      at: '2026-12-15T02:00:00.000Z',
    });
    const { logger, entries } = recordingLogger();
    const events = await listen(s.service);
    const schedule = startMemoryMergeSchedule({
      storage: s.service.storage,
      merging: s.service.merging,
      enabled: () => true,
      logger,
      clock: s.clock,
    });
    cleanups.push(() => schedule.stop());

    s.clock.advance(0);
    await schedule.settled();
    await schedule.settled();
    await events.ended(2);

    expect(model.doStreamCalls).toHaveLength(2);
    // 够格的两个会话各推开始、结束（by schedule），不够格的不推
    expect(events.merges().map(({ event, data }) => [event, data])).toEqual([
      ['merge_start', { conversationId: s.conversationId, by: 'schedule' }],
      [
        'merge_end',
        { conversationId: s.conversationId, by: 'schedule', result: 'failed', reason: 'error' },
      ],
      ['merge_start', { conversationId: second, by: 'schedule' }],
      [
        'merge_end',
        { conversationId: second, by: 'schedule', result: 'nothing', reason: 'declined' },
      ],
    ]);
    expect(entries.find((entry) => entry.msg === 'memory_merge.schedule_end')?.fields).toEqual({
      merged: 0,
      nothing: 2,
      busy: 0,
      failed: 1,
    });
  });
});
