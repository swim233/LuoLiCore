import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { silentLogger, type Memory, type Storage, type ToolContext } from '../../core/index.js';
import { parseServerConfig } from '../config.js';
import { readSettingsFile } from '../settings/file.js';
import type { Settings } from '../settings/settings.js';
import { fakeClock, recordingLogger, testService, testStorage } from '../test-kit.js';
import type {
  ConversationResponse,
  ConversationRow,
  ConversationsResponse,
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
      digestMaxChars: 1000,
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

  it('没有这个会话：404 no-conversation', async () => {
    const s = await setup();
    expect(await s.api.get('nope')).toEqual({
      status: 404,
      body: { code: 'no-conversation', error: '没有这个会话' },
    });
  });
});

// ─── 新增、更新、删除 ─────────────────────────────────────────────────────

describe('新增、更新、删除', () => {
  it('新增：返回那一条，是谁写的、谁最后改的都是面板', async () => {
    const s = await setup();
    const { status, body } = await s.api.add('小明希望被称为「明哥」');
    expect(status).toBe(200);
    expect(body).toEqual({
      memory: {
        ref: 'b00001',
        content: '小明希望被称为「明哥」',
        createdAt: t0,
        updatedAt: t0,
        createdBy: 'panel',
        updatedBy: 'panel',
      },
    });
    expect(await s.stored()).toEqual([body.memory]);
  });

  it('更新：编号不带 #、大写也认；谁最后改的是面板，是谁写的不变；不留底', async () => {
    const s = await setup();
    await s.tool('add_memory', { content: '旧的' });
    s.clock.advance(minute);
    const { status, body } = await s.api.update('B00001', '新的');
    expect(status).toBe(200);
    expect(body.memory).toEqual({
      ref: 'b00001',
      content: '新的',
      createdAt: t0,
      updatedAt: at(minute),
      createdBy: 'assistant',
      updatedBy: 'panel',
    });
    expect((await s.api.get()).body.backups).toEqual([]);
  });

  it('删除：返回被删的那一条和撤销的凭据；不留底', async () => {
    const s = await setup();
    await s.tool('add_memory', { content: '甲' });
    await s.api.add('乙');
    const before = (await s.stored())[0]!;

    const { status, body } = await s.api.remove('b00001');
    expect(status).toBe(200);
    expect(body.deleted).toEqual(before);
    expect(body.undo).toEqual(expect.any(String));
    expect(body.undo.length).toBeGreaterThanOrEqual(20);
    expect(await s.contents()).toEqual(['乙']);
    expect((await s.api.get()).body.backups).toEqual([]);
  });

  it('整理内容、按码点数 200 字：和洛璃的工具是同一套', async () => {
    const s = await setup();
    // 零宽空格去掉，中间的空白压成一个空格，首尾空白去掉
    expect((await s.api.add('  小明\n喜欢​   猫 \t')).body.memory.content).toBe('小明 喜欢 猫');
    // 一个表情是一个码点（两个 UTF-16 单元）：200 个刚好，201 个超了
    expect((await s.api.add('😀'.repeat(200))).status).toBe(200);
    expect(await s.api.add('😁'.repeat(201))).toEqual({
      status: 400,
      body: { code: 'too-long', error: '记忆内容超过 200 字（当前 201 字）', chars: 201 },
    });
    await expect(s.tool('add_memory', { content: '😁'.repeat(201) })).rejects.toThrow(
      '记忆内容超过 200 字（当前 201 字）',
    );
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

  it('内容是空的：400 empty；内容太长：400 too-long，带 chars', async () => {
    const s = await setup();
    expect(await s.api.add(' ​‍ \n')).toEqual({
      status: 400,
      body: { code: 'empty', error: '记忆内容不能为空' },
    });
    expect(await s.api.add('x'.repeat(236))).toEqual({
      status: 400,
      body: { code: 'too-long', error: '记忆内容超过 200 字（当前 236 字）', chars: 236 },
    });
    await s.api.add('甲');
    expect((await s.api.update('b00001', '   ')).body).toEqual({
      code: 'empty',
      error: '记忆内容不能为空',
    });
    expect(await s.contents()).toEqual(['甲']);
  });

  it('已有 100 条：新增 409 full', async () => {
    const s = await setup();
    await s.seed(100);
    expect(await s.api.add('第 101 条')).toEqual({
      status: 409,
      body: { code: 'full', error: '此会话的记忆已达上限（100 条）' },
    });
    expect(await s.stored()).toHaveLength(100);
  });

  it('内容相同：新增、更新 409 duplicate，带那一条的编号（不带 #）', async () => {
    const s = await setup();
    await s.api.add('甲');
    await s.api.add('乙');
    expect(await s.api.add(' 甲 ')).toEqual({
      status: 409,
      body: { code: 'duplicate', error: '已有内容相同的记忆', ref: 'b00001' },
    });
    expect(await s.api.update('b00002', '甲')).toEqual({
      status: 409,
      body: { code: 'duplicate', error: '已有内容相同的记忆', ref: 'b00001' },
    });
  });

  it('没有这一条：更新、删除 404 missing（认不出的编号也是）', async () => {
    const s = await setup();
    await s.api.add('甲');
    const missing = { status: 404, body: { code: 'missing', error: '此记忆已不存在' } };
    expect(await s.api.update('b00009', '乙')).toEqual(missing);
    expect(await s.api.update('那条', '乙')).toEqual(missing);
    expect(await s.api.remove('b00009')).toEqual(missing);
    expect(await s.api.remove('zz')).toEqual(missing);
    expect(await s.contents()).toEqual(['甲']);
  });

  it('凭据不对：409 undo-expired', async () => {
    const s = await setup();
    expect(await s.api.undo('not-a-token')).toEqual({
      status: 409,
      body: { code: 'undo-expired', error: '已无法撤销' },
    });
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

  it('没有这条留底：404 backup-missing', async () => {
    const s = await setup();
    expect(await s.api.restore(999)).toEqual({
      status: 404,
      body: { code: 'backup-missing', error: '此改动记录已不存在' },
    });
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

  it('参数不对：400 照现有的写法（没有代号）', async () => {
    const s = await setup();
    for (const reply of [
      await s.call('POST', `/conversations/${s.conversationId}/memories`, { content: 1 }),
      await s.call('POST', `/conversations/${s.conversationId}/memories`, {}),
      await s.call('POST', `/conversations/${s.conversationId}/memories/undo`, { undo: '' }),
      await s.call('DELETE', `/conversations/${s.conversationId}/memories`, []),
      await s.api.restore('abc'),
      await s.api.restore(0),
      await s.api.restore('1.5'),
    ]) {
      expect(reply.status).toBe(400);
      expect(reply.body).toEqual({ error: expect.stringMatching(/^请求参数不对/) });
    }
  });

  it('请求体太大：413', async () => {
    const s = await setup();
    expect(await s.api.add('x'.repeat(16 * 1024))).toEqual({
      status: 413,
      body: { error: '请求体太大' },
    });
    expect(await s.stored()).toEqual([]);
  });

  it('核心服务正在退出：写的六个 503，读照常', async () => {
    const s = await setup();
    await s.api.add('甲');
    s.service.closing();
    const leaving = { status: 503, body: { error: '核心服务正在退出' } };
    expect(await s.api.add('乙')).toEqual(leaving);
    expect(await s.api.update('b00001', '乙')).toEqual(leaving);
    expect(await s.api.remove('b00001')).toEqual(leaving);
    expect(await s.api.clear()).toEqual(leaving);
    expect(await s.api.undo('token')).toEqual(leaving);
    expect(await s.api.restore(1)).toEqual(leaving);
    expect((await s.api.get()).status).toBe(200);
    expect(await s.contents()).toEqual(['甲']);
  });

  it('访问控制：不是 application/json 415，Host 不对 403', async () => {
    const s = await setup();
    const response = await s.service.request(`/api/conversations/${s.conversationId}/memories`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: JSON.stringify({ content: '甲' }),
    });
    expect(response.status).toBe(415);
    expect(
      (
        await s.call(
          'POST',
          `/conversations/${s.conversationId}/memories`,
          { content: '甲' },
          {
            host: 'evil.example:7310',
          },
        )
      ).status,
    ).toBe(403);
    expect(await s.stored()).toEqual([]);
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

  it('本来就是空的：成功，被删的是空的，没有凭据，不记日志', async () => {
    const s = await setup();
    expect(await s.api.clear()).toEqual({ status: 200, body: { deleted: [] } });
    expect(s.logs('memory.cleared')).toEqual([]);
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

  it('清空以后撤销：全部回来，先后不变', async () => {
    const s = await setup();
    for (const content of ['甲', '乙', '丙']) {
      await s.api.add(content);
      s.clock.advance(minute);
    }
    const before = await s.stored();
    const { body: cleared } = await s.api.clear();
    // 清空以后又新增了一条，新增的时间最晚
    await s.api.add('丁');

    const { status, body } = await s.api.undo(cleared.undo!);
    expect(status).toBe(200);
    expect(body.memories).toEqual(before);
    expect(await s.contents()).toEqual(['甲', '乙', '丙', '丁']);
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

  it('清空以后撤销会超过上限：一条都不放回', async () => {
    const s = await setup();
    await s.seed(3);
    const { body: cleared } = await s.api.clear();
    await s.seed(98);
    expect((await s.api.undo(cleared.undo!)).body).toEqual({
      code: 'full',
      error: '此会话的记忆已达上限（100 条）',
    });
    expect(await s.stored()).toHaveLength(98);
  });

  it('最多同时留 100 个凭据：第 101 个挤掉最早的那个', async () => {
    const s = await setup();
    const tokens: string[] = [];
    for (let i = 1; i <= 101; i++) {
      const { body } = await s.api.add(`记忆${i}`);
      tokens.push((await s.api.remove(body.memory.ref)).body.undo);
    }
    expect((await s.api.undo(tokens[0]!)).body).toEqual({
      code: 'undo-expired',
      error: '已无法撤销',
    });
    expect((await s.api.undo(tokens[1]!)).status).toBe(200);
    expect((await s.api.undo(tokens[100]!)).status).toBe(200);
    expect(await s.contents()).toEqual(['记忆2', '记忆101']);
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

  it('已满时不能恢复删除的：409 full，留底还在', async () => {
    const s = await setup();
    const refs = await s.seed(100);
    await s.tool('delete_memory', { memories: [refs[0]] });
    await s.api.add('新的一条');
    const [backup] = (await s.api.get()).body.backups;

    expect(await s.api.restore(backup!.id)).toEqual({
      status: 409,
      body: { code: 'full', error: '此会话的记忆已达上限（100 条）' },
    });
    expect((await s.api.get()).body.backups).toHaveLength(1);
    // 更新的留底不加条数，满了也能恢复
    await s.tool('update_memory', { memory: refs[1], content: '改过' });
    const update = (await s.api.get()).body.backups.find((b) => b.kind === 'update')!;
    expect((await s.api.restore(update.id)).status).toBe(200);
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
  it('洛璃新增和面板清空同时来：结果和某一种先后顺序一致', async () => {
    const s = await setup();
    await s.api.add('甲');
    await s.api.add('乙');

    const [, cleared] = await Promise.all([s.tool('add_memory', { content: '丙' }), s.api.clear()]);
    const deleted = cleared.body.deleted.map((m) => m.content);
    const left = await s.contents();
    // 先新增后清空：三条都被删、一条不剩；先清空后新增：删了两条、剩下新增的那条
    expect([
      [['甲', '乙', '丙'], []],
      [['甲', '乙'], ['丙']],
    ]).toContainEqual([deleted, left]);
  });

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

  it('面板的操作不算进一次回复的 10 条', async () => {
    const s = await setup();
    const replyId = 'r-busy';
    for (let i = 1; i <= 9; i++) await s.tool('add_memory', { content: `洛璃${i}` }, { replyId });
    // 这次回复进行中，面板改了好几条
    await s.api.add('面板甲');
    await s.api.add('面板乙');
    await s.api.update('b00001', '面板改');
    await s.api.remove('b00002');
    await s.tool('add_memory', { content: '洛璃10' }, { replyId });
    await expect(s.tool('add_memory', { content: '洛璃11' }, { replyId })).rejects.toThrow(
      '本次回复对记忆的改动已达上限（10 条）',
    );
  });

  it('记忆的开关关着时接口照常', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'luoli-memory-api-'));
    dirs.push(dir);
    const file = join(dir, 'settings.json');
    const parsed = parseServerConfig(
      {
        LUOLI_BASE_URL: 'https://api.example.com/v1',
        LUOLI_MODEL: 'some-model',
        LUOLI_SETTINGS_FILE: file,
        LUOLI_MEMORY: 'off',
      },
      { systemUser: () => 'alice', file: readSettingsFile(file) },
    );
    if (!parsed.ok) throw new Error(parsed.error);
    expect(parsed.settings.values().LUOLI_MEMORY).toBe(false);
    const s = await setup({ settings: parsed.settings });

    expect((await s.api.add('甲')).status).toBe(200);
    expect((await s.api.update('b00001', '乙')).status).toBe(200);
    const { body: removed } = await s.api.remove('b00001');
    expect((await s.api.undo(removed.undo)).status).toBe(200);
    expect((await s.api.clear()).status).toBe(200);
    expect((await s.api.get()).status).toBe(200);
  });
});

// ─── 推给面板 ─────────────────────────────────────────────────────────────

describe('memory 事件', () => {
  it('洛璃的工具新增、更新、删除各推一个，count 是此刻的条数', async () => {
    const s = await setup();
    const sse = await connect(s);
    const id = s.conversationId;

    await s.tool('add_memory', { content: '甲' });
    expect(await sse.take(1)).toEqual([{ conversationId: id, count: 1 }]);
    await s.tool('add_memory', { content: '乙' });
    expect(await sse.take(1)).toEqual([{ conversationId: id, count: 2 }]);
    await s.tool('update_memory', { memory: 'b00001', content: '甲改' });
    expect(await sse.take(1)).toEqual([{ conversationId: id, count: 2 }]);
    await s.tool('delete_memory', { memories: ['b00001', 'b00002'] });
    expect(await sse.take(1)).toEqual([{ conversationId: id, count: 0 }]);
  });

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

  it('没改成的不推，清留底不推', async () => {
    const s = await setup();
    const other = await s.service.observed.createConversation({ platform: 'web' });
    await s.api.add('甲');
    await s.tool('update_memory', { memory: 'b00001', content: '甲改' });
    await s.api.remove('b00001');
    // 上面几次写入的通知都转完（那时还没有面板连着）再连上
    await s.service.relay.settled();
    const sse = await connect(s);
    const [backup] = (await s.api.get()).body.backups;

    expect((await s.api.add('   ')).status).toBe(400);
    expect((await s.api.update('b00009', '乙')).status).toBe(404);
    expect((await s.api.remove('b00009')).status).toBe(404);
    await expect(s.tool('delete_memory', { memories: ['b00009'] })).rejects.toThrow();
    await expect(s.tool('update_memory', { memory: 'b00009', content: '乙' })).rejects.toThrow();
    expect((await s.api.clear(other)).body).toEqual({ deleted: [] });
    expect((await s.api.undo('nope')).status).toBe(409);
    expect((await s.api.restore(backup!.id)).status).toBe(409);
    expect((await s.api.restore(999)).status).toBe(404);
    await s.service.observed.pruneMemoryBackups(at(365 * day));
    expect(await s.service.storage.listMemoryBackups(s.conversationId)).toEqual([]);

    expect(await sse.take(0)).toEqual([]);
  });

  it('会话的数据带上条数：列表、单个会话、conversation 事件', async () => {
    const s = await setup();
    const sse = await connect(s);
    await s.tool('add_memory', { content: '甲' });
    await s.api.add('乙');

    const { body: list } = await s.call<ConversationsResponse>('GET', '/conversations');
    expect(list.conversations.find((row) => row.id === s.conversationId)!.memories).toBe(2);
    const { body: one } = await s.call<ConversationResponse>(
      'GET',
      `/conversations/${s.conversationId}`,
    );
    expect(one.conversation.memories).toBe(2);
    await sse.rows();
    await s.service.observed.updateTitle(s.conversationId, '新标题');
    expect((await sse.rows()).map((row) => [row.id, row.memories])).toEqual([
      [s.conversationId, 2],
    ]);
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

  it('什么都没清掉时不记日志；清理出错只记日志，到时照样再清', async () => {
    const storage = testStorage();
    // 29 天：第一次不到 30 天，第二次（出错）正好满 30 天，第三次 31 天
    await withBackups(storage, [29 * day]);
    const clock = fakeClock(t0);
    const { logger, entries } = recordingLogger();
    let calls = 0;
    const failing = {
      pruneMemoryBackups: async (before: string) => {
        calls++;
        if (calls === 2) throw new Error('磁盘满了');
        return storage.pruneMemoryBackups(before);
      },
    };

    const pruning = startBackupPruning({ storage: failing, logger, clock });
    cleanups.push(() => pruning.stop());
    await pruning.settled();
    expect(entries).toEqual([]);
    clock.advance(day);
    await pruning.settled();
    expect(entries.map((e) => [e.level, e.msg, e.fields])).toEqual([
      ['error', 'memory.backups_prune_failed', { error: 'Error: 磁盘满了' }],
    ]);
    clock.advance(day);
    await pruning.settled();
    expect(calls).toBe(3);
    expect(entries.filter((e) => e.msg === 'memory.backups_pruned')).toEqual([
      { level: 'info', msg: 'memory.backups_pruned', fields: { count: 1 } },
    ]);
  });
});
