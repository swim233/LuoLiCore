import { rmSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { silentLogger, type Memory, type Storage, type ToolContext } from '../../core/index.js';
import type { Settings } from '../settings/settings.js';
import { fakeClock, recordingLogger, testService, testStorage } from '../test-kit.js';
import type {
  ConversationRow,
  MemoriesResponse,
  MemoryClearResponse,
  MemoryDeleteResponse,
  MemoryEvent,
  MemoryResponse,
  MemoryUndoResponse,
} from '../types.js';
import { startBackupPruning } from './prune.js';
import { createMemoryTools } from './tools.js';

// 记忆的接口、memory 事件、留底的清理（ADR-0019）：经真的服务装配（testService，接法同 main.ts）、内存存储、
// 假时钟（记忆的服务的「现在」取它）。洛璃的改动直接调她的三个工具（照核心给的 ctx），不经模型。
// 编号用 testRefs：记忆的第 n 条是 b 加 5 位的 n（全部会话一起数）

const t0 = '2026-11-20T02:00:00.000Z';
const minute = 60_000;
const day = 86_400_000;

const cleanups: Array<() => Promise<unknown> | unknown> = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Reply<T> = { status: number; body: T };

/** 照服务的接法装一套，建好一个网页会话。settings 给了时设置从它取（记忆的开关） */
async function setup({ settings }: { settings?: Settings } = {}) {
  const clock = fakeClock(t0);
  const service = await testService({
    clock,
    ...(settings ? { settings: { current: settings } } : {}),
  });
  const conversationId = await service.observed.createConversation({ platform: 'web' });
  const tools = Object.fromEntries(
    createMemoryTools(() => service.memories).map((tool) => [tool.name, tool]),
  );
  let replies = 0;

  /** 洛璃调一个记忆的工具；replyId 默认每次一个新的（不碰一次回复的上限） */
  async function tool(
    name: 'add_memory' | 'update_memory' | 'delete_memory',
    input: unknown,
    { id = conversationId, replyId = `r${++replies}` }: { id?: string; replyId?: string } = {},
  ): Promise<string> {
    const definition = tools[name]!;
    const ctx: ToolContext = {
      conversation: { id },
      replyId,
      triggers: [],
      abortSignal: new AbortController().signal,
      logger: silentLogger,
      env: {},
    };
    return (await definition.execute(definition.input.parse(input), ctx)) as string;
  }

  async function call<T>(
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<Reply<T>> {
    const response = await service.request(`/api${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      ...(body === undefined
        ? {}
        : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
    });
    return { status: response.status, body: (await response.json()) as T };
  }
  const path = (id = conversationId) => `/conversations/${id}/memories`;
  const api = {
    get: (id?: string) => call<MemoriesResponse>('GET', path(id)),
    add: (content: unknown, id?: string) => call<MemoryResponse>('POST', path(id), { content }),
    update: (ref: string, content: unknown, id?: string) =>
      call<MemoryResponse>('PUT', `${path(id)}/${ref}`, { content }),
    remove: (ref: string, id?: string) =>
      call<MemoryDeleteResponse>('DELETE', `${path(id)}/${ref}`, {}),
    clear: (id?: string) => call<MemoryClearResponse>('DELETE', path(id), {}),
    undo: (token: string, id?: string) =>
      call<MemoryUndoResponse>('POST', `${path(id)}/undo`, { undo: token }),
    restore: (backupId: number | string, id = conversationId) =>
      call<MemoryResponse>('POST', `/conversations/${id}/memory-backups/${backupId}/restore`, {}),
  };
  /** 存储里的记忆（不经接口） */
  const stored = (id = conversationId) => service.storage.listMemories(id);
  const contents = async (id = conversationId) => (await stored(id)).map((m) => m.content);
  /** 直接往存储里写几条（不经记忆的服务），返回编号 */
  const seed = async (count: number, id = conversationId) => {
    const refs: string[] = [];
    for (let i = 1; i <= count; i++) {
      refs.push(
        (await service.storage.addMemory({ conversationId: id, content: `记忆${i}`, by: 'panel' }))
          .ref,
      );
    }
    return refs;
  };
  const logs = (msg: string) => service.entries.filter((entry) => entry.msg === msg);
  return { service, clock, conversationId, tool, call, api, stored, contents, seed, logs };
}

type Setup = Awaited<ReturnType<typeof setup>>;

/**
 * 面板连着 SSE：把收到的事件按顺序记下来（hello 除外）。take(n) 等到收到 n 个 memory 事件（再多等一会儿，
 * 多出来的也一并返回），取走并返回全部的 memory 事件；别的事件留在 others 里
 */
async function connect(s: Setup) {
  const response = await s.service.request('/api/events');
  const reader = response.body!.getReader();
  cleanups.push(() => reader.cancel());
  const received: Array<{ event: string; data: unknown }> = [];
  let buffer = '';
  const decoder = new TextDecoder();
  void (async () => {
    for (let r = await reader.read(); !r.done; r = await reader.read()) {
      buffer += decoder.decode(r.value, { stream: true });
      const blocks = buffer.split('\n\n');
      buffer = blocks.pop()!;
      for (const block of blocks) {
        const lines = block.split('\n');
        const event = lines.find((l) => l.startsWith('event: '))?.slice(7);
        const data = lines.find((l) => l.startsWith('data: '))?.slice(6);
        if (event && data && event !== 'hello') received.push({ event, data: JSON.parse(data) });
      }
    }
  })().catch(() => {});
  while (s.service.events.size === 0) await sleep(5);
  const memoryCount = () => received.filter((r) => r.event === 'memory').length;
  return {
    async take(count: number): Promise<MemoryEvent[]> {
      const deadline = Date.now() + 3000;
      await s.service.relay.settled();
      while (memoryCount() < count) {
        if (Date.now() > deadline) throw new Error(`只收到 ${JSON.stringify(received)}`);
        await sleep(5);
      }
      await s.service.relay.settled();
      await sleep(20);
      const taken = received.filter((r) => r.event === 'memory').map((r) => r.data as MemoryEvent);
      for (let i = received.length - 1; i >= 0; i--) {
        if (received[i]!.event === 'memory') received.splice(i, 1);
      }
      return taken;
    },
    /** 收到的 conversation 事件（取走） */
    async rows(): Promise<ConversationRow[]> {
      await s.service.relay.settled();
      await sleep(20);
      const rows = received.filter((r) => r.event === 'conversation').map((r) => r.data);
      for (let i = received.length - 1; i >= 0; i--) {
        if (received[i]!.event === 'conversation') received.splice(i, 1);
      }
      return rows as ConversationRow[];
    },
  };
}

const at = (ms: number) => new Date(Date.parse(t0) + ms).toISOString();

// ─── 读 ─────────────────────────────────────────────────────────────────

describe('读一个会话的记忆和留底', () => {
  it('记忆按新增的先后，留底由新到旧；满 30 天的留底不给；没有往事时没有这一项；limits 是四个数', async () => {
    const s = await setup();
    await s.api.add('甲');
    s.clock.advance(minute);
    await s.tool('add_memory', { content: '乙' });
    s.clock.advance(minute);
    await s.api.add('丙');
    s.clock.advance(minute);
    await s.tool('update_memory', { memory: '#b00001', content: '甲改' });
    s.clock.advance(minute);
    await s.tool('delete_memory', { memories: ['#b00002'] });

    const { status, body } = await s.api.get();
    expect(status).toBe(200);
    expect(body.memories).toEqual([
      {
        ref: 'b00001',
        content: '甲改',
        createdAt: at(0),
        updatedAt: at(3 * minute),
        createdBy: 'panel',
        updatedBy: 'assistant',
      },
      {
        ref: 'b00003',
        content: '丙',
        createdAt: at(2 * minute),
        updatedAt: at(2 * minute),
        createdBy: 'panel',
        updatedBy: 'panel',
      },
    ]);
    expect(body.backups).toEqual([
      {
        id: 2,
        kind: 'delete',
        changedAt: at(4 * minute),
        changedBy: 'assistant',
        memory: {
          ref: 'b00002',
          content: '乙',
          createdAt: at(minute),
          updatedAt: at(minute),
          createdBy: 'assistant',
          updatedBy: 'assistant',
        },
      },
      {
        id: 1,
        kind: 'update',
        changedAt: at(3 * minute),
        changedBy: 'assistant',
        memory: {
          ref: 'b00001',
          content: '甲',
          createdAt: at(0),
          updatedAt: at(0),
          createdBy: 'panel',
          updatedBy: 'panel',
        },
      },
    ]);
    expect(body).not.toHaveProperty('digest');
    expect(body.limits).toEqual({
      perConversation: 100,
      maxChars: 200,
      digestMaxChars: 1500,
      backupDays: 30,
    });

    // 更新的留底差 1 毫秒满 30 天：还在
    s.clock.advance(3 * minute + 30 * day - 1 - 4 * minute);
    expect((await s.api.get()).body.backups.map((b) => b.id)).toEqual([2, 1]);
    // 正好满 30 天：不给（还没被清掉）
    s.clock.advance(1);
    expect((await s.api.get()).body.backups.map((b) => b.id)).toEqual([2]);
    expect(await s.service.storage.listMemoryBackups(s.conversationId)).toHaveLength(2);
    s.clock.advance(minute);
    expect((await s.api.get()).body.backups).toEqual([]);
  });
});

// ─── 出错 ───────────────────────────────────────────────────────────────

describe('出错', () => {
  it('没有这个会话：404 no-conversation（写的接口也是）', async () => {
    const s = await setup();
    const expected = { status: 404, body: { code: 'no-conversation', error: '没有这个会话' } };
    expect(await s.api.add('甲', 'nope')).toEqual(expected);
    expect(await s.api.update('b00001', '甲', 'nope')).toEqual(expected);
    expect(await s.api.remove('b00001', 'nope')).toEqual(expected);
    expect(await s.api.clear('nope')).toEqual(expected);
    expect(await s.api.undo('token', 'nope')).toEqual(expected);
    expect(await s.api.restore(1, 'nope')).toEqual(expected);
  });

  it('编号已被占用：撤销、恢复删除的留底 409 ref-taken（那句话分别是无法撤销、无法恢复），一条都不放', async () => {
    const s = await setup();
    await s.api.add('甲');
    await s.api.add('乙');
    const { body: cleared } = await s.api.clear();
    // 别的途径把其中一个编号又占上了（存储生成编号时会避开，这里直接放回去来造这种情形）
    await s.service.storage.putBackMemories(s.conversationId, [cleared.deleted[1]!]);
    expect(await s.api.undo(cleared.undo!)).toEqual({
      status: 409,
      body: { code: 'ref-taken', error: '编号已被占用，无法撤销' },
    });
    expect(await s.contents()).toEqual(['乙']);

    await s.tool('add_memory', { content: '丙' });
    const [removed] = (await s.stored()).filter((m) => m.content === '丙');
    await s.tool('delete_memory', { memories: [removed!.ref] });
    await s.service.storage.putBackMemories(s.conversationId, [{ ...removed!, content: '丁' }]);
    const [backup] = (await s.api.get()).body.backups;
    expect(await s.api.restore(backup!.id)).toEqual({
      status: 409,
      body: { code: 'ref-taken', error: '编号已被占用，无法恢复' },
    });
    expect(await s.contents()).toEqual(['乙', '丁']);
  });

  it('更新的留底，那条记忆不在了：409 memory-missing', async () => {
    const s = await setup();
    await s.api.add('甲');
    await s.tool('update_memory', { memory: 'b00001', content: '甲改' });
    await s.api.remove('b00001');
    const [backup] = (await s.api.get()).body.backups;
    expect(await s.api.restore(backup!.id)).toEqual({
      status: 409,
      body: { code: 'memory-missing', error: '此记忆已被删除，无法恢复' },
    });
    expect(await s.stored()).toEqual([]);
    // 留底还在
    expect((await s.api.get()).body.backups).toHaveLength(1);
  });
});

// ─── 清空 ───────────────────────────────────────────────────────────────

describe('清空', () => {
  it('全部删掉，按新增的先后返回、给凭据；不留底，原有的留底还在', async () => {
    const s = await setup();
    await s.tool('add_memory', { content: '甲' });
    await s.tool('delete_memory', { memories: ['b00001'] });
    s.clock.advance(minute);
    await s.api.add('乙');
    s.clock.advance(minute);
    await s.tool('add_memory', { content: '丙' });
    const before = await s.stored();

    const { status, body } = await s.api.clear();
    expect(status).toBe(200);
    expect(body.deleted).toEqual(before);
    expect(body.undo).toEqual(expect.any(String));
    expect(await s.stored()).toEqual([]);
    const { backups } = (await s.api.get()).body;
    expect(backups.map((b) => [b.kind, b.memory.content])).toEqual([['delete', '甲']]);
    expect(s.logs('memory.cleared').map((entry) => entry.fields)).toEqual([
      { conversationId: s.conversationId, by: 'panel', count: 2 },
    ]);
  });
});

// ─── 撤销 ───────────────────────────────────────────────────────────────

describe('撤销', () => {
  it('删一条以后撤销：那一条原样回来（编号、内容、时间、是谁写的）', async () => {
    const s = await setup();
    await s.tool('add_memory', { content: '甲' });
    s.clock.advance(minute);
    await s.api.add('乙');
    s.clock.advance(minute);
    await s.api.update('b00001', '甲改');
    const before = await s.stored();
    const { body: removed } = await s.api.remove('b00001');
    // 凭据 60 秒内有效
    s.clock.advance(30_000);

    const { status, body } = await s.api.undo(removed.undo);
    expect(status).toBe(200);
    expect(body.memories).toEqual([before[0]]);
    expect(body.memories[0]).toMatchObject({
      createdAt: t0,
      updatedAt: at(2 * minute),
      createdBy: 'assistant',
      updatedBy: 'panel',
    });
    expect(await s.stored()).toEqual(before);
    expect(s.logs('memory.put_back').map((entry) => entry.fields)).toEqual([
      { conversationId: s.conversationId, by: 'panel', count: 1 },
    ]);
  });

  it('凭据只能用一次；用到别的会话上不行（凭据不作废）', async () => {
    const s = await setup();
    const other = await s.service.observed.createConversation({ platform: 'web' });
    await s.api.add('甲');
    const { body: removed } = await s.api.remove('b00001');

    expect((await s.api.undo(removed.undo, other)).body).toEqual({
      code: 'undo-expired',
      error: '已无法撤销',
    });
    expect(await s.stored(other)).toEqual([]);
    expect((await s.api.undo(removed.undo)).status).toBe(200);
    expect(await s.api.undo(removed.undo)).toEqual({
      status: 409,
      body: { code: 'undo-expired', error: '已无法撤销' },
    });
    expect(await s.contents()).toEqual(['甲']);
  });

  it('60 秒后作废', async () => {
    const s = await setup();
    await s.api.add('甲');
    await s.api.add('乙');
    const first = (await s.api.remove('b00001')).body.undo;
    const second = (await s.api.remove('b00002')).body.undo;

    s.clock.advance(60_000 - 1);
    expect((await s.api.undo(first)).status).toBe(200);
    s.clock.advance(1);
    expect((await s.api.undo(second)).body).toEqual({ code: 'undo-expired', error: '已无法撤销' });
    expect(await s.contents()).toEqual(['甲']);
  });

  it('撤销时已满（中间又新增了）：409 full，一条都不放回，凭据还能再用', async () => {
    const s = await setup();
    const refs = await s.seed(100);
    const { body: removed } = await s.api.remove(refs[0]!);
    await s.api.add('新的一条');

    expect(await s.api.undo(removed.undo)).toEqual({
      status: 409,
      body: { code: 'full', error: '此会话的记忆已达上限（100 条）' },
    });
    expect(await s.stored()).toHaveLength(100);
    expect(s.logs('memory.put_back')).toEqual([]);

    await s.api.remove(refs[1]!);
    expect((await s.api.undo(removed.undo)).status).toBe(200);
    expect((await s.stored()).map((m) => m.ref)).toContain(refs[0]);
  });
});

// ─── 恢复 ───────────────────────────────────────────────────────────────

describe('恢复一条留底', () => {
  it('删除的留底：那条记忆照原样回来，这条留底没有了', async () => {
    const s = await setup();
    await s.tool('add_memory', { content: '甲' });
    s.clock.advance(minute);
    await s.api.add('乙');
    const [before] = await s.stored();
    s.clock.advance(minute);
    await s.tool('delete_memory', { memories: ['b00001'] });
    const [backup] = (await s.api.get()).body.backups;

    const { status, body } = await s.api.restore(backup!.id);
    expect(status).toBe(200);
    expect(body.memory).toEqual(before);
    expect(await s.contents()).toEqual(['甲', '乙']);
    expect((await s.api.get()).body.backups).toEqual([]);
    expect(s.logs('memory.restored').map((entry) => entry.fields)).toEqual([
      { conversationId: s.conversationId, by: 'panel', count: 1, kind: 'delete' },
    ]);
  });

  it('更新的留底：内容换回更新之前的', async () => {
    const s = await setup();
    await s.api.add('原来的');
    const [before] = await s.stored();
    s.clock.advance(minute);
    await s.tool('update_memory', { memory: 'b00001', content: '被改的' });
    const [backup] = (await s.api.get()).body.backups;

    const { status, body } = await s.api.restore(backup!.id);
    expect(status).toBe(200);
    expect(body.memory).toEqual(before);
    expect((await s.api.get()).body.backups).toEqual([]);
    expect(s.logs('memory.restored').at(-1)!.fields).toMatchObject({ kind: 'update' });
  });

  it('别的会话的留底 id、满 30 天的留底 id：都是没有这条留底', async () => {
    const s = await setup();
    const other = await s.service.observed.createConversation({ platform: 'web' });
    await s.tool('add_memory', { content: '甲' }, { id: other });
    await s.tool('delete_memory', { memories: ['b00001'] }, { id: other });
    const [otherBackup] = (await s.api.get(other)).body.backups;
    const missing = {
      status: 404,
      body: { code: 'backup-missing', error: '此改动记录已不存在' },
    };
    expect(await s.api.restore(otherBackup!.id)).toEqual(missing);
    expect(await s.stored(other)).toEqual([]);

    await s.tool('add_memory', { content: '乙' });
    await s.tool('delete_memory', { memories: ['b00002'] });
    const [old] = (await s.api.get()).body.backups;
    s.clock.advance(30 * day);
    expect(await s.api.restore(old!.id)).toEqual(missing);
    expect(await s.stored()).toEqual([]);
  });
});

// ─── 和洛璃的工具 ─────────────────────────────────────────────────────────

describe('和洛璃的工具', () => {
  it('洛璃删除和面板更新同一条同时来：结果和某一种先后顺序一致', async () => {
    const s = await setup();
    await s.api.add('甲');
    const [removed, updated] = await Promise.all([
      s.tool('delete_memory', { memories: ['b00001'] }),
      s.api.update('b00001', '甲改'),
    ]);
    expect(await s.stored()).toEqual([]);
    // 先删后改：改的时候已经没有了；先改后删：删掉的是改过的
    expect([
      ['已删除 1 条记忆：\n- #b00001：甲', 404],
      ['已删除 1 条记忆：\n- #b00001：甲改', 200],
    ]).toContainEqual([removed, updated.status]);
    // 洛璃删的留了底，面板改的没有
    const { backups } = (await s.api.get()).body;
    expect(backups.map((b) => b.kind)).toEqual(['delete']);
  });
});

// ─── 推给面板 ─────────────────────────────────────────────────────────────

describe('memory 事件', () => {
  it('面板的六种写入各推一个', async () => {
    const s = await setup();
    const sse = await connect(s);
    const id = s.conversationId;
    const one = (count: number) => [{ conversationId: id, count }];

    await s.api.add('甲');
    expect(await sse.take(1)).toEqual(one(1));
    await s.api.update('b00001', '甲改');
    expect(await sse.take(1)).toEqual(one(1));
    const { body: removed } = await s.api.remove('b00001');
    expect(await sse.take(1)).toEqual(one(0));
    await s.api.undo(removed.undo);
    expect(await sse.take(1)).toEqual(one(1));
    const { body: cleared } = await s.api.clear();
    expect(await sse.take(1)).toEqual(one(0));
    await s.api.undo(cleared.undo!);
    expect(await sse.take(1)).toEqual(one(1));
    await s.tool('delete_memory', { memories: ['b00001'] });
    expect(await sse.take(1)).toEqual(one(0));
    const [backup] = (await s.api.get()).body.backups;
    await s.api.restore(backup!.id);
    expect(await sse.take(1)).toEqual(one(1));
  });
});

// ─── 留底的清理 ───────────────────────────────────────────────────────────

describe('留底满 30 天清掉', () => {
  /** 一个会话，里面几条留底（changedAt 各不相同）；返回留底此刻还剩哪几条的函数 */
  async function withBackups(storage: Storage, ages: number[]) {
    const conversationId = await storage.createConversation({ platform: 'web' });
    const added: Memory[] = [];
    for (const [i, age] of ages.entries()) {
      added.push(await storage.addMemory({ conversationId, content: `记忆${i}`, by: 'assistant' }));
      await storage.deleteMemories({
        conversationId,
        refs: [added[i]!.ref],
        by: 'assistant',
        backup: true,
        at: at(-age),
      });
    }
    return async () =>
      (await storage.listMemoryBackups(conversationId)).map((b) => b.memory.content).sort();
  }

  it('启动时清一次、之后每 24 小时清一次，只清早于「现在减 30 天」的；退出以后不再清', async () => {
    const storage = testStorage();
    const left = await withBackups(storage, [31 * day, 29.5 * day, day]);
    const clock = fakeClock(t0);
    const { logger, entries } = recordingLogger();

    const pruning = startBackupPruning({ storage, logger, clock });
    await pruning.settled();
    expect(await left()).toEqual(['记忆1', '记忆2']);
    expect(entries.filter((e) => e.msg === 'memory.backups_pruned').map((e) => e.fields)).toEqual([
      { count: 1 },
    ]);

    // 差 1 毫秒满 24 小时：不清
    clock.advance(day - 1);
    await pruning.settled();
    expect(await left()).toEqual(['记忆1', '记忆2']);
    // 满 24 小时：再清一次（29.5 天的那条这时已经 30.5 天）
    clock.advance(1);
    await pruning.settled();
    expect(await left()).toEqual(['记忆2']);
    expect(entries.filter((e) => e.msg === 'memory.backups_pruned')).toHaveLength(2);

    await pruning.stop();
    expect(clock.pending()).toEqual([]);
    clock.advance(30 * day);
    await pruning.settled();
    expect(await left()).toEqual(['记忆2']);
  });
});
