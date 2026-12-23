import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createMemoryStorage,
  silentLogger,
  type MemoryActor,
  type Storage,
} from '../../core/index.js';
import { parseServerConfig } from '../config.js';
import { readSettingsFile } from '../settings/file.js';
import { fakeClock, recordingLogger, testRefs, testService } from '../test-kit.js';
import type { ConversationsResponse, MemoriesResponse, MemoryErrorResponse } from '../types.js';
import { startMemoryMergeSchedule } from './merge.js';
import { memoryLimits } from './rules.js';
import { createMemoryService } from './service.js';
import { followMemoryOwner, memorySharing } from './shared.js';

// 几个会话的记忆合并成一份（ADR-0042）在核心服务这一层的规矩：哪些会话算、上限、排队、面板的撤销凭据、并往事、事件、
// owner 变了。合并、撤销本身对不对在 src/core/storage/memory-joins.test.ts

const t0 = '2026-12-19T00:30:00.000Z';
const day = 86_400_000;
const alice = '1001';
const bob = '1002';
const group = '-1001';

const cleanups: Array<() => Promise<unknown> | unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** 只有存储和记忆的服务。setting.now 当作此刻设置里的 owner */
function setup(setting: { now: string | undefined } = { now: alice }) {
  const storage = createMemoryStorage({
    newRef: testRefs(),
    sharesMemory: memorySharing(() => setting.now),
  });
  const clock = fakeClock(t0);
  const { logger, entries } = recordingLogger();
  /** 照这个存储建记忆的服务（测试里换掉存储的几个方法时另建） */
  const serviceOn = (on: Storage) =>
    createMemoryService({
      storage: on,
      logger,
      now: () => clock.now(),
      owner: () => setting.now,
    });
  const web = () => storage.createConversation({ platform: 'web' });
  const cli = () => storage.createConversation({ platform: 'cli' });
  const chat = (platformConversationId: string, title?: string) =>
    storage.createConversation({ platform: 'telegram', platformConversationId, title });
  /** 直接往存储里写 count 条（不经记忆的服务） */
  const seed = async (conversationId: string, count: number, name: string) => {
    for (let i = 1; i <= count; i++) {
      await storage.addMemory({ conversationId, content: `${name}${i}`, by: 'panel' });
    }
  };
  const contents = async (id: string) =>
    (await storage.listMemories(id)).map((memory) => memory.content);
  const service = serviceOn(storage);
  return { storage, service, serviceOn, setting, clock, entries, web, cli, chat, seed, contents };
}

describe('哪些会话算', () => {
  it.each([
    ['网页', { platform: 'web' }, undefined, true],
    ['CLI', { platform: 'cli' }, undefined, true],
    ['owner 的私聊', { platform: 'telegram', platformConversationId: alice }, alice, true],
    ['别人的私聊', { platform: 'telegram', platformConversationId: bob }, alice, false],
    ['群聊', { platform: 'telegram', platformConversationId: group }, alice, false],
    ['没有填 owner', { platform: 'telegram', platformConversationId: alice }, undefined, false],
    ['owner 填成了群的 id', { platform: 'telegram', platformConversationId: group }, group, false],
    ['owner 不是数字', { platform: 'telegram', platformConversationId: 'abc' }, 'abc', false],
    ['别的平台', { platform: 'other', platformConversationId: alice }, alice, false],
  ])('%s', (_name, conversation, owner, expected) => {
    expect(memorySharing(() => owner)({ id: 'c1', ...conversation }, owner)).toBe(expected);
  });

  it('合并时的 owner 已经不是此刻设置里的那个：他的私聊不算', () => {
    const conversation = { id: 'c1', platform: 'telegram', platformConversationId: alice };
    expect(memorySharing(() => bob)(conversation, alice)).toBe(false);
  });
});

describe('合并、撤销、看状态', () => {
  it('先算的、合并的、状态里的是同样的数，按私聊、网页、CLI 分；日志只有数，没有名称、用户 id 和内容', async () => {
    const s = setup();
    const [a, b, c] = [await s.web(), await s.web(), await s.cli()];
    const own = await s.chat(alice, '小林');
    const others = [await s.chat(bob, '别人'), await s.chat(group, '桌游群')];
    await s.seed(a, 2, '甲');
    await s.seed(b, 1, '甲');
    await s.seed(c, 1, '丙');
    await s.seed(own, 3, '私');
    for (const id of others) await s.seed(id, 1, '别处');

    const summary = {
      places: [
        { place: 'private', conversations: 1, memories: 3, userId: alice, title: '小林' },
        { place: 'web', conversations: 2, memories: 3 },
        { place: 'cli', conversations: 1, memories: 1 },
      ],
      existing: 0,
      duplicates: 1,
      total: 6,
    };
    expect(await s.service.shared.state()).toEqual({ never: true, joins: [], joinable: true });
    expect(await s.service.shared.preview()).toEqual(summary);
    expect(await s.service.shared.join('auto')).toEqual(summary);
    expect(await s.service.shared.state()).toEqual({
      never: false,
      joins: [{ at: t0, by: 'auto', owner: alice, ...summary }],
      undoUntil: '2027-01-18T00:30:00.000Z',
      joinable: false,
    });
    expect(await s.service.shared.join('panel')).toBeUndefined();
    expect(s.entries).toEqual([
      {
        level: 'info',
        msg: 'memory.joined',
        fields: {
          by: 'auto',
          private: { conversations: 1, memories: 3 },
          web: { conversations: 2, memories: 3 },
          cli: { conversations: 1, memories: 1 },
          existing: 0,
          duplicates: 1,
          total: 6,
        },
      },
    ]);
    for (const id of others) expect(await s.contents(id)).toEqual(['别处1']);

    // 差 1 毫秒满 30 天还能撤，之后不能
    s.clock.advance(30 * day);
    expect(await s.service.shared.state()).not.toHaveProperty('undoUntil');
    expect(await s.service.shared.undo()).toEqual({ ok: false, reason: 'expired' });
    s.clock.advance(-1);
    expect(await s.service.shared.undo()).toEqual({ ok: true });
    expect(await s.service.shared.undo()).toEqual({ ok: false, reason: 'none' });
    expect(await s.service.shared.state()).toEqual({ never: false, joins: [], joinable: true });
    expect(await s.contents(own)).toEqual(['私1', '私2', '私3']);
  });

  it.each([
    ['没有填写', undefined],
    ['格式不对（填成了群的 id）', group],
  ])('owner %s：只合并网页和 CLI；以后填好了，再合并一次才加上私聊', async (_name, owner) => {
    const s = setup({ now: owner });
    const [a, c] = [await s.web(), await s.cli()];
    const [own, chatGroup] = [await s.chat(alice), await s.chat(group)];
    for (const [id, name] of [
      [a, '网'],
      [c, '命'],
      [own, '私'],
      [chatGroup, '群'],
    ] as const) {
      await s.seed(id, 1, name);
    }
    expect((await s.service.shared.join('auto'))?.places.map(({ place }) => place)).toEqual([
      'web',
      'cli',
    ]);
    expect((await s.service.shared.state()).joins[0]).not.toHaveProperty('owner');

    s.setting.now = alice;
    await s.service.shared.ownerChanged();
    expect(await s.contents(own)).toEqual(['私1']);
    expect(await s.service.shared.state()).toMatchObject({ joinable: true });
    expect(await s.service.shared.join('panel')).toEqual({
      places: [{ place: 'private', conversations: 1, memories: 1, userId: alice }],
      existing: 2,
      duplicates: 0,
      total: 3,
    });
    expect(await s.contents(a)).toEqual(['网1', '命1', '私1']);
    expect(await s.contents(chatGroup)).toEqual(['群1']);
  });
});

it('设置里已经换了 owner、还没来得及对，就再合并：原来的私聊先改用自己的，不会和新的 owner 同在一份里', async () => {
  const s = setup();
  const [old, next] = [await s.chat(alice), await s.chat(bob)];
  await s.seed(old, 1, '原来的');
  await s.service.shared.join('panel');
  s.setting.now = bob;
  expect(await s.service.shared.join('panel')).toMatchObject({ places: [{ userId: bob }] });
  await s.service.panel.add(next, '新的说的');
  expect(await s.contents(old)).toEqual([]);
});

describe('上限', () => {
  it('合并后的那份 200 条，差几条就满时十个会话同时新增：不超过上限，内容相同的只成一条', async () => {
    const s = setup();
    const ids = await Promise.all(Array.from({ length: 10 }, s.web));
    await s.seed(ids[0]!, 90, '甲');
    await s.seed(ids[1]!, 90, '乙');
    await s.service.shared.join('panel');

    const same = await Promise.all(ids.map((id) => s.service.panel.add(id, '同一句')));
    expect(same.filter(({ ok }) => ok)).toHaveLength(1);
    expect(same.filter((result) => !result.ok && result.problem.code === 'duplicate')).toHaveLength(
      9,
    );
    await s.seed(ids[2]!, 14, '丙');
    const editor = s.service.assistant({ replyId: 'r1' });
    const added = await Promise.all(ids.map((id, index) => editor.add(id, `各不相同 ${index}`)));
    expect(added.filter(({ ok }) => ok)).toHaveLength(5);
    expect(added.at(-1)).toEqual({ ok: false, problem: { code: 'full', shared: true } });
    const contents = await s.contents(ids[9]!);
    expect(contents).toHaveLength(memoryLimits.shared);
    expect(new Set(contents).size).toBe(memoryLimits.shared);
    // 恢复一条删了的留底也照这个数
    const [first] = await s.storage.listMemories(ids[0]!);
    await editor.delete(ids[0]!, [first!.ref]);
    const { backups } = await s.service.panel.read(ids[1]!);
    expect(await s.service.panel.restore(ids[1]!, backups[0]!.id)).toMatchObject({ ok: true });
    await s.storage.deleteMemories({
      conversationId: ids[0]!,
      refs: [first!.ref],
      by: 'assistant',
      backup: true,
    });
    await s.service.panel.add(ids[0]!, '占了它的位置');
    const [backup] = (await s.service.panel.read(ids[1]!)).backups;
    expect(await s.service.panel.restore(ids[1]!, backup!.id)).toEqual({
      ok: false,
      problem: { code: 'full', shared: true },
    });
    // 群聊还是 100 条
    const chat = await s.chat(group);
    await s.seed(chat, 100, '群');
    expect(await s.service.panel.add(chat, '多一条')).toEqual({
      ok: false,
      problem: { code: 'full' },
    });
  });

  it('超过 200 条照样合并，一条不丢；降下来之前不能新增，能改能删，删错了、清空了能撤销', async () => {
    const s = setup();
    const ids = [await s.web(), await s.web(), await s.cli()];
    for (const [index, id] of ids.entries()) await s.seed(id, 100, `会话${index} `);
    expect(await s.service.shared.join('auto')).toMatchObject({ total: 300 });
    const [a] = ids as [string];
    const { panel } = s.service;
    expect(await panel.add(a, '多一条')).toMatchObject({ problem: { code: 'full' } });

    const [first] = await s.storage.listMemories(a);
    expect(await panel.update(a, first!.ref, '改过')).toMatchObject({ ok: true });
    const removed = await panel.delete(a, [first!.ref]);
    if (!removed.ok) throw new Error('没删成');
    expect(await panel.undo(a, removed.undo)).toMatchObject({ ok: true });
    // 连着删几条，照删的先后撤销、倒着撤销，都放得回来
    for (const order of [
      [0, 1, 2],
      [2, 0, 1],
    ]) {
      const tokens: string[] = [];
      for (const { ref } of (await s.storage.listMemories(a)).slice(0, 3)) {
        const result = await panel.delete(ids[1]!, [ref]);
        if (result.ok) tokens.push(result.undo);
      }
      for (const index of order) {
        expect(await panel.undo(a, tokens[index]!)).toMatchObject({ ok: true });
      }
    }
    const cleared = await panel.clear(a);
    expect(cleared.deleted).toHaveLength(300);
    // 只看同一份里删的：清空的这 300 条不会让群聊超过自己的 100 条
    const chat = await s.chat(group);
    await s.seed(chat, 100, '群');
    const [spoken] = await s.storage.listMemories(chat);
    const dropped = await panel.delete(chat, [spoken!.ref]);
    if (!dropped.ok) throw new Error('没删成');
    await panel.add(chat, '补上的');
    expect(await panel.undo(chat, dropped.undo)).toEqual({ ok: false, problem: { code: 'full' } });
    // 清空以后又新增了一条：放回会比清空之前还多，不放
    const extra = await panel.add(a, '清空以后的');
    expect(await panel.undo(a, cleared.undo!)).toMatchObject({ problem: { code: 'full' } });
    if (extra.ok) await panel.delete(a, [extra.memory.ref]);
    expect(await panel.undo(a, cleared.undo!)).toMatchObject({ ok: true });
    expect(await s.contents(a)).toHaveLength(300);

    // 撤销以后某个会话超过了自己的 100 条，同样不丢、不能新增
    await s.storage.addMemory({ conversationId: a, content: '合并以后的', by: 'panel' });
    await s.service.shared.undo();
    expect(await s.contents(a)).toHaveLength(101);
    expect(await panel.add(a, '再多一条')).toEqual({ ok: false, problem: { code: 'full' } });
  });
});

describe('排队', () => {
  it('合并等正在做的新增做完，之后来的等合并做完；不会一半在自己的、一半在合并后的那份里', async () => {
    const s = setup();
    const [a, b] = [await s.web(), await s.web()];
    let open!: () => void;
    const held = new Promise<void>((resolve) => (open = resolve));
    let holding = true;
    const slow: Storage = Object.create(s.storage) as Storage;
    slow.listMemories = async (id) => {
      const list = await s.storage.listMemories(id);
      if (id === a && holding) {
        holding = false;
        await held;
      }
      return list;
    };
    const service = s.serviceOn(slow);
    // a 的新增已经读过「有没有相同的」，停在写之前
    const first = service.panel.add(a, '同一句');
    const joining = service.shared.join('panel');
    const second = service.panel.add(b, '同一句');
    let joined = false;
    void joining.then(() => (joined = true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(joined).toBe(false);

    open();
    expect(await first).toMatchObject({ ok: true });
    expect(await joining).toMatchObject({ total: 1 });
    expect(await second).toMatchObject({ problem: { code: 'duplicate' } });
  });
});

describe('面板的撤销凭据', () => {
  it('从合并后的那份里删的，用同一份的别的会话能撤销，群聊、退出了的私聊不能；撤销合并以后作废', async () => {
    const s = setup();
    const [a, b, own, chat] = [
      await s.web(),
      await s.web(),
      await s.chat(alice),
      await s.chat(group),
    ];
    await s.seed(b, 2, '乙');
    const { panel, shared } = s.service;
    await shared.join('panel');
    const drop = async (id: string, content: string) => {
      const memory = (await s.storage.listMemories(id)).find((item) => item.content === content);
      const result = await panel.delete(id, [memory!.ref]);
      if (!result.ok) throw new Error('没删成');
      return result.undo;
    };
    const expired = { ok: false, problem: { code: 'undo-expired' } };

    const token = await drop(a, '乙1');
    expect(await panel.undo(chat, token)).toEqual(expired);
    s.setting.now = undefined;
    await shared.ownerChanged();
    expect(await panel.undo(own, token)).toEqual(expired);
    expect(await s.contents(own)).toEqual([]);
    expect(await panel.undo(b, token)).toMatchObject({ ok: true, memories: [{ origin: b }] });

    const late = await drop(a, '乙2');
    await shared.undo();
    expect(await panel.undo(a, late)).toEqual(expired);
    expect(await s.contents(a)).toEqual([]);
    expect(await s.contents(b)).toEqual(['乙1', '乙2']);
    // 再合并也不算数了
    await shared.join('panel');
    expect(await panel.undo(a, late)).toEqual(expired);
  });

  it('合并之前删的，合并以后仍由那个会话撤销，放进合并后的那份；再撤销合并时留在它那里', async () => {
    const s = setup();
    const [a, b] = [await s.web(), await s.web()];
    await s.seed(a, 1, '甲');
    const { panel, shared } = s.service;
    const { undo } = await panel.clear(a);
    await shared.join('panel');
    expect(await panel.undo(b, undo!)).toMatchObject({ problem: { code: 'undo-expired' } });
    expect(await panel.undo(a, undo!)).toMatchObject({ ok: true });
    expect(await s.contents(b)).toEqual(['甲1']);
    await shared.undo();
    expect([await s.contents(a), await s.contents(b)]).toEqual([['甲1'], []]);
  });
});

describe('并往事', () => {
  const by: MemoryActor = 'assistant';
  /** 两个网页会话、owner 的私聊，合并过；取了快照的一次并往事，内容是 content 的那条要删 */
  async function merging(content: string) {
    const s = setup();
    const [a, own] = [await s.web(), await s.chat(alice)];
    await s.storage.addMemory({ conversationId: a, content: '网页上说的', by });
    await s.storage.addMemory({ conversationId: own, content: '私聊里说的', by });
    await s.service.shared.join('panel');
    const editor = s.service.merge({ replyId: 'm1' });
    const { memories } = await editor.snapshot(own);
    const { ref } = memories.find((memory) => memory.content === content)!;
    return { ...s, a, own, submit: () => editor.submit(own, { digest: '往事', delete: [ref] }) };
  }

  it('请求期间撤销了合并：算冲突，整次不写，照全部会话写的往事不会落进私聊', async () => {
    const s = await merging('私聊里说的');
    await s.service.shared.undo();
    expect(await s.submit()).toEqual({ ok: false, conflict: true });
    expect(await s.contents(s.own)).toEqual(['私聊里说的']);
    expect(await s.storage.memoryDigest(s.own)).toBeUndefined();
  });

  it('请求期间 owner 换了人：同样不写；没有变过时照常写进合并后的那份', async () => {
    const s = await merging('网页上说的');
    s.setting.now = bob;
    await s.service.shared.ownerChanged();
    expect(await s.submit()).toEqual({ ok: false, conflict: true });
    expect(await s.storage.memoryDigest(s.own)).toBeUndefined();

    const unchanged = await merging('网页上说的');
    expect(await unchanged.submit()).toMatchObject({ ok: true });
    expect((await unchanged.storage.memoryDigest(unchanged.a))?.content).toBe('往事');
    expect(await unchanged.contents(unchanged.a)).toEqual(['私聊里说的']);
  });
});

// ─── 经真的服务装配 ───────────────────────────────────────────────────────

type StreamResult = Awaited<ReturnType<MockLanguageModelV4['doStream']>>;
type StreamPart = StreamResult['stream'] extends ReadableStream<infer P> ? P : never;

/** 每次请求都回「无需合并」；gate 时先等它放行 */
function decliningModel(gate?: Promise<void>): MockLanguageModelV4 {
  const chunks: StreamPart[] = [
    { type: 'text-start', id: 't' },
    { type: 'text-delta', id: 't', delta: '无需合并' },
    { type: 'text-end', id: 't' },
    {
      type: 'finish',
      finishReason: { unified: 'stop', raw: undefined },
      usage: {
        inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: 2, text: 2, reasoning: undefined },
      },
    },
  ];
  return new MockLanguageModelV4({
    doStream: async () => {
      await gate;
      return { stream: simulateReadableStream({ chunks }) };
    },
  });
}

/** 照服务的接法装一套，owner 存在临时目录的设置文件里，是 alice；连着 SSE，记下收到的事件 */
async function serviceSetup(model = decliningModel()) {
  const dir = mkdtempSync(join(tmpdir(), 'luoli-shared-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'settings.json');
  writeFileSync(path, JSON.stringify({ LUOLI_TELEGRAM_OWNER: alice }));
  const parsed = parseServerConfig(
    {
      LUOLI_BASE_URL: 'https://api.example.com/v1',
      LUOLI_MODEL: 'some-model',
      LUOLI_SETTINGS_FILE: path,
    },
    { systemUser: () => 'alice', file: readSettingsFile(path) },
  );
  if (!parsed.ok) throw new Error(parsed.error);
  const { settings } = parsed;
  const clock = fakeClock(t0);
  const storage = createMemoryStorage({
    newRef: testRefs(),
    sharesMemory: memorySharing(() => settings.values().LUOLI_TELEGRAM_OWNER),
  });
  const service = await testService({ storage, clock, model, settings: { current: settings } });
  cleanups.push(() => service.sessions?.close(0, 300));
  cleanups.push(() => service.merging.close());
  const call = async <T>(method: string, url: string, body?: unknown) => {
    const response = await service.request(`/api${url}`, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: (await response.json()) as T };
  };

  const reader = (await service.request('/api/events')).body!.getReader();
  cleanups.push(() => reader.cancel());
  const received: Array<[event: string, data: unknown]> = [];
  void (async () => {
    const decoder = new TextDecoder();
    let buffer = '';
    for (let r = await reader.read(); !r.done; r = await reader.read()) {
      buffer += decoder.decode(r.value, { stream: true });
      const blocks = buffer.split('\n\n');
      buffer = blocks.pop()!;
      for (const block of blocks) {
        const match = /^event: ((?:memory|merge_)\S*)\ndata: (.*)$/m.exec(block);
        if (match) received.push([match[1]!, JSON.parse(match[2]!)]);
      }
    }
  })().catch(() => {});
  while (service.events.size === 0) await new Promise((resolve) => setTimeout(resolve, 5));
  /** 到现在为止收到的记忆的事件（取走） */
  const events = async () => {
    await service.relay.settled();
    await new Promise((resolve) => setTimeout(resolve, 30));
    return received.splice(0);
  };

  const a = await service.observed.createConversation({ platform: 'web' });
  const b = await service.observed.createConversation({ platform: 'cli' });
  const chat = (platformConversationId: string) =>
    service.observed.createConversation({ platform: 'telegram', platformConversationId });
  /** 早就新增的一条（够格并进往事） */
  const seed = (conversationId: string, content: string) =>
    storage.addMemory({ conversationId, content, by: 'assistant', at: '2026-11-20T02:00:00.000Z' });
  /** 会话里来了一条消息 */
  const say = async (conversationId: string) =>
    (await service.observed.openConversation(conversationId)).add({
      id: 'm1',
      role: 'user',
      parts: [{ type: 'text', text: '早' }],
    });
  return { service, storage, settings, clock, model, call, events, a, b, chat, seed, say };
}

describe('推给面板', () => {
  it('合并、撤销各推一个 memory_sharing；合并后的那份变了只推一个 memory，带 shared；会话列表里标着', async () => {
    const s = await serviceSetup();
    const chat = await s.chat(group);
    await s.events();
    await s.service.memories.shared.join('panel');
    expect(await s.events()).toEqual([['memory_sharing', {}]]);

    await s.service.memories.plugin('helper').add(s.b, '插件写的');
    await s.service.memories.panel.add(chat, '群里的');
    expect(await s.events()).toEqual([
      ['memory', { conversationId: s.b, count: 1, shared: true }],
      ['memory', { conversationId: chat, count: 1 }],
    ]);
    const { body } = await s.call<ConversationsResponse>('GET', '/conversations');
    const rows = Object.fromEntries(body.conversations.map((row) => [row.id, row]));
    expect(rows[s.a]).toMatchObject({ memories: 1, sharedMemory: true });
    expect(rows[chat]).toMatchObject({ memories: 1 });
    expect(rows[chat]).not.toHaveProperty('sharedMemory');

    // 在别处改过的：撤销合并时要放回的那一版不给面板
    const url = `/conversations/${s.a}/memories`;
    const [memory] = await s.storage.listMemories(s.a);
    await s.call('PUT', `${url}/${memory!.ref}`, { content: '网页改的' });
    const listed = await s.call<MemoriesResponse>('GET', url);
    expect(listed.body.memories[0]).toMatchObject({ content: '网页改的', origin: s.b });
    expect(JSON.stringify(listed.body)).not.toContain('插件写的');
    await s.events();

    // 没有换成的不推
    await s.service.memories.shared.join('panel');
    await s.service.memories.shared.undo();
    await s.service.memories.shared.undo();
    expect(await s.events()).toEqual([['memory_sharing', {}]]);
    expect(await s.storage.listMemories(s.b)).toMatchObject([{ content: '插件写的' }]);
  });
});

describe('合并后的那份并往事：同时只有一次，每天只做一次', () => {
  it('从一个会话开始以后，用同一份的会话都在合并、不能再开始；请求记在 owner 的私聊名下', async () => {
    let open!: () => void;
    const s = await serviceSetup(decliningModel(new Promise<void>((resolve) => (open = resolve))));
    const own = await s.chat(alice);
    await s.seed(s.a, '网页上说的');
    await s.seed(own, '私聊里说的');
    await s.service.memories.shared.join('panel');
    // 最近有消息的是网页会话，也还是记在私聊名下
    await s.say(s.a);
    await s.events();

    expect((await s.call('POST', `/conversations/${s.a}/memories/merge`, {})).status).toBe(202);
    for (const id of [s.a, s.b, own]) {
      const url = `/conversations/${id}/memories`;
      expect((await s.call<MemoriesResponse>('GET', url)).body.merging).toBe(true);
      expect(await s.call<MemoryErrorResponse>('POST', `${url}/merge`, {})).toMatchObject({
        status: 409,
        body: { code: 'merging' },
      });
    }
    open();
    while (s.service.merging.merging(own, true)) await new Promise((r) => setTimeout(r, 5));
    const about = { conversationId: own, by: 'panel', shared: true };
    expect(await s.events()).toEqual([
      ['merge_start', about],
      ['merge_end', { ...about, result: 'nothing', reason: 'declined' }],
    ]);
    expect(s.model.doStreamCalls).toHaveLength(1);
    expect(JSON.stringify(s.model.doStreamCalls[0]!.prompt)).toContain('网页上说的');
    expect(await (await s.storage.openConversation(own)).calls()).toHaveLength(1);
  });

  it('定时的：合并后的那份只请求一次，群聊照旧各做各的；没有私聊时记在最近有消息的那个会话名下', async () => {
    const s = await serviceSetup();
    const chat = await s.chat(group);
    await s.seed(s.a, '网页上说的');
    await s.seed(chat, '群里说的');
    await s.service.memories.shared.join('panel');
    const latest = await s.service.observed.createConversation({ platform: 'web' });
    await s.service.observed.createConversation({ platform: 'web' });
    await s.say(latest);
    await s.events();

    const schedule = startMemoryMergeSchedule({
      storage: s.storage,
      merging: s.service.merging,
      enabled: () => true,
      logger: silentLogger,
      clock: s.clock,
    });
    cleanups.push(() => schedule.stop());
    s.clock.advance(0);
    await schedule.settled();
    await schedule.settled();
    const starts = (await s.events()).filter(([event]) => event === 'merge_start');
    expect(starts.map(([, data]) => data)).toEqual([
      { conversationId: latest, by: 'schedule', shared: true },
      { conversationId: chat, by: 'schedule' },
    ]);
    expect(s.model.doStreamCalls).toHaveLength(2);
  });
});

describe('设置里的 owner 变了', () => {
  it('清空以后原来的私聊马上改用自己的，从空的开始，推一个事件；填回来不自动加入', async () => {
    const s = await serviceSetup();
    const own = await s.chat(alice);
    await s.seed(own, '私聊里说的');
    await s.service.memories.shared.join('panel');
    await s.events();
    const patch = async (value: string | null) => {
      const values = { LUOLI_TELEGRAM_OWNER: value };
      expect((await s.call('PATCH', '/settings', { values })).status).toBe(200);
      return (await s.service.memories.panel.read(own)).memories.map(({ content }) => content);
    };

    // 面板上清空是把这一项从设置文件里拿掉（null），不是写成空的
    expect(await patch(null)).toEqual([]);
    expect(await s.events()).toEqual([['memory_sharing', {}]]);
    expect((await s.service.memories.panel.read(s.a)).memories).toHaveLength(1);
    expect(await patch(alice)).toEqual([]);
    expect(await s.events()).toEqual([]);

    // 换成别人是写了新的值，同样
    await s.service.memories.shared.join('panel');
    expect((await s.service.memories.panel.read(own)).memories).toHaveLength(1);
    expect(await patch(bob)).toEqual([]);
  });

  it('核心服务没有运行时改的，启动时对一遍；对的时候出错只记日志，不影响启动', async () => {
    const s = setup();
    const own = await s.chat(alice);
    await s.seed(own, 1, '私');
    await s.service.shared.join('panel');
    s.setting.now = bob;
    const settings = { subscribe: () => () => {} };
    const broken = recordingLogger();
    await followMemoryOwner({
      settings,
      shared: { ownerChanged: async () => Promise.reject(new Error('读不出来')) },
      logger: broken.logger,
    });
    expect(broken.entries).toMatchObject([
      { level: 'error', msg: 'memory.owner_check_failed', fields: { error: 'Error: 读不出来' } },
    ]);
    await followMemoryOwner({ settings, shared: s.service.shared, logger: silentLogger });
    expect(await s.contents(own)).toEqual([]);
  });
});
