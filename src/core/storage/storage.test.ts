import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DuplicateMessageError,
  openSqliteStorage,
  readConversations,
  type ImageCaption,
  type Message,
  type MessageMetadata,
  type ModelCall,
  type Memory,
  type NewTask,
  type StickerMark,
  type Storage,
  type StorageOptions,
  type Task,
  type TaskSchedule,
  type ToolCall,
} from '../index.js';

let nextId = 0;

function message(
  role: 'user' | 'assistant',
  text: string,
  metadata: Partial<MessageMetadata> = {},
): Message {
  return {
    id: `m${++nextId}`,
    role,
    metadata: { createdAt: '2026-10-30T12:00:00.000Z', ...metadata },
    parts: [{ type: 'text', text }],
  };
}

const alice = { id: 'u-alice', name: 'Alice' };
const bob = { id: 'u-bob', name: 'Bob' };

/** 6 位小写十六进制的编号 */
const refPattern = /^[0-9a-f]{6}$/;

/** 2026-12-01 当天（UTC）某个整点的时刻，toISOString 的写法 */
function at(hour: number): string {
  return `2026-12-01T${String(hour).padStart(2, '0')}:00:00.000Z`;
}

/** 可控的编号来源：依次给出 refs，用完以后再要就报错（测试写少了一眼看得出） */
function refsFrom(...refs: string[]): () => string {
  const queue = [...refs];
  return () => {
    const next = queue.shift();
    if (next === undefined) throw new Error('测试给的编号用完了');
    return next;
  };
}

/** 一个新任务，默认是明早 9 点（上海）提醒交周报的一次性任务，Alice 在 42 号消息里让建的 */
function newTask(conversationId: string, fields: Partial<NewTask> = {}): NewTask {
  return {
    conversationId,
    action: '提醒 Alice 交周报',
    schedule: { kind: 'once', at: '2026-11-10T01:00:00.000Z' },
    source: { author: alice, messageId: 'm-src', platformMessageId: '42' },
    nextDueAt: '2026-11-10T01:00:00.000Z',
    createdAt: '2026-11-09T13:30:00.000Z',
    ...fields,
  };
}

/** 一次模型调用，默认是正常完成的回复 */
function call(fields: Partial<ModelCall> = {}): ModelCall {
  return {
    purpose: 'reply',
    replyId: 'r1',
    model: 'test-model',
    startedAt: '2026-10-30T06:02:00.000Z',
    durationMs: 1500,
    firstOutputMs: 400,
    attempts: 1,
    outcome: 'completed',
    finishReason: 'stop',
    inputTokens: 120,
    cacheReadTokens: 100,
    outputTokens: 30,
    reasoningTokens: 12,
    steps: 1,
    toolCalls: 0,
    ...fields,
  };
}

/** 一次工具调用，默认是正常完成的 */
function toolCallRow(fields: Partial<ToolCall> = {}): ToolCall {
  return {
    replyId: 'r1',
    tool: 'dice',
    step: 1,
    startedAt: '2026-10-30T06:02:01.000Z',
    durationMs: 120,
    outcome: 'completed',
    outputChars: 11,
    ...fields,
  };
}

// ADR-0005 里 model_calls 的列，按顺序
const modelCallColumns = [
  'id',
  'conversation_id',
  'purpose',
  'summary_reason',
  'reply_id',
  'model',
  'started_at',
  'duration_ms',
  'first_output_ms',
  'attempts',
  'outcome',
  'finish_reason',
  'input_tokens',
  'cache_read_tokens',
  'output_tokens',
  'reasoning_tokens',
  'error',
  'steps',
  'tool_calls',
];

// ADR-0005 里 tool_calls 的列，按顺序
const toolCallColumns = [
  'id',
  'conversation_id',
  'reply_id',
  'tool',
  'step',
  'started_at',
  'duration_ms',
  'outcome',
  'error',
  'output_chars',
  'tool_call_id',
];

/** UUID v4 的写法（session id） */
const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// ADR-0005 里 tasks 的列，按顺序
const taskColumns = [
  'id',
  'conversation_id',
  'action',
  'schedule',
  'source_author_id',
  'source_author_name',
  'source_message_id',
  'source_platform_message_id',
  'status',
  'next_due_at',
  'last_due_at',
  'due_count',
  'created_at',
  'ended_at',
  'ref',
  'old_ref',
  'source_plugin',
];

// ADR-0019 里 memories 的列，按顺序
const memoryColumns = [
  'id',
  'conversation_id',
  'ref',
  'content',
  'created_at',
  'updated_at',
  'created_by',
  'updated_by',
  // 合并往事：是不是往事
  'digest',
  // ADR-0042：是不是合并后的那份的；别处动它之前的那一版
  'shared',
  'own_version',
];

// ADR-0019 里 memory_backups 的列，按顺序
const memoryBackupColumns = [
  'id',
  'conversation_id',
  'kind',
  'ref',
  'content',
  'created_at',
  'updated_at',
  'created_by',
  'updated_by',
  'changed_at',
  'changed_by',
  // 合并往事：动的是不是往事
  'digest',
  // ADR-0042：是合并后的那份的时，是哪一次合并；别处动它之前的那一版
  'join_id',
  'own_version',
];

/**
 * 把用现在的程序建好的库撤回到 version 版：去掉之后各版加的列、索引、表，改版本号。只撤表结构，数据由各用例自己造；
 * 第 7 版以前的库照旧版本的建表语句从头造，不用它
 */
function downgradeTo(db: DatabaseSync, version: number): void {
  if (version < 7) throw new Error('第 7 版以前的库照旧版本的建表语句从头造');
  // 第 15 版：模型调用请求过的各家来源、来源的名称
  if (version < 15) db.exec('DROP TABLE model_call_sources; DROP TABLE model_sources;');
  // 第 13 版：几个会话的记忆合并成一份
  if (version < 13) {
    db.exec(`
      DROP INDEX memories_ref;
      DROP INDEX memories_digest;
      DROP INDEX memories_shared_ref;
      DROP INDEX memories_shared_digest;
      ALTER TABLE conversations DROP COLUMN shared_memory;
      ALTER TABLE memories DROP COLUMN shared;
      ALTER TABLE memories DROP COLUMN own_version;
      ALTER TABLE memory_backups DROP COLUMN join_id;
      ALTER TABLE memory_backups DROP COLUMN own_version;
      CREATE UNIQUE INDEX memories_ref ON memories(conversation_id, ref);
      CREATE UNIQUE INDEX memories_digest ON memories(conversation_id) WHERE digest = 1;
      DROP TABLE memory_join_originals;
      DROP TABLE memory_join_conversations;
      DROP TABLE memory_joins;
    `);
  }
  // 第 12 版：合并往事
  if (version < 12) {
    db.exec(`
      DROP INDEX memories_digest;
      ALTER TABLE memories DROP COLUMN digest;
      ALTER TABLE memory_backups DROP COLUMN digest;
      DROP TABLE memory_merge_schedule;
    `);
  }
  // 第 11 版：图片的描述、Files API 的上传记录
  if (version < 11) db.exec('DROP TABLE image_captions; DROP TABLE file_uploads;');
  // 第 10 版：段的 session id
  if (version < 10) db.exec('ALTER TABLE segments DROP COLUMN session_id');
  // 第 9 版：插件建的任务
  if (version < 9) db.exec('ALTER TABLE tasks DROP COLUMN source_plugin');
  // 第 8 版：留底记下是谁动的
  if (version < 8) db.exec('ALTER TABLE memory_backups DROP COLUMN changed_by');
  db.exec(`PRAGMA user_version = ${version}`);
}

async function tempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'luolicore-db-'));
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function open(options?: StorageOptions): Promise<Storage> {
  const dir = await tempDir();
  const storage = openSqliteStorage(join(dir, 'luoli.db'), options);
  cleanups.push(async () => {
    storage.close();
    await rm(dir, { recursive: true, force: true });
  });
  return storage;
}

describe('存储接口', () => {
  it('写入后 list 原样取回整条消息（含 author、usage、aborted），按序号排列', async () => {
    const storage = await open();
    const store = await storage.openConversation(
      await storage.createConversation({ platform: 'cli' }),
    );
    const messages = [
      message('user', '你好', { author: alice }),
      message('assistant', '你好呀', { usage: { input: 10, output: 3, total: 13, cacheRead: 4 } }),
      message('assistant', '说到一半', { aborted: true }),
    ];
    for (const m of messages) await store.add(m);

    expect(await store.list()).toEqual(messages);
  });

  it('转发的来源、被回复的消息（ADR-0020）原样往返，带图片的也是', async () => {
    const storage = await open();
    const store = await storage.openConversation(
      await storage.createConversation({ platform: 'telegram' }),
    );
    const forwarded = message('user', '转发的正文', {
      author: alice,
      platformMessageId: '7',
      forward: { name: '某频道', type: 'channel', createdAt: '2026-12-01T02:00:00.000Z' },
    });
    const replied: Message = {
      ...message('user', '十点', {
        author: bob,
        replyTo: {
          name: '洛璃',
          uid: '999',
          assistant: true,
          createdAt: '2026-12-03T15:26:00.000Z',
          text: '今晚有雨',
          external: true,
        },
        forward: { name: '匿名的人', type: 'user', createdAt: '2026-12-01T02:00:00.000Z' },
      }),
      parts: [
        { type: 'text', text: '看图' },
        { type: 'file', mediaType: 'image/png', url: 'luoli-file:abc' },
      ],
    };
    await store.add(forwarded);
    await store.add(replied);

    expect(await store.list()).toEqual([forwarded, replied]);
    expect(await store.findByPlatformMessageId('7')).toEqual(forwarded);
  });

  it('按字面在存下的整条消息里找（findContaining）：含有任何一串的，最近的在前，只在本会话里找；% _ 不是通配符；返回的是副本', async () => {
    const storage = await open();
    const store = await storage.openConversation(
      await storage.createConversation({ platform: 'web' }),
    );
    const other = await storage.openConversation(
      await storage.createConversation({ platform: 'web' }),
    );
    const withImage = (text: string, url: string): Message => ({
      ...message('user', text, { author: alice }),
      parts: [
        { type: 'text', text },
        { type: 'file', mediaType: 'image/png', url },
      ],
    });
    const first = withImage('一', 'luoli-file:3f9c2a7b00.png');
    const second = message('user', '提到 luoli-file:3f9c2a7b 的文字', { author: alice });
    const third = withImage('三', 'luoli-file:5e1d0c4400.png');
    const fourth = withImage('四', 'luoli-file:3f9c2a7b11.png');
    for (const one of [first, second, third, fourth]) await store.add(one);
    await other.add(withImage('别的会话', 'luoli-file:3f9c2a7b00.png'));

    expect(await store.findContaining(['luoli-file:3f9c2a7b'])).toEqual([fourth, second, first]);
    expect(await store.findContaining(['luoli-file:5e1d0c44'])).toEqual([third]);
    expect(
      await store.findContaining(['luoli-file:5e1d0c44', 'luoli-file:00000000', '3f9c2a7b00']),
    ).toEqual([third, first]);
    expect(await store.findContaining(['luoli-file:00000000'])).toEqual([]);
    expect(await store.findContaining(['LUOLI-FILE:3F9C2A7B'])).toEqual([]);
    expect(await store.findContaining(['luoli-file:%'])).toEqual([]);
    expect(await store.findContaining(['luoli_file'])).toEqual([]);
    expect(await store.findContaining([])).toEqual([]);
    const [found] = await store.findContaining(['luoli-file:5e1d0c44']);
    found!.parts = [];
    expect(await store.findContaining(['luoli-file:5e1d0c44'])).toEqual([third]);
  });

  it('按平台消息 id 找消息；update 按 id 改一条，序号不变、副本列不变；只在本会话里找', async () => {
    const storage = await open();
    const store = await storage.openConversation(
      await storage.createConversation({ platform: 'telegram' }),
    );
    const other = await storage.openConversation(
      await storage.createConversation({ platform: 'telegram' }),
    );
    const first = message('user', '一', { author: alice, platformMessageId: '100' });
    const second = message('user', '二', { platformMessageId: '101' });
    await store.add(first);
    await store.add(second);
    await other.add(message('user', '别的会话', { platformMessageId: '102' }));

    expect(await store.findByPlatformMessageId('100')).toEqual(first);
    expect(await store.findByPlatformMessageId('102')).toBeUndefined();
    expect(await store.findByPlatformMessageId('999')).toBeUndefined();

    const edited: Message = {
      ...first,
      metadata: { ...first.metadata!, editedAt: '2026-10-30T12:01:00.000Z' },
      parts: [{ type: 'text', text: '一（改）' }],
    };
    expect(await store.update(first.id, () => edited)).toEqual(edited);

    expect(await store.list()).toEqual([edited, second]);
    expect(await store.findByPlatformMessageId('100')).toEqual(edited);
    expect((await store.entries()).map((entry) => entry.seq)).toEqual([1, 2]);
    // 改返回的对象不影响存储里的
    const found = await store.findByPlatformMessageId('101');
    found!.parts = [];
    expect((await store.list())[1]).toEqual(second);
  });

  it('按 id 读一条消息：只在本会话里找，返回副本', async () => {
    const storage = await open();
    const store = await storage.openConversation(
      await storage.createConversation({ platform: 'cli' }),
    );
    const other = await storage.openConversation(
      await storage.createConversation({ platform: 'cli' }),
    );
    const saved = message('user', '你好', { author: alice });
    await store.add(saved);
    const elsewhere = message('user', '别的会话');
    await other.add(elsewhere);

    expect(await store.get(saved.id)).toEqual(saved);
    expect(await store.get(elsewhere.id)).toBeUndefined();
    expect(await store.get('missing')).toBeUndefined();
    const found = await store.get(saved.id);
    found!.parts = [];
    expect(await store.get(saved.id)).toEqual(saved);
  });

  it('update 没有要改的、没有这一条（别的会话的也算）时什么都不写，返回 undefined；改的时候出错，原样抛出、不写', async () => {
    const storage = await open();
    const newStore = async () =>
      storage.openConversation(await storage.createConversation({ platform: 'cli' }));
    const store = await newStore();
    const saved = message('user', '你好');
    await store.add(saved);

    const seen: Message[] = [];
    const unchanged = await store.update(saved.id, (stored) => {
      seen.push(structuredClone(stored));
      stored.parts = [];
      return undefined;
    });
    expect(unchanged).toBeUndefined();
    expect(seen).toEqual([saved]);

    const never = () => {
      throw new Error('没有这一条，不该来问');
    };
    expect(await store.update('没有这一条', never)).toBeUndefined();
    expect(await (await newStore()).update(saved.id, never)).toBeUndefined();

    const failing = store.update(saved.id, () => {
      throw new Error('改到一半');
    });
    await expect(failing).rejects.toThrow('改到一半');
    expect(await store.list()).toEqual([saved]);
  });

  it('几处同时 update 同一条：各自拿到的都是前一个改完的，谁的都不丢', async () => {
    const storage = await open();
    const store = await storage.openConversation(
      await storage.createConversation({ platform: 'cli' }),
    );
    const saved = message('assistant', '一');
    await store.add(saved);

    const add = (text: string) =>
      store.update(saved.id, (stored) => ({
        ...stored,
        parts: [...stored.parts, { type: 'text', text }],
      }));
    await Promise.all([add('二'), add('三'), add('四')]);

    const parts = ['一', '二', '三', '四'].map((text) => ({ type: 'text', text }));
    expect(await store.get(saved.id)).toEqual({ ...saved, parts });
  });

  it('没有 id 的发言人原样往返', async () => {
    const storage = await open();
    const store = await storage.openConversation(
      await storage.createConversation({ platform: 'cli' }),
    );
    const saved = message('user', '你好', { author: { name: '无名' } });
    await store.add(saved);

    expect(await store.list()).toEqual([saved]);
  });

  it('预留序号后先写入后来的消息、再用预留号写入：预留的那条排在前面', async () => {
    const storage = await open();
    const store = await storage.openConversation(
      await storage.createConversation({ platform: 'cli' }),
    );
    const first = message('user', '一');
    await store.add(first);
    const reserved = await store.reserve();
    const later = message('user', '三');
    await store.add(later);
    const reply = message('assistant', '二');
    await store.add(reply, reserved);

    expect((await store.list()).map((m) => m.id)).toEqual([first.id, reply.id, later.id]);
    expect((await store.list({ before: reserved })).map((m) => m.id)).toEqual([first.id]);
  });

  it('同一序号不能写两次', async () => {
    const storage = await open();
    const store = await storage.openConversation(
      await storage.createConversation({ platform: 'cli' }),
    );
    const seq = await store.reserve();
    await store.add(message('user', '一'), seq);

    await expect(store.add(message('user', '二'), seq)).rejects.toThrow();
  });

  it('两个会话互不影响，各自从序号 1 开始', async () => {
    const storage = await open();
    const a = await storage.openConversation(await storage.createConversation({ platform: 'cli' }));
    const b = await storage.openConversation(await storage.createConversation({ platform: 'cli' }));
    await a.add(message('user', 'A1'));
    await b.add(message('user', 'B1'));
    await a.add(message('user', 'A2'));

    expect((await a.list()).map((m) => m.parts)).toEqual([
      [{ type: 'text', text: 'A1' }],
      [{ type: 'text', text: 'A2' }],
    ]);
    expect((await b.list()).map((m) => m.parts)).toEqual([[{ type: 'text', text: 'B1' }]]);
    expect(await a.reserve()).toBe(3);
    expect(await b.reserve()).toBe(2);
  });

  it('打开不存在的会话报错；同一平台会话 id 不能建两次', async () => {
    const storage = await open();
    await expect(storage.openConversation('nope')).rejects.toThrow();
    await storage.createConversation({ platform: 'telegram', platformConversationId: '-100' });
    await expect(
      storage.createConversation({ platform: 'telegram', platformConversationId: '-100' }),
    ).rejects.toThrow();
    // CLI 会话没有平台会话 id，可以建任意多个
    await storage.createConversation({ platform: 'cli' });
    await storage.createConversation({ platform: 'cli' });
  });

  it('按序号区间读消息：from 含、before 不含，entries 附带序号；last 给出序号最大的那条', async () => {
    const storage = await open();
    const store = await storage.openConversation(
      await storage.createConversation({ platform: 'cli' }),
    );
    expect(await store.last()).toBeUndefined();
    const first = message('user', '一', { createdAt: '2026-10-30T08:00:00.000Z' });
    await store.add(first);
    const reserved = await store.reserve(); // 空着的序号 2
    const third = message('user', '三', { createdAt: '2026-10-30T08:03:00.000Z' });
    await store.add(third);
    const fourth = message('assistant', '四', { createdAt: '2026-10-30T08:04:00.000Z' });
    await store.add(fourth);

    expect(reserved).toBe(2);
    expect(await store.entries({ from: 2 })).toEqual([
      { seq: 3, message: third },
      { seq: 4, message: fourth },
    ]);
    expect(await store.list({ from: 1, before: 4 })).toEqual([first, third]);
    expect(await store.list({ from: 4, before: 4 })).toEqual([]);
    expect(await store.last()).toEqual({ seq: 4, createdAt: '2026-10-30T08:04:00.000Z' });
  });

  it('新建会话即有第一段：从 1 开始、标题为会话标题、没有摘要，带一个 session id（UUID v4，各会话不同，再读不变）', async () => {
    const storage = await open();
    const titled = await storage.openConversation(
      await storage.createConversation({
        platform: 'telegram',
        platformConversationId: '-1',
        title: '读书会',
      }),
    );
    const untitled = await storage.openConversation(
      await storage.createConversation({ platform: 'cli' }),
    );

    const first = await titled.currentSegment();
    expect(first).toEqual({
      startSeq: 1,
      startReason: 'first',
      conversationTitle: '读书会',
      createdAt: expect.any(String),
      sessionId: expect.stringMatching(uuidV4),
    });
    const other = await untitled.currentSegment();
    expect(other).toEqual({
      startSeq: 1,
      startReason: 'first',
      createdAt: expect.any(String),
      sessionId: expect.stringMatching(uuidV4),
    });
    expect(other.sessionId).not.toBe(first.sessionId);
    expect((await titled.currentSegment()).sessionId).toBe(first.sessionId);
    expect((await titled.segments())[0]!.sessionId).toBe(first.sessionId);
  });

  it('开始新的一段：当前段是 startSeq 最大的一段，标题取会话标题；同一序号已有一段时不写入、返回 false', async () => {
    const storage = await open();
    const store = await storage.openConversation(
      await storage.createConversation({ platform: 'cli', title: '群' }),
    );
    await store.addSegment({ startSeq: 9, startReason: 'compress', priorSummary: '后' });
    await store.addSegment({ startSeq: 5, startReason: 'idle', priorSummary: '前' });

    const nine = await store.currentSegment();
    expect(nine).toEqual({
      startSeq: 9,
      startReason: 'compress',
      conversationTitle: '群',
      priorSummary: '后',
      createdAt: expect.any(String),
      sessionId: expect.stringMatching(uuidV4),
    });
    const five = await store.segments().then((all) => all.find((one) => one.startSeq === 5)!);
    expect(
      await store.addSegment({ startSeq: 5, startReason: 'compress', priorSummary: '重复' }),
    ).toBe(false);
    // 没写入的那次不动已有那一段的 session id
    expect((await store.segments()).find((one) => one.startSeq === 5)).toEqual(five);
    expect(
      await store.addSegment({ startSeq: 12, startReason: 'idle', priorSummary: '再后' }),
    ).toBe(true);
    const twelve = await store.currentSegment();
    expect(twelve).toMatchObject({ startSeq: 12, priorSummary: '再后' });
    // 每一段一个 session id，各不相同
    const ids = (await store.segments()).map((segment) => segment.sessionId);
    expect(ids).toHaveLength(4);
    expect(new Set(ids).size).toBe(4);
    expect(ids).toContain(nine.sessionId);
    expect(twelve.sessionId).not.toBe(nine.sessionId);
  });

  it('手动压缩与清空的段：原因与执行人能写能读，currentSegment 与 segments() 都带执行人与时间；没有 id 的执行人只有名字', async () => {
    const storage = await open();
    const store = await storage.openConversation(
      await storage.createConversation({
        platform: 'telegram',
        platformConversationId: '-1',
        title: '群',
      }),
    );
    const startedBy = { ...bob };

    expect(
      await store.addSegment({
        startSeq: 3,
        startReason: 'manual',
        priorSummary: '手动',
        startedBy,
      }),
    ).toBe(true);
    // 存进去的是一份副本
    startedBy.name = '改了';
    expect(
      await store.addSegment({
        startSeq: 6,
        startReason: 'clear',
        startedBy: { name: 'cli-user' },
      }),
    ).toBe(true);

    const segments = await store.segments();
    const sessionId = expect.stringMatching(uuidV4);
    expect(segments).toEqual([
      {
        startSeq: 1,
        startReason: 'first',
        conversationTitle: '群',
        createdAt: expect.any(String),
        sessionId,
      },
      {
        startSeq: 3,
        startReason: 'manual',
        conversationTitle: '群',
        priorSummary: '手动',
        startedBy: bob,
        createdAt: expect.any(String),
        sessionId,
      },
      {
        startSeq: 6,
        startReason: 'clear',
        conversationTitle: '群',
        startedBy: { name: 'cli-user' },
        createdAt: expect.any(String),
        sessionId,
      },
    ]);
    expect(new Set(segments.map((segment) => segment.sessionId)).size).toBe(3);
    expect(segments[0]).not.toHaveProperty('startedBy');
    expect(segments[2]).not.toHaveProperty('priorSummary');
    expect(segments[2]!.startedBy).not.toHaveProperty('id');
    for (const segment of segments) {
      expect(new Date(segment.createdAt).toISOString()).toBe(segment.createdAt);
    }
    expect(await store.currentSegment()).toEqual(segments[2]);
    expect(
      await store.addSegment({
        startSeq: 6,
        startReason: 'manual',
        priorSummary: '重复',
        startedBy: bob,
      }),
    ).toBe(false);
    expect(await store.segments()).toEqual(segments);
  });

  it('把还没有消息的当前段改成清空的段：段数不变，原因 clear，去掉摘要，记下执行人，时间与标题取改写的时候', async () => {
    const storage = await open();
    const id = await storage.createConversation({
      platform: 'telegram',
      platformConversationId: '-1',
      title: '旧名',
    });
    const store = await storage.openConversation(id);
    await store.add(message('user', '一', { author: alice }));
    await store.add(message('assistant', '二'));
    await store.addSegment({ startSeq: 3, startReason: 'idle', priorSummary: '摘要' });
    const idle = (await store.segments())[1]!;
    await storage.updateTitle(id, '新名');
    await new Promise((resolve) => setTimeout(resolve, 5));
    const before = new Date().toISOString();

    expect(await store.clearSegment({ startSeq: 3, startedBy: bob })).toBe(true);

    const segments = await store.segments();
    expect(segments).toHaveLength(2);
    expect(segments[1]).toEqual({
      startSeq: 3,
      startReason: 'clear',
      conversationTitle: '新名',
      startedBy: bob,
      createdAt: expect.any(String),
      sessionId: expect.stringMatching(uuidV4),
    });
    // 改写时 session id 换成新的
    expect(segments[1]!.sessionId).not.toBe(idle.sessionId);
    expect(segments[1]!.sessionId).not.toBe(segments[0]!.sessionId);
    expect(segments[1]).not.toHaveProperty('priorSummary');
    expect(segments[1]!.createdAt >= before).toBe(true);
    expect(segments[1]!.createdAt > idle.createdAt).toBe(true);
    expect(await store.currentSegment()).toEqual(segments[1]);
    // 消息不动
    expect((await store.list()).map((m) => m.parts)).toEqual([
      [{ type: 'text', text: '一' }],
      [{ type: 'text', text: '二' }],
    ]);
  });

  it('改写只在当前段没有消息时允许：当前段有消息、给的不是当前段的起点时不写入，返回 false，段原样', async () => {
    const storage = await open();
    const store = await storage.openConversation(
      await storage.createConversation({ platform: 'cli' }),
    );
    await store.add(message('user', '一'));
    // 第一段有消息
    expect(await store.clearSegment({ startSeq: 1, startedBy: bob })).toBe(false);
    await store.addSegment({ startSeq: 2, startReason: 'idle', priorSummary: '摘要' });
    const before = await store.segments();

    // 不是当前段的起点：之前的一段、没有的一段
    expect(await store.clearSegment({ startSeq: 1, startedBy: bob })).toBe(false);
    expect(await store.clearSegment({ startSeq: 5, startedBy: bob })).toBe(false);
    // 当前段写进了一条消息
    await store.add(message('user', '二'));
    expect(await store.clearSegment({ startSeq: 2, startedBy: bob })).toBe(false);

    expect(await store.segments()).toEqual(before);
  });

  it('按平台与平台会话 id 找会话；列出某平台的会话；改标题只影响之后开始的段', async () => {
    const storage = await open();
    const group = await storage.createConversation({
      platform: 'telegram',
      platformConversationId: '-100',
      title: '旧名',
    });
    const dm = await storage.createConversation({
      platform: 'telegram',
      platformConversationId: '11',
      title: '与 Alice 的私聊',
    });
    await storage.createConversation({ platform: 'cli' });

    expect(await storage.findConversation('telegram', '-100')).toEqual({
      id: group,
      platformConversationId: '-100',
      title: '旧名',
    });
    expect(await storage.findConversation('telegram', '-999')).toBeUndefined();
    expect(await storage.findConversation('cli', '-100')).toBeUndefined();
    expect((await storage.listConversations('telegram')).map((c) => c.id)).toEqual([group, dm]);

    await storage.updateTitle(group, '新名');
    const store = await storage.openConversation(group);
    await store.addSegment({ startSeq: 5, startReason: 'idle', priorSummary: '摘要' });

    expect((await storage.findConversation('telegram', '-100'))?.title).toBe('新名');
    expect((await store.currentSegment()).conversationTitle).toBe('新名');
    await expect(storage.updateTitle('nope', 'x')).rejects.toThrow();
  });

  it('同一会话里平台消息 id 不能重复；不同会话可以', async () => {
    const storage = await open();
    const a = await storage.openConversation(
      await storage.createConversation({ platform: 'telegram', platformConversationId: '1' }),
    );
    const b = await storage.openConversation(
      await storage.createConversation({ platform: 'telegram', platformConversationId: '2' }),
    );
    await a.add(message('user', '一', { platformMessageId: '7' }));
    await b.add(message('user', '一', { platformMessageId: '7' }));

    await expect(a.add(message('user', '二', { platformMessageId: '7' }))).rejects.toThrow(
      DuplicateMessageError,
    );
    expect(await a.list()).toHaveLength(1);
    // 序号冲突是另一种错误，不能当成重复的平台消息
    const seq = await a.reserve();
    await a.add(message('user', '三'), seq);
    await expect(a.add(message('user', '四', { platformMessageId: '8' }), seq)).rejects.not.toThrow(
      DuplicateMessageError,
    );
  });

  it('记下的模型调用按写入先后读回，没有的项为空；只读到本会话的', async () => {
    const storage = await open();
    const a = await storage.openConversation(await storage.createConversation({ platform: 'cli' }));
    const b = await storage.openConversation(await storage.createConversation({ platform: 'cli' }));
    const reply = call();
    const failed = call({
      replyId: 'r2',
      firstOutputMs: undefined,
      attempts: 3,
      outcome: 'failed',
      finishReason: undefined,
      inputTokens: undefined,
      cacheReadTokens: undefined,
      outputTokens: undefined,
      reasoningTokens: undefined,
      error: 'APICallError 429',
    });
    const summary = call({ purpose: 'summary', summaryReason: 'idle', replyId: undefined });

    await a.recordCall(reply);
    await b.recordCall(summary);
    await a.recordCall(failed);

    expect(await a.calls()).toEqual([reply, failed]);
    expect(await b.calls()).toEqual([summary]);
  });

  it('读回的模型调用是副本：改动不影响存储', async () => {
    const storage = await open();
    const store = await storage.openConversation(
      await storage.createConversation({ platform: 'cli' }),
    );
    const recorded = call();
    await store.recordCall(recorded);
    recorded.attempts = 9;
    (await store.calls())[0]!.outcome = 'failed';

    expect(await store.calls()).toEqual([call()]);
  });

  it('记下的工具调用按写入先后读回，没有的项为空；只读到本会话的；读回的是副本', async () => {
    const storage = await open();
    const a = await storage.openConversation(await storage.createConversation({ platform: 'cli' }));
    const b = await storage.openConversation(await storage.createConversation({ platform: 'cli' }));
    const completed = toolCallRow();
    const failed = toolCallRow({
      replyId: 'r2',
      toolCallId: 'call_9',
      tool: 'nope',
      step: 2,
      durationMs: 0,
      outcome: 'failed',
      error: 'NoSuchToolError',
      outputChars: undefined,
    });
    const timeout = toolCallRow({ outcome: 'timeout', outputChars: undefined });

    await a.recordToolCall(completed);
    await b.recordToolCall(timeout);
    await a.recordToolCall(failed);
    completed.step = 9;
    (await a.toolCalls())[0]!.tool = '改过';

    expect(await a.toolCalls()).toEqual([toolCallRow(), failed]);
    expect(await b.toolCalls()).toEqual([timeout]);
  });

  describe('读取', () => {
    /** 一个会话，依次写入 count 条消息（用户、助手交替），返回存储与会话 */
    async function withMessages(count: number) {
      const storage = await open();
      const id = await storage.createConversation({ platform: 'cli' });
      const store = await storage.openConversation(id);
      const written: Message[] = [];
      for (let i = 1; i <= count; i++) {
        const m = message(i % 2 === 1 ? 'user' : 'assistant', `第 ${i} 条`, {
          createdAt: `2026-10-30T12:${String(i % 60).padStart(2, '0')}:00.000Z`,
          ...(i % 2 === 1 ? { author: alice } : {}),
        });
        written.push(m);
        await store.add(m);
      }
      return { storage, id, store, written };
    }

    it('entry：按 id 取一条，带序号与时间；别的会话的、不存在的为 undefined', async () => {
      const { storage, store, written } = await withMessages(3);
      const other = await storage.openConversation(
        await storage.createConversation({ platform: 'cli' }),
      );

      expect(await store.entry(written[1]!.id)).toEqual({
        seq: 2,
        createdAt: '2026-10-30T12:02:00.000Z',
        message: written[1],
      });
      expect(await other.entry(written[1]!.id)).toBeUndefined();
      expect(await store.entry('nope')).toBeUndefined();
    });

    it('entry：消息没带时间时，时间是写入时间', async () => {
      const storage = await open();
      const store = await storage.openConversation(
        await storage.createConversation({ platform: 'cli' }),
      );
      const m: Message = { id: 'no-time', role: 'user', parts: [{ type: 'text', text: '无' }] };
      const before = new Date().toISOString();
      await store.add(m);

      const entry = await store.entry('no-time');
      expect(entry!.createdAt >= before).toBe(true);
      expect(entry!.createdAt <= new Date().toISOString()).toBe(true);
    });

    it('page：从最新往前一批批取，按序号升序；hasMore 说明前面还有没有', async () => {
      const { store, written } = await withMessages(7);
      const seqs = (page: { entries: Array<{ seq: number }> }) => page.entries.map((e) => e.seq);

      const latest = await store.page({ limit: 3 });
      expect(seqs(latest)).toEqual([5, 6, 7]);
      expect(latest.hasMore).toBe(true);
      expect(latest.entries[0]).toEqual({
        seq: 5,
        createdAt: '2026-10-30T12:05:00.000Z',
        message: written[4],
      });

      const earlier = await store.page({ before: 5, limit: 3 });
      expect(seqs(earlier)).toEqual([2, 3, 4]);
      expect(earlier.hasMore).toBe(true);

      // 正好取到头：前面没有了
      const first = await store.page({ before: 2, limit: 1 });
      expect(seqs(first)).toEqual([1]);
      expect(first.hasMore).toBe(false);
      // 不够一批
      expect(await store.page({ before: 3, limit: 10 })).toMatchObject({ hasMore: false });
      expect(seqs(await store.page({ before: 3, limit: 10 }))).toEqual([1, 2]);
      // 最前面之前什么也没有
      expect(await store.page({ before: 1, limit: 10 })).toEqual({ entries: [], hasMore: false });
      // 全部正好一批
      const all = await store.page({ limit: 7 });
      expect(seqs(all)).toEqual([1, 2, 3, 4, 5, 6, 7]);
      expect(all.hasMore).toBe(false);
    });

    it('page：序号有空洞（预留了没写入）时照样按序号取', async () => {
      const storage = await open();
      const store = await storage.openConversation(
        await storage.createConversation({ platform: 'cli' }),
      );
      await store.add(message('user', '一'));
      await store.reserve();
      await store.add(message('user', '三'));

      const page = await store.page({ limit: 1 });
      expect(page.entries.map((e) => e.seq)).toEqual([3]);
      expect(page.hasMore).toBe(true);
      expect((await store.page({ before: 3, limit: 5 })).entries.map((e) => e.seq)).toEqual([1]);
    });

    it('page：取到的消息是副本，改了不影响存储', async () => {
      const { store } = await withMessages(2);
      const page = await store.page({ limit: 2 });
      (page.entries[0]!.message.parts[0] as { text: string }).text = '改过';

      expect(((await store.list())[0]!.parts[0] as { text: string }).text).toBe('第 1 条');
    });

    it('count：某序号之后的条数，可以只数一种角色', async () => {
      const { store } = await withMessages(5);

      expect(await store.count()).toBe(5);
      expect(await store.count({ after: 2 })).toBe(3);
      expect(await store.count({ role: 'user' })).toBe(3);
      expect(await store.count({ after: 2, role: 'user' })).toBe(2);
      expect(await store.count({ after: 2, role: 'assistant' })).toBe(1);
      expect(await store.count({ after: 5 })).toBe(0);
    });

    it('count：excludeEvents 时不数事件（metadata 有 event 的用户消息），没有发言人的普通用户消息照数', async () => {
      const storage = await open();
      const store = await storage.openConversation(
        await storage.createConversation({ platform: 'web' }),
      );
      await store.add(message('user', '早', { author: alice }));
      await store.add(message('user', '任务到点', { event: { type: 'task', taskId: 1 } }));
      await store.add(message('assistant', '好的'));
      await store.add(message('user', '错过了', { event: { type: 'task-missed', taskId: 2 } }));
      // 没有发言人、也不是事件（如很早以前写的）
      await store.add(message('user', '无名'));

      expect(await store.count({ role: 'user' })).toBe(4);
      expect(await store.count({ role: 'user', excludeEvents: true })).toBe(2);
      expect(await store.count({ after: 1, role: 'user', excludeEvents: true })).toBe(1);
      expect(await store.count({ excludeEvents: true })).toBe(3);
      expect(await store.count({ excludeEvents: false })).toBe(5);
    });

    it('概览：最后一条是事件时，要点里有事件的类型，没有发言人', async () => {
      const storage = await open();
      const id = await storage.createConversation({ platform: 'web' });
      const store = await storage.openConversation(id);
      await store.add(message('user', '早', { author: alice }));
      await store.add(
        message('user', '错过了：交周报', { event: { type: 'task-missed', taskId: 3 } }),
      );

      const last = (await storage.overview(id))?.last;
      expect(last).toStrictEqual({
        seq: 2,
        createdAt: '2026-10-30T12:00:00.000Z',
        role: 'user',
        event: 'task-missed',
        text: '错过了：交周报',
        files: 0,
      });
      expect((await storage.overviews())[0]?.last?.event).toBe('task-missed');
      await store.add(message('user', '收到', { author: alice }));
      expect((await storage.overview(id))?.last).not.toHaveProperty('event');
    });

    it('segments：全部段按开始的序号升序，带标题快照、摘要与时间', async () => {
      const storage = await open();
      const id = await storage.createConversation({ platform: 'telegram', title: '读书会' });
      const store = await storage.openConversation(id);
      const before = new Date().toISOString();
      await store.addSegment({ startSeq: 10, startReason: 'compress', priorSummary: '后来' });
      await storage.updateTitle(id, '新群名');
      await store.addSegment({ startSeq: 5, startReason: 'idle', priorSummary: '之前' });

      const segments = await store.segments();
      const sessionId = expect.stringMatching(uuidV4);
      expect(segments).toEqual([
        {
          startSeq: 1,
          startReason: 'first',
          conversationTitle: '读书会',
          createdAt: expect.any(String),
          sessionId,
        },
        {
          startSeq: 5,
          startReason: 'idle',
          conversationTitle: '新群名',
          priorSummary: '之前',
          createdAt: expect.any(String),
          sessionId,
        },
        {
          startSeq: 10,
          startReason: 'compress',
          conversationTitle: '读书会',
          priorSummary: '后来',
          createdAt: expect.any(String),
          sessionId,
        },
      ]);
      for (const segment of segments) {
        expect(segment.createdAt.slice(0, 4)).toBe(before.slice(0, 4));
      }
      // currentSegment 与 segments() 的最后一段相同，也带时间（清空的段的提示要用）
      expect(await store.currentSegment()).toEqual(segments[2]);
    });

    it('overviews：全部会话，不分平台，按建立先后；最后一条消息的要点、条数、段数', async () => {
      const storage = await open();
      const group = await storage.createConversation({
        platform: 'telegram',
        platformConversationId: '-1001',
        title: '读书会',
      });
      const cli = await storage.createConversation({ platform: 'cli' });
      const empty = await storage.createConversation({ platform: 'web', title: '新对话' });
      const groupStore = await storage.openConversation(group);
      await groupStore.add(message('assistant', '较早的回复'));
      await groupStore.add({
        id: 'last',
        role: 'user',
        metadata: { author: alice, createdAt: '2026-10-30T13:00:00.000Z' },
        parts: [
          { type: 'text', text: '第一段' },
          { type: 'file', mediaType: 'image/png', url: 'luoli-file:a.png' },
          { type: 'text', text: '第二段' },
        ],
      });
      await groupStore.addSegment({ startSeq: 2, startReason: 'idle', priorSummary: '摘要' });
      await (await storage.openConversation(cli)).add(message('assistant', '只有助手'));

      const overviews = await storage.overviews();
      expect(overviews.map((o) => o.id)).toEqual([group, cli, empty]);
      const [groupOverview, cliOverview, emptyOverview] = overviews;
      expect(groupOverview).toEqual({
        id: group,
        platform: 'telegram',
        platformConversationId: '-1001',
        title: '读书会',
        createdAt: expect.any(String),
        messages: 2,
        segments: 2,
        last: {
          seq: 2,
          createdAt: '2026-10-30T13:00:00.000Z',
          role: 'user',
          author: alice,
          text: '第一段\n第二段',
          files: 1,
        },
      });
      expect(cliOverview).toMatchObject({
        platform: 'cli',
        messages: 1,
        segments: 1,
        last: { seq: 1, role: 'assistant', text: '只有助手', files: 0 },
      });
      expect(cliOverview!.platformConversationId).toBeUndefined();
      expect(cliOverview!.last!.author).toBeUndefined();
      expect(emptyOverview).toEqual({
        id: empty,
        platform: 'web',
        platformConversationId: undefined,
        title: '新对话',
        createdAt: expect.any(String),
        messages: 0,
        segments: 1,
      });
      // overview(id) 与列表里的那一项相同；不存在时 undefined
      expect(await storage.overview(group)).toEqual(groupOverview);
      expect(await storage.overview('nope')).toBeUndefined();
    });

    it('overviews：文字按 Unicode 字符截到 textChars；只有图片时文字为空', async () => {
      const storage = await open();
      const id = await storage.createConversation({ platform: 'cli' });
      const store = await storage.openConversation(id);
      await store.add(message('user', '😀😀😀abc'));

      expect((await storage.overview(id, { textChars: 4 }))!.last!.text).toBe('😀😀😀a');
      expect((await storage.overviews({ textChars: 2 }))[0]!.last!.text).toBe('😀😀');

      await store.add({
        id: 'img',
        role: 'user',
        metadata: { createdAt: '2026-10-30T12:00:00.000Z' },
        parts: [
          { type: 'file', mediaType: 'image/png', url: 'luoli-file:a.png' },
          { type: 'file', mediaType: 'image/png', url: 'luoli-file:b.png' },
        ],
      });
      expect((await storage.overview(id))!.last).toMatchObject({ seq: 2, text: '', files: 2 });
    });

    it('overviews：最后一条里有贴纸时带着第一张（地址、有时的 emoji）；只有照片时没有', async () => {
      const storage = await open();
      const id = await storage.createConversation({ platform: 'telegram' });
      const store = await storage.openConversation(id);
      const add = (stickers?: StickerMark[]) =>
        store.add({
          id: `m${String(stickers?.[0]?.url)}`,
          role: 'user',
          metadata: { createdAt: '2026-10-30T12:00:00.000Z', ...(stickers ? { stickers } : {}) },
          parts: [
            {
              type: 'file',
              mediaType: 'image/webp',
              url: stickers?.[0]?.url ?? 'luoli-file:p.jpg',
            },
          ],
        });
      const last = async () => {
        const overview = await storage.overview(id);
        expect((await storage.overviews())[0]).toEqual(overview);
        return overview!.last!;
      };

      await add([{ url: 'luoli-file:a.webp', emoji: '😂' }]);
      expect(await last()).toMatchObject({
        text: '',
        files: 1,
        sticker: { url: 'luoli-file:a.webp', emoji: '😂' },
      });
      await add([{ url: 'luoli-file:b.webp' }]);
      expect((await last()).sticker).toEqual({ url: 'luoli-file:b.webp' });
      await add();
      expect(await last()).not.toHaveProperty('sticker');
    });

    it('overviews：最后一条按序号，不按时间', async () => {
      const storage = await open();
      const id = await storage.createConversation({ platform: 'cli' });
      const store = await storage.openConversation(id);
      await store.add(message('user', '新', { createdAt: '2026-10-30T13:00:00.000Z' }));
      await store.add(message('user', '旧', { createdAt: '2026-10-30T11:00:00.000Z' }));

      expect((await storage.overview(id))!.last).toMatchObject({ seq: 2, text: '旧' });
    });

    it('callSummary：某时刻以来；回复数与失败数只算回复，token 算全部用途与结果', async () => {
      const storage = await open();
      const a = await storage.createConversation({ platform: 'telegram', title: '甲' });
      const b = await storage.createConversation({ platform: 'cli' });
      const c = await storage.createConversation({ platform: 'telegram', title: '丙' });
      const storeA = await storage.openConversation(a);
      const storeB = await storage.openConversation(b);
      const storeC = await storage.openConversation(c);
      const today = '2026-10-30T16:00:00.000Z';
      const at = (time: string) => ({ startedAt: time });

      // 昨天的不算
      await storeA.recordCall(call(at('2026-10-30T15:59:59.999Z')));
      // 今天：甲 1 次回复，乙 2 次回复，丙只有失败与摘要
      await storeA.recordCall(call(at('2026-10-30T16:00:00.000Z')));
      await storeB.recordCall(call(at('2026-10-30T17:00:00.000Z')));
      await storeB.recordCall(call(at('2026-10-30T18:00:00.000Z')));
      await storeC.recordCall(
        call({
          ...at('2026-10-30T19:00:00.000Z'),
          outcome: 'failed',
          inputTokens: 50,
          cacheReadTokens: undefined,
          outputTokens: undefined,
        }),
      );
      await storeC.recordCall(
        call({
          ...at('2026-10-30T19:30:00.000Z'),
          purpose: 'summary',
          summaryReason: 'idle',
          replyId: undefined,
          inputTokens: 1000,
          cacheReadTokens: 800,
          outputTokens: 200,
        }),
      );
      // 中止的回复：不算回复也不算失败，token 照算
      await storeA.recordCall(
        call({ ...at('2026-10-30T20:00:00.000Z'), outcome: 'aborted', inputTokens: 7 }),
      );
      // 摘要失败：不算失败的回复
      await storeA.recordCall(
        call({
          ...at('2026-10-30T20:30:00.000Z'),
          purpose: 'summary',
          outcome: 'failed',
          inputTokens: undefined,
          cacheReadTokens: undefined,
          outputTokens: undefined,
        }),
      );

      expect(await storage.callSummary(today)).toEqual({
        calls: 7,
        callsBefore: 1,
        replies: 3,
        failedReplies: 1,
        inputTokens: 120 * 3 + 50 + 1000 + 7,
        cacheReadTokens: 100 * 3 + 800 + 100,
        outputTokens: 30 * 3 + 200 + 30,
        tokensByPurpose: {
          reply: {
            inputTokens: 120 * 3 + 50 + 7,
            cacheReadTokens: 100 * 3 + 100,
            outputTokens: 30 * 3 + 30,
          },
          summary: { inputTokens: 1000, cacheReadTokens: 800, outputTokens: 200 },
          curate: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
          caption: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
          merge: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
          worker: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
          title: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
        },
        replyTiming: {
          replies: 3,
          totalMs: 4500,
          maxMs: 1500,
          firstOutputReplies: 3,
          firstOutputTotalMs: 1200,
        },
        byConversation: [
          {
            conversationId: b,
            title: undefined,
            replies: 2,
            inputTokens: 240,
            cacheReadTokens: 200,
            outputTokens: 60,
          },
          // 中止的也算 token
          {
            conversationId: a,
            title: '甲',
            replies: 1,
            inputTokens: 127,
            cacheReadTokens: 200,
            outputTokens: 60,
          },
          // 没有回复，只有失败的那次和摘要的 token
          {
            conversationId: c,
            title: '丙',
            replies: 0,
            inputTokens: 1050,
            cacheReadTokens: 800,
            outputTokens: 200,
          },
        ],
        replyStarts: [
          '2026-10-30T16:00:00.000Z',
          '2026-10-30T17:00:00.000Z',
          '2026-10-30T18:00:00.000Z',
        ],
        tokensByStart: [
          ...['16', '17', '18'].map((hour) => ({
            startedAt: `2026-10-30T${hour}:00:00.000Z`,
            inputTokens: 120,
            cacheReadTokens: 100,
            outputTokens: 30,
          })),
          {
            startedAt: '2026-10-30T19:00:00.000Z',
            inputTokens: 50,
            cacheReadTokens: 0,
            outputTokens: 0,
          },
          {
            startedAt: '2026-10-30T19:30:00.000Z',
            inputTokens: 1000,
            cacheReadTokens: 800,
            outputTokens: 200,
          },
          {
            startedAt: '2026-10-30T20:00:00.000Z',
            inputTokens: 7,
            cacheReadTokens: 100,
            outputTokens: 30,
          },
          {
            startedAt: '2026-10-30T20:30:00.000Z',
            inputTokens: 0,
            cacheReadTokens: 0,
            outputTokens: 0,
          },
        ],
      });
    });

    it('callSummary：没有调用时全是 0；同样多的回复按会话建立先后', async () => {
      const storage = await open();
      const zero = { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 };
      const empty = await storage.callSummary('2026-10-30T00:00:00.000Z');
      expect(empty).toEqual({
        calls: 0,
        callsBefore: 0,
        replies: 0,
        failedReplies: 0,
        inputTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0,
        tokensByPurpose: {
          reply: zero,
          summary: zero,
          curate: zero,
          caption: zero,
          merge: zero,
          worker: zero,
          title: zero,
        },
        byConversation: [],
        replyStarts: [],
        tokensByStart: [],
      });
      // 没有回复时没有耗时（不是 0）
      expect('replyTiming' in empty).toBe(false);

      const one = { inputTokens: 120, cacheReadTokens: 100, outputTokens: 30 };
      const first = await storage.createConversation({ platform: 'cli', title: '先' });
      const second = await storage.createConversation({ platform: 'cli', title: '后' });
      await (await storage.openConversation(second)).recordCall(call());
      await (await storage.openConversation(first)).recordCall(call());

      expect((await storage.callSummary('2026-10-30T00:00:00.000Z')).byConversation).toEqual([
        { conversationId: first, title: '先', replies: 1, ...one },
        { conversationId: second, title: '后', replies: 1, ...one },
      ]);
    });

    it('callSummary：replyStarts 是正常完成的回复的开始时刻，从早到晚，条数等于 replies', async () => {
      const storage = await open();
      const a = await storage.createConversation({ platform: 'telegram', title: '甲' });
      const b = await storage.createConversation({ platform: 'cli' });
      const storeA = await storage.openConversation(a);
      const storeB = await storage.openConversation(b);
      const since = '2026-10-30T08:00:00.000Z';
      const at = (time: string) => ({ startedAt: time });

      // 写入的先后和开始的先后不一致，会话之间也交错
      await storeA.recordCall(call(at('2026-10-30T12:00:00.000Z')));
      await storeB.recordCall(call(at('2026-10-30T10:00:00.000Z')));
      await storeA.recordCall(call(at('2026-10-30T09:00:00.000Z')));
      // since 那一刻开始的算，之前的不算
      await storeB.recordCall(call(at('2026-10-30T08:00:00.000Z')));
      await storeA.recordCall(call(at('2026-10-30T07:59:59.999Z')));
      // 摘要、失败、中止的回复不算
      await storeB.recordCall(
        call({ ...at('2026-10-30T11:00:00.000Z'), purpose: 'summary', replyId: undefined }),
      );
      await storeA.recordCall(call({ ...at('2026-10-30T11:30:00.000Z'), outcome: 'failed' }));
      await storeB.recordCall(call({ ...at('2026-10-30T11:45:00.000Z'), outcome: 'aborted' }));

      const summary = await storage.callSummary(since);
      expect(summary.replyStarts).toEqual([
        '2026-10-30T08:00:00.000Z',
        '2026-10-30T09:00:00.000Z',
        '2026-10-30T10:00:00.000Z',
        '2026-10-30T12:00:00.000Z',
      ]);
      expect(summary.replyStarts).toHaveLength(summary.replies);
    });

    it('callSummary：token 按用途分，六种用途加起来等于总数；昨天的不算', async () => {
      const storage = await open();
      const a = await storage.openConversation(
        await storage.createConversation({ platform: 'telegram' }),
      );
      const b = await storage.openConversation(
        await storage.createConversation({ platform: 'cli' }),
      );
      const since = '2026-10-30T00:00:00.000Z';
      const tokens = (input: number, cache: number | undefined, output: number | undefined) => ({
        inputTokens: input,
        cacheReadTokens: cache,
        outputTokens: output,
      });

      // 昨天的各种用途都不算
      for (const purpose of ['reply', 'summary', 'curate', 'caption', 'worker'] as const) {
        await a.recordCall(
          call({ purpose, startedAt: '2026-10-29T23:59:59.999Z', ...tokens(9, 9, 9) }),
        );
      }
      // 回复：完成、失败、中止都算 token
      await a.recordCall(call({ startedAt: '2026-10-30T01:00:00.000Z', ...tokens(100, 80, 10) }));
      await b.recordCall(
        call({
          startedAt: '2026-10-30T02:00:00.000Z',
          outcome: 'failed',
          ...tokens(5, undefined, undefined),
        }),
      );
      await b.recordCall(
        call({ startedAt: '2026-10-30T03:00:00.000Z', outcome: 'aborted', ...tokens(7, 3, 1) }),
      );
      // 摘要：两次，其中一次失败、没报用量
      await a.recordCall(
        call({
          purpose: 'summary',
          summaryReason: 'idle',
          replyId: undefined,
          startedAt: '2026-10-30T04:00:00.000Z',
          ...tokens(1000, 900, 200),
        }),
      );
      await b.recordCall(
        call({
          purpose: 'summary',
          summaryReason: 'compress',
          replyId: undefined,
          startedAt: '2026-10-30T05:00:00.000Z',
          outcome: 'failed',
          inputTokens: undefined,
          cacheReadTokens: undefined,
          outputTokens: undefined,
        }),
      );
      // 整理记忆：两个会话各一次
      await a.recordCall(
        call({
          purpose: 'curate',
          summaryReason: 'idle',
          replyId: 'c1',
          startedAt: '2026-10-30T06:00:00.000Z',
          ...tokens(300, 250, 40),
        }),
      );
      await b.recordCall(
        call({
          purpose: 'curate',
          summaryReason: 'manual',
          replyId: 'c2',
          startedAt: '2026-10-30T07:00:00.000Z',
          ...tokens(30, 0, 4),
        }),
      );
      // 描述图片：记在要这张图的会话下，一次写好、一次失败没报用量
      await b.recordCall(
        call({
          purpose: 'caption',
          replyId: undefined,
          startedAt: '2026-10-30T08:00:00.000Z',
          ...tokens(600, 0, 80),
        }),
      );
      await a.recordCall(
        call({
          purpose: 'caption',
          replyId: undefined,
          startedAt: '2026-10-30T09:00:00.000Z',
          outcome: 'failed',
          inputTokens: undefined,
          cacheReadTokens: undefined,
          outputTokens: undefined,
        }),
      );

      // 合并往事：记在合并的那个会话下
      await a.recordCall(
        call({
          purpose: 'merge',
          replyId: 'm1',
          startedAt: '2026-10-30T10:00:00.000Z',
          ...tokens(900, 0, 120),
        }),
      );
      // worker：记在派它的会话下；不算回复，失败的也不算失败的回复
      await a.recordCall(
        call({
          purpose: 'worker',
          replyId: 'w1',
          startedAt: '2026-10-30T11:00:00.000Z',
          ...tokens(5000, 4000, 300),
        }),
      );
      await b.recordCall(
        call({
          purpose: 'worker',
          replyId: 'w2',
          startedAt: '2026-10-30T12:00:00.000Z',
          outcome: 'failed',
          ...tokens(50, 0, 3),
        }),
      );

      const summary = await storage.callSummary(since);
      expect(summary.tokensByPurpose).toEqual({
        reply: { inputTokens: 112, cacheReadTokens: 83, outputTokens: 11 },
        summary: { inputTokens: 1000, cacheReadTokens: 900, outputTokens: 200 },
        curate: { inputTokens: 330, cacheReadTokens: 250, outputTokens: 44 },
        caption: { inputTokens: 600, cacheReadTokens: 0, outputTokens: 80 },
        merge: { inputTokens: 900, cacheReadTokens: 0, outputTokens: 120 },
        worker: { inputTokens: 5050, cacheReadTokens: 4000, outputTokens: 303 },
        title: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
      });
      const purposes = Object.values(summary.tokensByPurpose);
      const sum = (key: 'inputTokens' | 'cacheReadTokens' | 'outputTokens') =>
        purposes.reduce((total, totals) => total + totals[key], 0);
      expect({
        inputTokens: sum('inputTokens'),
        cacheReadTokens: sum('cacheReadTokens'),
        outputTokens: sum('outputTokens'),
      }).toEqual({
        inputTokens: summary.inputTokens,
        cacheReadTokens: summary.cacheReadTokens,
        outputTokens: summary.outputTokens,
      });
      // 回复数等现有的几项不受影响
      expect(summary).toMatchObject({ replies: 1, failedReplies: 1 });
    });

    it('callSummary：token 按开始时刻分，从早到晚，同一时刻的合在一项；六种用途、各种结果都算，加起来等于总数', async () => {
      const storage = await open();
      const a = await storage.openConversation(
        await storage.createConversation({ platform: 'telegram' }),
      );
      const b = await storage.openConversation(
        await storage.createConversation({ platform: 'cli' }),
      );
      const since = '2026-10-30T08:00:00.000Z';
      const at = (time: string, input?: number, cache?: number, output?: number) => ({
        startedAt: `2026-10-30T${time}Z`,
        inputTokens: input,
        cacheReadTokens: cache,
        outputTokens: output,
      });

      // 写入的先后和开始的先后不一致，会话之间也交错
      await a.recordCall(call({ purpose: 'merge', ...at('13:00:00.000', 900, 0, 120) }));
      await b.recordCall(call({ purpose: 'caption', ...at('12:00:00.000', 600, 0, 80) }));
      await a.recordCall(call({ purpose: 'curate', ...at('11:00:00.000', 300, 250, 40) }));
      await a.recordCall(call(at('09:00:00.000', 100, 80, 10)));
      // 和上面那次回复同一时刻开始的摘要，在另一个会话里
      await b.recordCall(call({ purpose: 'summary', ...at('09:00:00.000', 1000, 900, 200) }));
      // 差一毫秒就是另一项
      await b.recordCall(call(at('09:00:00.001', 20, 10, 2)));
      // 失败的只报了输入；中止的照算；一个数都没有的也有一项
      await b.recordCall(call({ outcome: 'failed', ...at('10:00:00.000', 5) }));
      await a.recordCall(call({ outcome: 'aborted', ...at('10:30:00.000', 7, 3, 1) }));
      await a.recordCall(call({ outcome: 'failed', ...at('10:45:00.000') }));
      // since 那一刻开始的算，之前的不算
      await b.recordCall(call(at('08:00:00.000', 30, 20, 3)));
      await a.recordCall(call(at('07:59:59.999', 9, 9, 9)));

      const summary = await storage.callSummary(since);
      expect(summary.tokensByStart).toEqual([
        at('08:00:00.000', 30, 20, 3),
        at('09:00:00.000', 1100, 980, 210),
        at('09:00:00.001', 20, 10, 2),
        at('10:00:00.000', 5, 0, 0),
        at('10:30:00.000', 7, 3, 1),
        at('10:45:00.000', 0, 0, 0),
        at('11:00:00.000', 300, 250, 40),
        at('12:00:00.000', 600, 0, 80),
        at('13:00:00.000', 900, 0, 120),
      ]);
      const sum = (key: 'inputTokens' | 'cacheReadTokens' | 'outputTokens') =>
        summary.tokensByStart.reduce((total, totals) => total + totals[key], 0);
      expect(sum('inputTokens')).toBe(summary.inputTokens);
      expect(sum('cacheReadTokens')).toBe(summary.cacheReadTokens);
      expect(sum('outputTokens')).toBe(summary.outputTokens);
    });

    it('callSummary：回复的耗时只算正常完成的回复；首段输出只算记了的回复', async () => {
      const storage = await open();
      const a = await storage.openConversation(
        await storage.createConversation({ platform: 'telegram' }),
      );
      const b = await storage.openConversation(
        await storage.createConversation({ platform: 'cli' }),
      );
      const since = '2026-10-30T00:00:00.000Z';
      const at = (hour: number) => `2026-10-30T${String(hour).padStart(2, '0')}:00:00.000Z`;

      // 正常完成的三次，跨两个会话；中间那次没有首段输出时间
      await a.recordCall(call({ startedAt: at(1), durationMs: 1000, firstOutputMs: 300 }));
      await b.recordCall(call({ startedAt: at(2), durationMs: 4001, firstOutputMs: undefined }));
      await a.recordCall(call({ startedAt: at(3), durationMs: 2000, firstOutputMs: 600 }));
      // 失败、中止、空的回复，摘要、整理记忆，昨天的回复：耗时再长也不算
      await b.recordCall(
        call({ startedAt: at(4), outcome: 'failed', durationMs: 90_000, firstOutputMs: 1 }),
      );
      await b.recordCall(
        call({ startedAt: at(5), outcome: 'aborted', durationMs: 90_000, firstOutputMs: 1 }),
      );
      await b.recordCall(
        call({ startedAt: at(6), outcome: 'empty', durationMs: 90_000, firstOutputMs: 1 }),
      );
      await a.recordCall(
        call({
          startedAt: at(7),
          purpose: 'summary',
          replyId: undefined,
          durationMs: 90_000,
          firstOutputMs: 1,
        }),
      );
      await a.recordCall(
        call({ startedAt: at(8), purpose: 'curate', durationMs: 90_000, firstOutputMs: 1 }),
      );
      await a.recordCall(
        call({ startedAt: '2026-10-29T23:00:00.000Z', durationMs: 90_000, firstOutputMs: 1 }),
      );

      const summary = await storage.callSummary(since);
      expect(summary.replies).toBe(3);
      expect(summary.replyTiming).toEqual({
        replies: 3,
        totalMs: 7001,
        maxMs: 4001,
        firstOutputReplies: 2,
        firstOutputTotalMs: 900,
      });
    });

    it('callSummary：有回复、但都没记首段输出时间时，首段输出的次数与和是 0', async () => {
      const storage = await open();
      const store = await storage.openConversation(
        await storage.createConversation({ platform: 'cli' }),
      );
      await store.recordCall(call({ durationMs: 800, firstOutputMs: undefined }));
      // 失败的回复有首段输出时间，也不算
      await store.recordCall(call({ outcome: 'failed', firstOutputMs: 50 }));

      const summary = await storage.callSummary('2026-10-30T00:00:00.000Z');
      expect(summary.replyTiming).toEqual({
        replies: 1,
        totalMs: 800,
        maxMs: 800,
        firstOutputReplies: 0,
        firstOutputTotalMs: 0,
      });
    });

    it('callSummary：今天只有失败、中止的回复和摘要时，没有回复的耗时', async () => {
      const storage = await open();
      const store = await storage.openConversation(
        await storage.createConversation({ platform: 'cli' }),
      );
      await store.recordCall(call({ outcome: 'failed' }));
      await store.recordCall(call({ outcome: 'aborted' }));
      await store.recordCall(call({ purpose: 'summary', replyId: undefined }));
      // 昨天正常完成的回复不算
      await store.recordCall(call({ startedAt: '2026-10-29T12:00:00.000Z' }));

      const summary = await storage.callSummary('2026-10-30T00:00:00.000Z');
      expect(summary.replies).toBe(0);
      expect(summary.replyTiming).toBeUndefined();
      expect('replyTiming' in summary).toBe(false);
    });

    it('callTotals：几段时间各自的汇总，和给的先后一一对应，含开头、不含结尾；各段可以重叠，加起来等于整段', async () => {
      const storage = await open();
      const a = await storage.createConversation({ platform: 'telegram', title: '甲' });
      const b = await storage.createConversation({ platform: 'web' });
      const storeA = await storage.openConversation(a);
      const storeB = await storage.openConversation(b);
      const at = (time: string) => `2026-10-${time}:00.000Z`;
      const tokens = (inputTokens: number, cacheReadTokens: number, outputTokens: number) => ({
        inputTokens,
        cacheReadTokens,
        outputTokens,
      });
      // 28 日：0 点整开始的回复，23:59 开始的摘要
      await storeA.recordCall(call({ startedAt: at('28T00:00'), ...tokens(100, 80, 10) }));
      await storeB.recordCall(
        call({ purpose: 'summary', startedAt: at('28T23:59'), ...tokens(1000, 0, 200) }),
      );
      // 29 日没有。30 日：乙两次回复、甲一次，一次没记首段输出；失败的什么都没记到；中止的算 token
      await storeB.recordCall(
        call({ startedAt: at('30T00:00'), durationMs: 700, ...tokens(20, 10, 2) }),
      );
      await storeB.recordCall(
        call({
          startedAt: at('30T05:00'),
          durationMs: 9000,
          firstOutputMs: undefined,
          ...tokens(30, 0, 3),
        }),
      );
      await storeA.recordCall(
        call({ startedAt: at('30T06:00'), durationMs: 300, ...tokens(40, 0, 4) }),
      );
      await storeA.recordCall(
        call({
          startedAt: at('30T07:00'),
          outcome: 'failed',
          durationMs: 99_000,
          inputTokens: undefined,
          cacheReadTokens: undefined,
          outputTokens: undefined,
        }),
      );
      await storeA.recordCall(
        call({ startedAt: at('30T08:00'), outcome: 'aborted', ...tokens(5, 1, 0) }),
      );
      await storeA.recordCall(
        call({ purpose: 'merge', startedAt: at('30T09:00'), ...tokens(7, 0, 1) }),
      );

      const day = (date: number) => ({
        since: at(`${date}T00:00`),
        until: at(`${date + 1}T00:00`),
      });
      const zero = tokens(0, 0, 0);
      const none = {
        reply: zero,
        summary: zero,
        curate: zero,
        caption: zero,
        merge: zero,
        worker: zero,
        title: zero,
      };
      const [last, empty, first, whole] = await storage.callTotals([
        day(30),
        day(29),
        day(28),
        { since: at('28T00:00'), until: at('31T00:00') },
      ]);
      expect(first).toEqual({
        calls: 2,
        replies: 1,
        failedReplies: 0,
        tokensByPurpose: { ...none, reply: tokens(100, 80, 10), summary: tokens(1000, 0, 200) },
        replyTiming: {
          replies: 1,
          totalMs: 1500,
          maxMs: 1500,
          firstOutputReplies: 1,
          firstOutputTotalMs: 400,
        },
        byConversation: [
          { conversationId: a, title: '甲', replies: 1, ...tokens(100, 80, 10) },
          { conversationId: b, title: undefined, replies: 0, ...tokens(1000, 0, 200) },
        ],
      });
      expect(empty).toEqual({
        calls: 0,
        replies: 0,
        failedReplies: 0,
        tokensByPurpose: none,
        byConversation: [],
      });
      expect(last).toEqual({
        calls: 6,
        replies: 3,
        failedReplies: 1,
        tokensByPurpose: { ...none, reply: tokens(95, 11, 9), merge: tokens(7, 0, 1) },
        replyTiming: {
          replies: 3,
          totalMs: 10_000,
          maxMs: 9000,
          firstOutputReplies: 2,
          firstOutputTotalMs: 800,
        },
        byConversation: [
          { conversationId: b, title: undefined, replies: 2, ...tokens(50, 10, 5) },
          { conversationId: a, title: '甲', replies: 1, ...tokens(52, 1, 5) },
        ],
      });
      expect(whole).toMatchObject({
        calls: 8,
        replies: 4,
        failedReplies: 1,
        tokensByPurpose: { reply: tokens(195, 91, 19), summary: tokens(1000, 0, 200) },
        // 都是两次：按会话建立先后
        byConversation: [{ conversationId: a }, { conversationId: b }],
      });
      expect(await storage.callTotals([])).toEqual([]);
    });

    it('各会话的 token：六种用途、各种结果都算，加起来等于总数；只有 token 的会话也列，回复和 token 都没有的不列', async () => {
      const storage = await open();
      const titles = ['都有', '只有摘要', '只描述过图片', '没记到数的失败', '没有调用'];
      const ids: string[] = [];
      for (const title of titles) {
        ids.push(await storage.createConversation({ platform: 'telegram', title }));
      }
      const record = async (i: number, fields: Partial<ModelCall>) =>
        (await storage.openConversation(ids[i]!)).recordCall(call(fields));
      const tokens = (inputTokens?: number, cacheReadTokens?: number, outputTokens?: number) => ({
        inputTokens,
        cacheReadTokens,
        outputTokens,
      });
      await record(2, { purpose: 'caption', ...tokens(600, 0, 80) });
      await record(1, { purpose: 'summary', ...tokens(1000, 900, 200) });
      await record(0, tokens(100, 80, 10));
      await record(0, { purpose: 'curate', ...tokens(300, 250, 40) });
      await record(0, { purpose: 'merge', ...tokens(900, 0, 120) });
      // worker 记在派它的会话下，不算回复
      await record(0, { purpose: 'worker', replyId: 'w1', ...tokens(5000, 4000, 300) });
      await record(0, { outcome: 'failed', ...tokens(5) });
      await record(0, { outcome: 'aborted', ...tokens(7, 3, 1) });
      await record(3, { outcome: 'failed', ...tokens() });

      const summary = await storage.callSummary('2026-10-30T00:00:00.000Z');
      expect(summary.byConversation).toEqual([
        { conversationId: ids[0], title: '都有', replies: 1, ...tokens(6312, 4333, 471) },
        { conversationId: ids[1], title: '只有摘要', replies: 0, ...tokens(1000, 900, 200) },
        { conversationId: ids[2], title: '只描述过图片', replies: 0, ...tokens(600, 0, 80) },
      ]);
      const sum = (key: 'inputTokens' | 'cacheReadTokens' | 'outputTokens') =>
        summary.byConversation.reduce((total, own) => total + own[key], 0);
      expect(sum('inputTokens')).toBe(summary.inputTokens);
      expect(sum('cacheReadTokens')).toBe(summary.cacheReadTokens);
      expect(sum('outputTokens')).toBe(summary.outputTokens);
    });

    it('库里有不认得的用途（新版本写的，退回旧版本时）：不出错，次数和总数照算，按用途的不列，回复不受影响', async () => {
      const storage = await open();
      const store = await storage.openConversation(
        await storage.createConversation({ platform: 'cli' }),
      );
      const future = 'future' as ModelCall['purpose'];
      await store.recordCall(call({ startedAt: '2026-10-29T12:00:00.000Z', purpose: future }));
      await store.recordCall(call({ startedAt: '2026-10-30T12:00:00.000Z', purpose: future }));
      await store.recordCall(call({ startedAt: '2026-10-30T13:00:00.000Z' }));

      const since = '2026-10-30T00:00:00.000Z';
      const zero = { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 };
      const one = { inputTokens: 120, cacheReadTokens: 100, outputTokens: 30 };
      const none = {
        reply: zero,
        summary: zero,
        curate: zero,
        caption: zero,
        merge: zero,
        worker: zero,
        title: zero,
      };
      const today = await storage.callSummary(since);
      expect(today).toMatchObject({
        calls: 2,
        callsBefore: 1,
        replies: 1,
        inputTokens: 240,
        cacheReadTokens: 200,
        outputTokens: 60,
        tokensByStart: [one, one],
      });
      expect(today.tokensByPurpose).toEqual({ ...none, reply: one });
      const [before] = await storage.callTotals([
        { since: '2026-10-29T00:00:00.000Z', until: since },
      ]);
      expect(before).toEqual({
        calls: today.callsBefore,
        replies: 0,
        failedReplies: 0,
        tokensByPurpose: none,
        byConversation: [],
      });
    });

    it('firstCallAt：最早开始的那次调用，不看写入的先后、用途和结果；一次都没有时没有', async () => {
      const storage = await open();
      expect(await storage.firstCallAt()).toBeUndefined();
      const a = await storage.openConversation(
        await storage.createConversation({ platform: 'cli' }),
      );
      const b = await storage.openConversation(
        await storage.createConversation({ platform: 'cli' }),
      );
      await a.recordCall(call({ startedAt: '2026-10-30T12:00:00.000Z' }));
      await b.recordCall(
        call({ startedAt: '2026-10-29T12:00:00.000Z', purpose: 'summary', outcome: 'failed' }),
      );
      await a.recordCall(call({ startedAt: '2026-10-31T12:00:00.000Z' }));
      expect(await storage.firstCallAt()).toBe('2026-10-29T12:00:00.000Z');
    });

    it('toolCallTotals：某时刻以来各工具的调用次数与失败次数，跨会话汇总，按工具名排列', async () => {
      const storage = await open();
      expect(await storage.toolCallTotals('2026-10-30T16:00:00.000Z')).toEqual([]);

      const a = await storage.openConversation(
        await storage.createConversation({ platform: 'telegram' }),
      );
      const b = await storage.openConversation(
        await storage.createConversation({ platform: 'cli' }),
      );
      const since = '2026-10-30T16:00:00.000Z';
      const at = (startedAt: string, fields: Partial<ToolCall> = {}) =>
        toolCallRow({ startedAt, ...fields });

      // 昨天的不算（差 1 毫秒），四种结果都有
      await a.recordToolCall(at('2026-10-30T15:59:59.999Z', { tool: 'web_search' }));
      await a.recordToolCall(at('2026-10-30T10:00:00.000Z', { tool: 'fetch', outcome: 'failed' }));
      await b.recordToolCall(at('2026-10-30T12:00:00.000Z', { tool: 'zeta' }));
      // since 那一刻开始的算；写入的先后与工具名的先后不一致
      await b.recordToolCall(at(since, { tool: 'web_search', outcome: 'timeout' }));
      await a.recordToolCall(at('2026-10-30T17:00:00.000Z', { tool: 'web_search' }));
      await b.recordToolCall(at('2026-10-30T18:00:00.000Z', { tool: 'fetch' }));
      await a.recordToolCall(
        at('2026-10-30T19:00:00.000Z', {
          tool: 'fetch',
          outcome: 'aborted',
          outputChars: undefined,
        }),
      );
      await a.recordToolCall(
        at('2026-10-30T20:00:00.000Z', { tool: 'fetch', outcome: 'failed', error: 'ToolError' }),
      );
      await b.recordToolCall(at('2026-10-30T21:00:00.000Z', { tool: 'cancel_task' }));

      // 结果不是 completed 的都算失败（failed、timeout、aborted）
      expect(await storage.toolCallTotals(since)).toEqual([
        { tool: 'cancel_task', total: 1, failed: 0 },
        { tool: 'fetch', total: 3, failed: 2 },
        { tool: 'web_search', total: 2, failed: 1 },
      ]);
      // 早一点的起点把昨天的也算进来
      expect(await storage.toolCallTotals('2026-10-30T00:00:00.000Z')).toEqual([
        { tool: 'cancel_task', total: 1, failed: 0 },
        { tool: 'fetch', total: 4, failed: 3 },
        { tool: 'web_search', total: 3, failed: 1 },
        { tool: 'zeta', total: 1, failed: 0 },
      ]);
    });

    it('lastReply：结束得最晚的、正常完成的回复，结束时间是开始加耗时；没有时为 undefined', async () => {
      const storage = await open();
      expect(await storage.lastReply()).toBeUndefined();

      const a = await storage.createConversation({ platform: 'telegram', title: '甲' });
      const b = await storage.createConversation({ platform: 'cli' });
      const storeA = await storage.openConversation(a);
      const storeB = await storage.openConversation(b);
      await storeB.recordCall(
        call({ startedAt: '2026-10-30T10:00:00.000Z', durationMs: 1500, replyId: 'r-b' }),
      );
      await storeA.recordCall(
        call({ startedAt: '2026-10-30T09:00:00.000Z', durationMs: 1000, replyId: 'r-a' }),
      );
      // 更晚开始的失败、中止、摘要都不算
      await storeA.recordCall(call({ startedAt: '2026-10-30T11:00:00.000Z', outcome: 'failed' }));
      await storeA.recordCall(call({ startedAt: '2026-10-30T11:01:00.000Z', outcome: 'aborted' }));
      await storeA.recordCall(
        call({ startedAt: '2026-10-30T11:02:00.000Z', purpose: 'summary', replyId: undefined }),
      );

      expect(await storage.lastReply()).toEqual({
        conversationId: b,
        replyId: 'r-b',
        endedAt: '2026-10-30T10:00:01.500Z',
      });

      // 开始得早、结束得晚的那次算最近：与运行中按结束时间更新的口径相同
      await storeA.recordCall(
        call({ startedAt: '2026-10-30T09:59:00.000Z', durationMs: 65_000, replyId: 'r-long' }),
      );
      expect(await storage.lastReply()).toEqual({
        conversationId: a,
        replyId: 'r-long',
        endedAt: '2026-10-30T10:00:05.000Z',
      });
    });
  });

  describe('任务', () => {
    it('新建：返回带 id 的任务，进行中、到点 0 次，没有上次到点与结束时间；id 从 1 起递增', async () => {
      const storage = await open();
      const c = await storage.createConversation({ platform: 'web' });

      const first = await storage.createTask(newTask(c));
      const second = await storage.createTask(
        newTask(c, {
          action: '说说今天的天气',
          schedule: { kind: 'daily', time: '08:00' },
          nextDueAt: '2026-11-10T00:00:00.000Z',
        }),
      );

      expect(first).toStrictEqual({
        id: 1,
        ref: expect.stringMatching(/^[0-9a-f]{6}$/),
        conversationId: c,
        action: '提醒 Alice 交周报',
        schedule: { kind: 'once', at: '2026-11-10T01:00:00.000Z' },
        source: { author: alice, messageId: 'm-src', platformMessageId: '42' },
        status: 'active',
        nextDueAt: '2026-11-10T01:00:00.000Z',
        dueCount: 0,
        createdAt: '2026-11-09T13:30:00.000Z',
      });
      expect(second).toMatchObject({ id: 2, action: '说说今天的天气', status: 'active' });
    });

    it('新建：不给建立时间时取写入时间；不给下次到点时没有；来源没有平台消息 id、发言人没有 id 时也没有这两项', async () => {
      const storage = await open();
      const c = await storage.createConversation({ platform: 'web' });
      const before = new Date().toISOString();

      const task = await storage.createTask({
        conversationId: c,
        action: '提醒喝水',
        schedule: { kind: 'once', at: '2026-11-10T01:00:00.000Z' },
        source: { author: { name: '网页用户' }, messageId: 'm-web' },
      });

      expect(task.createdAt >= before && task.createdAt <= new Date().toISOString()).toBe(true);
      expect(new Date(task.createdAt).toISOString()).toBe(task.createdAt);
      expect(task.source).toStrictEqual({ author: { name: '网页用户' }, messageId: 'm-web' });
      expect(task).not.toHaveProperty('nextDueAt');
      expect(await storage.getTask(task.id)).toStrictEqual(task);
    });

    it('新建：插件建的任务（ADR-0030）记下插件名，原样往返；别的没有这一项', async () => {
      const storage = await open();
      const c = await storage.createConversation({ platform: 'web' });

      const task = await storage.createTask({
        conversationId: c,
        action: '提醒喝水',
        schedule: { kind: 'daily', time: '08:00' },
        source: { author: { name: 'helper' }, messageId: '' },
        plugin: 'helper',
        nextDueAt: '2026-11-10T00:00:00.000Z',
      });

      expect(task.plugin).toBe('helper');
      expect(task.source).toStrictEqual({ author: { name: 'helper' }, messageId: '' });
      expect(await storage.getTask(task.id)).toStrictEqual(task);
      expect(await storage.listTasks({ conversationId: c })).toStrictEqual([task]);
      expect(await storage.createTask(newTask(c))).not.toHaveProperty('plugin');
    });

    it('新建：每种时间原样往返（截止时刻、星期几、几号都在）', async () => {
      const storage = await open();
      const c = await storage.createConversation({ platform: 'web' });
      const schedules: TaskSchedule[] = [
        { kind: 'once', at: '2026-11-10T01:00:00.000Z' },
        { kind: 'daily', time: '08:00' },
        { kind: 'weekdays', time: '09:30', until: '2026-12-31T15:59:59.999Z' },
        { kind: 'weekly', weekday: 7, time: '20:00' },
        { kind: 'monthly', day: 31, time: '10:00', until: '2027-06-30T15:59:59.999Z' },
      ];

      for (const schedule of schedules) {
        const created = await storage.createTask(newTask(c, { schedule }));
        expect((await storage.getTask(created.id))?.schedule).toStrictEqual(schedule);
      }
    });

    it('新建：时间里的 at、until 也换成 toISOString 的写法，time 等其余项原样；不合法时报错，不建任务', async () => {
      const storage = await open();
      const c = await storage.createConversation({ platform: 'web' });
      const create = async (schedule: TaskSchedule) =>
        (await storage.getTask((await storage.createTask(newTask(c, { schedule }))).id))?.schedule;

      expect(await create({ kind: 'once', at: '2026-11-10T09:00:00+08:00' })).toStrictEqual({
        kind: 'once',
        at: '2026-11-10T01:00:00.000Z',
      });
      expect(
        await create({ kind: 'weekdays', time: '9:30', until: '2026-12-31T23:59:59.999+08:00' }),
      ).toStrictEqual({ kind: 'weekdays', time: '9:30', until: '2026-12-31T15:59:59.999Z' });
      expect(
        await create({ kind: 'monthly', day: 1, time: '10:00', until: '2027-01-01T00:00Z' }),
      ).toStrictEqual({
        kind: 'monthly',
        day: 1,
        time: '10:00',
        until: '2027-01-01T00:00:00.000Z',
      });
      // 不给的截止不会多出一项
      expect(await create({ kind: 'daily', time: '08:00', until: undefined })).toStrictEqual({
        kind: 'daily',
        time: '08:00',
      });

      await expect(
        storage.createTask(newTask(c, { schedule: { kind: 'once', at: '明早九点' } })),
      ).rejects.toThrow('不是合法的时间');
      await expect(
        storage.createTask(
          newTask(c, { schedule: { kind: 'weekly', weekday: 1, time: '09:00', until: 'x' } }),
        ),
      ).rejects.toThrow('不是合法的时间');
      expect(await storage.listTasks()).toHaveLength(4);
    });

    it('新建：会话不存在时报错，不建任务', async () => {
      const storage = await open();

      await expect(storage.createTask(newTask('nope'))).rejects.toThrow('会话 nope 不存在');
      expect(await storage.listTasks()).toEqual([]);
    });

    it('时间换成 toISOString 的写法再存：带时区偏移、没有毫秒的都能比较；不合法的时间报错', async () => {
      const storage = await open();
      const c = await storage.createConversation({ platform: 'web' });

      const task = await storage.createTask(
        newTask(c, { nextDueAt: '2026-11-10T09:00:00+08:00', createdAt: '2026-11-09T13:30:00Z' }),
      );
      expect(task).toMatchObject({
        nextDueAt: '2026-11-10T01:00:00.000Z',
        createdAt: '2026-11-09T13:30:00.000Z',
      });
      expect(await storage.updateTask(task.id, { lastDueAt: '2026-11-10T01:00Z' })).toMatchObject({
        lastDueAt: '2026-11-10T01:00:00.000Z',
      });
      expect(await storage.dueTasks('2026-11-10T09:00:00+08:00')).toHaveLength(1);
      expect(await storage.dueTasks('2026-11-10T08:59:59+08:00')).toEqual([]);

      await expect(storage.createTask(newTask(c, { nextDueAt: '明天' }))).rejects.toThrow(
        '不是合法的时间',
      );
      await expect(storage.updateTask(task.id, { endedAt: 'x' })).rejects.toThrow('不是合法的时间');
      expect(await storage.listTasks()).toHaveLength(1);
    });

    it('按 id 取：没有时为 undefined；取回的是副本，改动不影响存储', async () => {
      const storage = await open();
      const c = await storage.createConversation({ platform: 'web' });
      const created = await storage.createTask(newTask(c));

      const got = await storage.getTask(created.id);
      expect(got).toStrictEqual(created);
      got!.status = 'done';
      (got!.source.author as { name: string }).name = '改过';
      created.action = '改过';

      expect(await storage.getTask(created.id)).toStrictEqual({
        ...created,
        action: '提醒 Alice 交周报',
      });
      expect(await storage.getTask(99)).toBeUndefined();
    });

    it('列出：按建立先后；可以按会话、按状态筛选，两个条件一起用', async () => {
      const storage = await open();
      const a = await storage.createConversation({ platform: 'web' });
      const b = await storage.createConversation({ platform: 'web' });
      const t1 = await storage.createTask(newTask(a));
      const t2 = await storage.createTask(newTask(b));
      const t3 = await storage.updateTask((await storage.createTask(newTask(a))).id, {
        status: 'cancelled',
        nextDueAt: null,
        endedAt: '2026-11-09T14:00:00.000Z',
      });
      const t4 = await storage.updateTask((await storage.createTask(newTask(a))).id, {
        status: 'done',
        nextDueAt: null,
        endedAt: '2026-11-10T01:00:00.000Z',
      });

      expect(await storage.listTasks()).toStrictEqual([t1, t2, t3, t4]);
      expect(await storage.listTasks({ conversationId: a })).toStrictEqual([t1, t3, t4]);
      expect(await storage.listTasks({ status: 'active' })).toStrictEqual([t1, t2]);
      expect(await storage.listTasks({ conversationId: a, status: 'active' })).toStrictEqual([t1]);
      expect(await storage.listTasks({ conversationId: b, status: 'done' })).toEqual([]);
      expect(await storage.listTasks({ conversationId: 'nope' })).toEqual([]);
    });

    it('结束时间的筛选：已结束的只要这个时刻（含）以后结束的，进行中的不受影响', async () => {
      const storage = await open();
      const c = await storage.createConversation({ platform: 'web' });
      const active = await storage.createTask(newTask(c));
      const end = async (status: 'done' | 'cancelled', endedAt: string) =>
        storage.updateTask((await storage.createTask(newTask(c))).id, {
          status,
          nextDueAt: null,
          endedAt,
        });
      await end('cancelled', '2026-09-30T23:59:59.999Z');
      const recent = await end('done', '2026-10-10T00:00:00.000Z');
      const latest = await end('cancelled', '2026-11-09T00:00:00.000Z');

      expect(await storage.listTasks({ endedSince: '2026-10-10T00:00:00.000Z' })).toStrictEqual([
        active,
        recent,
        latest,
      ]);
      // 同一时刻的别种写法
      expect(await storage.listTasks({ endedSince: '2026-10-10T08:00:00+08:00' })).toHaveLength(3);
      expect(
        await storage.listTasks({ endedSince: '2026-10-10T00:00:00.001Z', status: 'done' }),
      ).toEqual([]);
      expect(
        await storage.listTasks({ endedSince: '2027-01-01T00:00:00.000Z', conversationId: c }),
      ).toStrictEqual([active]);
    });

    it('修改：只改给出的项，null 清掉；返回改过的任务，再取也一样；什么都不给时原样返回', async () => {
      const storage = await open();
      const c = await storage.createConversation({ platform: 'web' });
      const daily = await storage.createTask(
        newTask(c, {
          schedule: { kind: 'daily', time: '09:00' },
          source: { author: bob, messageId: 'm-bob' },
        }),
      );
      const other = await storage.createTask(newTask(c));

      const fired = await storage.updateTask(daily.id, {
        lastDueAt: '2026-11-10T01:00:00.000Z',
        nextDueAt: '2026-11-11T01:00:00.000Z',
        dueCount: 1,
      });
      expect(fired).toStrictEqual({
        ...daily,
        lastDueAt: '2026-11-10T01:00:00.000Z',
        nextDueAt: '2026-11-11T01:00:00.000Z',
        dueCount: 1,
      });
      expect(await storage.getTask(daily.id)).toStrictEqual(fired);

      const withoutNext: Task = { ...fired };
      delete withoutNext.nextDueAt;
      const ended = await storage.updateTask(daily.id, {
        status: 'done',
        nextDueAt: null,
        endedAt: '2026-11-11T01:00:00.000Z',
      });
      expect(ended).toStrictEqual({
        ...withoutNext,
        status: 'done',
        endedAt: '2026-11-11T01:00:00.000Z',
      });
      expect(await storage.updateTask(daily.id, {})).toStrictEqual(ended);
      // 没给的项（含显式的 undefined）不动
      expect(await storage.updateTask(daily.id, { status: undefined })).toStrictEqual(ended);
      expect(await storage.getTask(other.id)).toStrictEqual(other);
    });

    it('修改：换「做什么」和整个时间，时间照新建时的写法存；一次性和周期的能互换，别的项不动；再取、列出、到点的也是新的', async () => {
      const storage = await open();
      const c = await storage.createConversation({ platform: 'web' });
      const created = await storage.createTask(newTask(c));
      const other = await storage.createTask(newTask(c));
      const fired = await storage.updateTask(created.id, { dueCount: 2 });

      const daily = await storage.updateTask(created.id, {
        action: '提醒 Alice 喝水',
        schedule: { kind: 'daily', time: '08:00', until: '2026-12-31T23:59:59.999+08:00' },
        nextDueAt: '2026-11-11T08:00:00+08:00',
      });
      expect(daily).toStrictEqual({
        ...fired,
        action: '提醒 Alice 喝水',
        schedule: { kind: 'daily', time: '08:00', until: '2026-12-31T15:59:59.999Z' },
        nextDueAt: '2026-11-11T00:00:00.000Z',
      });
      expect(await storage.getTask(created.id)).toStrictEqual(daily);

      // 只换时间：做什么、到点次数、来源都不动
      const once = await storage.updateTask(created.id, {
        schedule: { kind: 'once', at: '2026-11-09T21:00:00-04:00' },
        nextDueAt: '2026-11-10T01:00:00.000Z',
      });
      expect(once).toStrictEqual({
        ...daily,
        schedule: { kind: 'once', at: '2026-11-10T01:00:00.000Z' },
        nextDueAt: '2026-11-10T01:00:00.000Z',
      });
      // 只换做什么
      const renamed = await storage.updateTask(created.id, { action: '提醒 Bob 交周报' });
      expect(renamed).toStrictEqual({ ...once, action: '提醒 Bob 交周报' });

      expect(await storage.listTasks({ conversationId: c })).toStrictEqual([renamed, other]);
      expect(await storage.dueTasks('2026-11-10T01:00:00.000Z')).toStrictEqual([renamed, other]);
      // 时刻不合法：报错，什么都不改
      await expect(
        storage.updateTask(created.id, {
          action: '不该改',
          schedule: { kind: 'once', at: '明天' },
        }),
      ).rejects.toThrow('不是合法的时间');
      expect(await storage.getTask(created.id)).toStrictEqual(renamed);
      expect(await storage.getTask(other.id)).toStrictEqual(other);
    });

    it('监听任务：描述跟着 schedule 原样存取，核心不解读；没有下次到点，不算进到点的和最早的下次到点；能改描述、记到点', async () => {
      const storage = await open();
      const c = await storage.createConversation({ platform: 'web' });
      const monitor = {
        service: 'qweather',
        endpoint: 'weather_alert',
        params: { latitude: 31.23, localTime: true },
        where: { all: [{ field: 'color.code', op: 'in', value: ['red'] }] },
        anything: { nested: [1, '2'] },
      };
      const timed = await storage.createTask(newTask(c));
      const watching = await storage.createTask(
        newTask(c, { schedule: { kind: 'monitor', monitor }, nextDueAt: undefined }),
      );

      expect(watching).toMatchObject({ schedule: { kind: 'monitor', monitor }, status: 'active' });
      expect(watching).not.toHaveProperty('nextDueAt');
      expect(await storage.getTask(watching.id)).toStrictEqual(watching);
      expect(await storage.listTasks({ status: 'active' })).toStrictEqual([timed, watching]);
      expect(await storage.dueTasks('2030-01-01T00:00:00.000Z')).toStrictEqual([timed]);
      expect(await storage.nextDueAt()).toBe(timed.nextDueAt);

      const changed = await storage.updateTask(watching.id, {
        schedule: { kind: 'monitor', monitor: { ...monitor, interval_minutes: 10 } },
        lastDueAt: '2026-11-10T02:00:00.000Z',
        dueCount: 1,
      });
      expect(changed).toStrictEqual({
        ...watching,
        schedule: { kind: 'monitor', monitor: { ...monitor, interval_minutes: 10 } },
        lastDueAt: '2026-11-10T02:00:00.000Z',
        dueCount: 1,
      });
      expect(await storage.getTask(watching.id)).toStrictEqual(changed);
    });

    it('修改：没有这个任务时报错', async () => {
      const storage = await open();

      await expect(storage.updateTask(7, { status: 'cancelled' })).rejects.toThrow('任务 7 不存在');
      await expect(storage.updateTask(7, {})).rejects.toThrow('任务 7 不存在');
    });

    it('取要到点的：进行中、下次到点不晚于给定时刻（含）的，按下次到点先后，同一时刻按建立先后', async () => {
      const storage = await open();
      const a = await storage.createConversation({ platform: 'web' });
      const b = await storage.createConversation({ platform: 'web' });
      const nine = await storage.createTask(newTask(a, { nextDueAt: '2026-11-10T01:00:00.000Z' }));
      const eight = await storage.createTask(newTask(b, { nextDueAt: '2026-11-10T00:00:00.000Z' }));
      const alsoNine = await storage.createTask(
        newTask(b, { nextDueAt: '2026-11-10T01:00:00.000Z' }),
      );
      await storage.createTask(newTask(a, { nextDueAt: '2026-11-10T02:00:00.000Z' }));
      // 已结束却留着下次到点的、没有下次到点的：都不算
      await storage.updateTask(
        (await storage.createTask(newTask(a, { nextDueAt: '2026-11-09T23:00:00.000Z' }))).id,
        { status: 'cancelled', endedAt: '2026-11-09T22:00:00.000Z' },
      );
      await storage.createTask(newTask(a, { nextDueAt: undefined }));

      expect(await storage.dueTasks('2026-11-10T01:00:00.000Z')).toStrictEqual([
        eight,
        nine,
        alsoNine,
      ]);
      expect(await storage.dueTasks('2026-11-10T00:59:59.999Z')).toStrictEqual([eight]);
      expect(await storage.dueTasks('2026-11-09T00:00:00.000Z')).toEqual([]);
    });

    it('最近的到点：进行中任务里最早的下次到点；没有时为 undefined；结束了的不算', async () => {
      const storage = await open();
      const c = await storage.createConversation({ platform: 'web' });
      expect(await storage.nextDueAt()).toBeUndefined();

      await storage.createTask(newTask(c, { nextDueAt: undefined }));
      expect(await storage.nextDueAt()).toBeUndefined();

      const nine = await storage.createTask(newTask(c, { nextDueAt: '2026-11-10T01:00:00.000Z' }));
      const eight = await storage.createTask(newTask(c, { nextDueAt: '2026-11-10T00:00:00.000Z' }));
      expect(await storage.nextDueAt()).toBe('2026-11-10T00:00:00.000Z');

      // 取消时留着下次到点也不算
      await storage.updateTask(eight.id, { status: 'cancelled' });
      expect(await storage.nextDueAt()).toBe('2026-11-10T01:00:00.000Z');
      await storage.updateTask(nine.id, { nextDueAt: '2026-11-10T00:30:00.000Z' });
      expect(await storage.nextDueAt()).toBe('2026-11-10T00:30:00.000Z');
    });

    it('编号：新建的任务有编号（6 位小写十六进制）、没有旧编号；编号互不相同；按编号取得到，取回的是副本；修改不动编号', async () => {
      const storage = await open();
      const c = await storage.createConversation({ platform: 'web' });
      const created: Task[] = [];
      for (let i = 0; i < 30; i++) created.push(await storage.createTask(newTask(c)));

      for (const task of created) {
        expect(task.ref).toMatch(refPattern);
        expect(task).not.toHaveProperty('oldRef');
        expect(await storage.getTaskByRef(task.ref)).toStrictEqual(task);
      }
      const refs = new Set(created.map((task) => task.ref));
      expect(refs.size).toBe(30);
      const absent = ['000000', '111111', '222222'].find((ref) => !refs.has(ref))!;
      expect(await storage.getTaskByRef(absent)).toBeUndefined();

      const first = created[0]!;
      const got = await storage.getTaskByRef(first.ref);
      got!.action = '改过';
      expect(await storage.getTaskByRef(first.ref)).toStrictEqual(first);

      // 结束了的任务也按编号取得到，编号不跟着修改变
      const ended = await storage.updateTask(first.id, {
        action: '提醒 Bob 交周报',
        status: 'done',
        nextDueAt: null,
        endedAt: '2026-11-10T01:00:00.000Z',
      });
      expect(ended.ref).toBe(first.ref);
      expect(await storage.getTaskByRef(first.ref)).toStrictEqual(ended);
      expect(await storage.getTask(first.id)).toStrictEqual(ended);
    });

    it('编号：撞上已有的编号时重新生成；一直撞上时报错，不建任务', async () => {
      let calls = 0;
      const sequence = ['aaaaaa', 'aaaaaa', 'bbbbbb'];
      const storage = await open({ newRef: () => sequence[calls++] ?? 'bbbbbb' });
      const c = await storage.createConversation({ platform: 'web' });

      expect((await storage.createTask(newTask(c))).ref).toBe('aaaaaa');
      expect((await storage.createTask(newTask(c))).ref).toBe('bbbbbb');
      await expect(storage.createTask(newTask(c))).rejects.toThrow('生成编号失败');
      expect((await storage.listTasks()).map((task) => task.ref)).toEqual(['aaaaaa', 'bbbbbb']);
    });
  });

  describe('记忆', () => {
    it('新增：存储生成编号，返回新增的那一条；新增和最后改动的时间相同，是谁写的和谁最后改的相同', async () => {
      const storage = await open({ newRef: refsFrom('a3f9c2') });
      const c = await storage.createConversation({
        platform: 'telegram',
        platformConversationId: '-1',
      });

      const added = await storage.addMemory({
        conversationId: c,
        content: '小明（uid 42）希望被称为「明哥」',
        by: 'assistant',
        at: at(9),
      });

      expect(added).toStrictEqual({
        ref: 'a3f9c2',
        content: '小明（uid 42）希望被称为「明哥」',
        createdAt: at(9),
        updatedAt: at(9),
        createdBy: 'assistant',
        updatedBy: 'assistant',
      } satisfies Memory);
      expect(await storage.listMemories(c)).toStrictEqual([added]);
    });

    it('新增：不给时间时取写入时间；随机的编号是 6 位小写十六进制，会话之内互不相同', async () => {
      const storage = await open();
      const c = await storage.createConversation({ platform: 'web' });
      const before = new Date().toISOString();

      const added = await storage.addMemory({ conversationId: c, content: '一', by: 'panel' });

      expect(added.createdAt >= before && added.createdAt <= new Date().toISOString()).toBe(true);
      expect(new Date(added.createdAt).toISOString()).toBe(added.createdAt);
      expect(added).toMatchObject({
        updatedAt: added.createdAt,
        createdBy: 'panel',
        updatedBy: 'panel',
      });
      const refs = [added.ref];
      for (let i = 0; i < 29; i++) {
        refs.push(
          (await storage.addMemory({ conversationId: c, content: `${i}`, by: 'panel' })).ref,
        );
      }
      for (const ref of refs) expect(ref).toMatch(refPattern);
      expect(new Set(refs).size).toBe(30);
    });

    it('新增：一直撞上已有的编号时报错，不新增', async () => {
      const storage = await open({ newRef: () => 'aaaaaa' });
      const c = await storage.createConversation({ platform: 'web' });
      await storage.addMemory({ conversationId: c, content: '一', by: 'panel' });

      await expect(
        storage.addMemory({ conversationId: c, content: '二', by: 'panel' }),
      ).rejects.toThrow('生成编号失败');
      expect(await storage.countMemories(c)).toBe(1);
    });

    it('列出：按新增的先后，同一时刻按写入的先后；计数；没有记忆时为空', async () => {
      const storage = await open();
      const c = await storage.createConversation({ platform: 'web' });
      const late = await storage.addMemory({
        conversationId: c,
        content: '十点',
        by: 'assistant',
        at: at(10),
      });
      const early = await storage.addMemory({
        conversationId: c,
        content: '九点',
        by: 'panel',
        at: at(9),
      });
      // 同一时刻的别种写法
      const alsoLate = await storage.addMemory({
        conversationId: c,
        content: '也是十点',
        by: 'assistant',
        at: '2026-12-01T18:00:00+08:00',
      });

      expect(await storage.listMemories(c)).toStrictEqual([early, late, alsoLate]);
      expect(await storage.countMemories(c)).toBe(3);
      const empty = await storage.createConversation({ platform: 'cli' });
      expect(await storage.listMemories(empty)).toEqual([]);
      expect(await storage.countMemories(empty)).toBe(0);
    });

    it('两个会话互不相通：编号可以相同，列出、计数、更新、删除、清空只看自己的', async () => {
      const storage = await open({ newRef: refsFrom('aaaaaa', 'aaaaaa', 'bbbbbb') });
      const a = await storage.createConversation({ platform: 'web' });
      const b = await storage.createConversation({ platform: 'web' });
      const inA = await storage.addMemory({
        conversationId: a,
        content: 'A',
        by: 'panel',
        at: at(9),
      });
      const inB = await storage.addMemory({
        conversationId: b,
        content: 'B',
        by: 'panel',
        at: at(9),
      });
      const onlyB = await storage.addMemory({
        conversationId: b,
        content: 'B2',
        by: 'panel',
        at: at(9),
      });

      expect([inA.ref, inB.ref]).toEqual(['aaaaaa', 'aaaaaa']);
      expect(await storage.listMemories(a)).toStrictEqual([inA]);
      expect(await storage.countMemories(b)).toBe(2);

      const updated = await storage.updateMemory({
        conversationId: a,
        ref: 'aaaaaa',
        content: 'A 改过',
        by: 'assistant',
        backup: true,
        at: at(10),
      });
      expect(await storage.listMemories(a)).toStrictEqual([updated]);
      expect(await storage.listMemories(b)).toStrictEqual([inB, onlyB]);
      expect(
        await storage.updateMemory({ conversationId: a, ref: 'bbbbbb', content: 'x', by: 'panel' }),
      ).toBeUndefined();
      expect(
        await storage.deleteMemories({ conversationId: a, by: 'assistant', refs: ['bbbbbb'] }),
      ).toStrictEqual({
        missing: ['bbbbbb'],
      });
      expect(await storage.listMemoryBackups(b)).toEqual([]);

      expect(
        await storage.deleteMemories({ conversationId: b, by: 'assistant', refs: ['aaaaaa'] }),
      ).toStrictEqual({
        deleted: [inB],
      });
      expect(await storage.listMemories(a)).toStrictEqual([updated]);
      expect(await storage.clearMemories(b)).toStrictEqual([onlyB]);
      expect(await storage.listMemories(a)).toStrictEqual([updated]);
    });

    it('更新：内容整条替换，改动的时间和谁最后改的跟着变，新增的时间和是谁写的不变；没有这一条时为 undefined，什么都不改', async () => {
      const storage = await open({ newRef: refsFrom('aaaaaa', 'bbbbbb') });
      const c = await storage.createConversation({ platform: 'web' });
      const memory = await storage.addMemory({
        conversationId: c,
        content: '回答短一点',
        by: 'panel',
        at: at(9),
      });
      const other = await storage.addMemory({
        conversationId: c,
        content: '另一条',
        by: 'assistant',
        at: at(9),
      });

      const updated = await storage.updateMemory({
        conversationId: c,
        ref: 'aaaaaa',
        content: '回答尽量简短，不超过三句',
        by: 'assistant',
        at: at(10),
      });

      expect(updated).toStrictEqual({
        ...memory,
        content: '回答尽量简短，不超过三句',
        updatedAt: at(10),
        updatedBy: 'assistant',
      });
      expect(await storage.listMemories(c)).toStrictEqual([updated, other]);

      expect(
        await storage.updateMemory({
          conversationId: c,
          ref: 'cccccc',
          content: '不该写进去',
          by: 'assistant',
          backup: true,
          at: at(11),
        }),
      ).toBeUndefined();
      expect(await storage.listMemories(c)).toStrictEqual([updated, other]);
      // 没打开留底：不记
      expect(await storage.listMemoryBackups(c)).toEqual([]);
    });

    it('删除：返回被删的几条（按记忆的先后），重复的编号算一个；有不存在的编号时什么都不删，告诉是哪几个', async () => {
      const storage = await open({ newRef: refsFrom('aaaaaa', 'bbbbbb', 'cccccc') });
      const c = await storage.createConversation({ platform: 'web' });
      const a = await storage.addMemory({
        conversationId: c,
        content: '一',
        by: 'panel',
        at: at(9),
      });
      const b = await storage.addMemory({
        conversationId: c,
        content: '二',
        by: 'panel',
        at: at(10),
      });
      const third = await storage.addMemory({
        conversationId: c,
        content: '三',
        by: 'assistant',
        at: at(11),
      });

      expect(
        await storage.deleteMemories({
          conversationId: c,
          by: 'assistant',
          refs: ['cccccc', 'aaaaaa', 'cccccc'],
        }),
      ).toStrictEqual({ deleted: [a, third] });
      expect(await storage.listMemories(c)).toStrictEqual([b]);

      // 全有或全无：bbbbbb 在，也不删
      expect(
        await storage.deleteMemories({
          conversationId: c,
          by: 'assistant',
          refs: ['bbbbbb', 'dddddd', 'aaaaaa', 'dddddd'],
          backup: true,
        }),
      ).toStrictEqual({ missing: ['dddddd', 'aaaaaa'] });
      expect(await storage.listMemories(c)).toStrictEqual([b]);
      expect(await storage.listMemoryBackups(c)).toEqual([]);

      expect(
        await storage.deleteMemories({ conversationId: c, by: 'assistant', refs: [] }),
      ).toStrictEqual({
        deleted: [],
      });
      expect(await storage.listMemories(c)).toStrictEqual([b]);
    });

    it('清空：返回被删的全部（按记忆的先后），之后没有记忆；没有记忆时清空得到空的', async () => {
      const storage = await open();
      const c = await storage.createConversation({ platform: 'web' });
      const late = await storage.addMemory({
        conversationId: c,
        content: '二',
        by: 'panel',
        at: at(10),
      });
      const early = await storage.addMemory({
        conversationId: c,
        content: '一',
        by: 'assistant',
        at: at(9),
      });

      expect(await storage.clearMemories(c)).toStrictEqual([early, late]);
      expect(await storage.listMemories(c)).toEqual([]);
      expect(await storage.countMemories(c)).toBe(0);
      expect(await storage.clearMemories(c)).toEqual([]);
    });

    it('原样放回：编号、内容、时间、是谁写的、谁最后改的都照原样；编号已被占用的那一条放不回去，其余照常放回；不留底', async () => {
      const storage = await open({ newRef: refsFrom('aaaaaa', 'bbbbbb', 'cccccc', 'aaaaaa') });
      const c = await storage.createConversation({ platform: 'web' });
      const a = await storage.addMemory({
        conversationId: c,
        content: '一',
        by: 'panel',
        at: at(9),
      });
      await storage.addMemory({ conversationId: c, content: '二', by: 'assistant', at: at(10) });
      const b = (await storage.updateMemory({
        conversationId: c,
        ref: 'bbbbbb',
        content: '二（改过）',
        by: 'panel',
        at: at(11),
      }))!;
      const third = await storage.addMemory({
        conversationId: c,
        content: '三',
        by: 'assistant',
        at: at(12),
      });

      // 撤销删除
      const result = await storage.deleteMemories({
        conversationId: c,
        by: 'assistant',
        refs: ['aaaaaa', 'bbbbbb'],
      });
      expect(result).toStrictEqual({ deleted: [a, b] });
      const { deleted } = result as { deleted: Memory[] };
      expect(await storage.putBackMemories(c, deleted)).toStrictEqual({
        restored: [a, b],
        taken: [],
      });
      expect(await storage.listMemories(c)).toStrictEqual([a, b, third]);

      // 撤销清空：清空以后新增的那一条正好拿到了 aaaaaa，那一条放不回去
      const cleared = await storage.clearMemories(c);
      const newer = await storage.addMemory({
        conversationId: c,
        content: '清空以后新增的',
        by: 'assistant',
        at: at(13),
      });
      expect(newer.ref).toBe('aaaaaa');
      expect(await storage.putBackMemories(c, cleared)).toStrictEqual({
        restored: [b, third],
        taken: ['aaaaaa'],
      });
      expect(await storage.listMemories(c)).toStrictEqual([b, third, newer]);
      expect(await storage.listMemoryBackups(c)).toEqual([]);
    });

    it('读出的都是副本：改动拿到的记忆、给进去的记忆不影响存储', async () => {
      const storage = await open({ newRef: refsFrom('aaaaaa', 'bbbbbb') });
      const c = await storage.createConversation({ platform: 'web' });
      const added = await storage.addMemory({
        conversationId: c,
        content: '原文',
        by: 'panel',
        at: at(9),
      });
      const kept = { ...added };
      added.content = '改过';
      const [listed] = await storage.listMemories(c);
      listed!.content = '改过';
      expect(await storage.listMemories(c)).toStrictEqual([kept]);

      await storage.updateMemory({
        conversationId: c,
        ref: 'aaaaaa',
        content: '新的',
        by: 'assistant',
        backup: true,
        at: at(10),
      });
      const [backup] = await storage.listMemoryBackups(c);
      backup!.memory.content = '改过';
      expect((await storage.listMemoryBackups(c))[0]!.memory).toStrictEqual(kept);

      const { deleted } = (await storage.deleteMemories({
        conversationId: c,
        by: 'assistant',
        refs: ['aaaaaa'],
      })) as {
        deleted: Memory[];
      };
      const given = deleted.map((memory) => ({ ...memory }));
      await storage.putBackMemories(c, given);
      given[0]!.content = '改过';
      expect((await storage.listMemories(c))[0]!.content).toBe('新的');
    });

    it('会话不存在时都报错', async () => {
      const storage = await open();
      const memory: Memory = {
        ref: 'aaaaaa',
        content: '一',
        createdAt: at(9),
        updatedAt: at(9),
        createdBy: 'panel',
        updatedBy: 'panel',
      };

      const calls: Array<Promise<unknown>> = [
        storage.listMemories('nope'),
        storage.countMemories('nope'),
        storage.addMemory({ conversationId: 'nope', content: '一', by: 'panel' }),
        storage.updateMemory({ conversationId: 'nope', ref: 'aaaaaa', content: '一', by: 'panel' }),
        storage.deleteMemories({ conversationId: 'nope', by: 'assistant', refs: ['aaaaaa'] }),
        storage.clearMemories('nope'),
        storage.putBackMemories('nope', [memory]),
        storage.listMemoryBackups('nope'),
        storage.restoreMemoryBackup('nope', 1),
      ];
      for (const call of calls) await expect(call).rejects.toThrow('会话 nope 不存在');
    });

    it('时间写法不一的输入（没有毫秒、带时区偏移）存下后是同一种写法；不合法的时间报错，什么都不改', async () => {
      const storage = await open({ newRef: refsFrom('aaaaaa', 'bbbbbb') });
      const c = await storage.createConversation({ platform: 'web' });

      const added = await storage.addMemory({
        conversationId: c,
        content: '一',
        by: 'panel',
        at: '2026-12-01T17:00:00+08:00',
      });
      expect(added).toMatchObject({ createdAt: at(9), updatedAt: at(9) });
      const updated = await storage.updateMemory({
        conversationId: c,
        ref: 'aaaaaa',
        content: '一（改过）',
        by: 'assistant',
        backup: true,
        at: '2026-12-01T10:00Z',
      });
      expect(updated).toMatchObject({ createdAt: at(9), updatedAt: at(10) });
      await storage.addMemory({ conversationId: c, content: '二', by: 'panel', at: at(9) });
      await storage.deleteMemories({
        conversationId: c,
        by: 'assistant',
        refs: ['bbbbbb'],
        backup: true,
        at: '2026-12-01T11:00:00-00:00',
      });
      expect((await storage.listMemoryBackups(c)).map((backup) => backup.changedAt)).toEqual([
        at(11),
        at(10),
      ]);
      expect(
        await storage.listMemoryBackups(c, { since: '2026-12-01T18:30:00+08:00' }),
      ).toHaveLength(1);

      const putBack = await storage.putBackMemories(c, [
        {
          ref: 'cccccc',
          content: '三',
          createdAt: '2026-12-01T08:00:00+00:00',
          updatedAt: '2026-12-01T16:30+08:00',
          createdBy: 'panel',
          updatedBy: 'assistant',
        },
      ]);
      expect(putBack.restored).toStrictEqual([
        {
          ref: 'cccccc',
          content: '三',
          createdAt: at(8),
          updatedAt: '2026-12-01T08:30:00.000Z',
          createdBy: 'panel',
          updatedBy: 'assistant',
        },
      ]);
      const memories = await storage.listMemories(c);
      expect(memories.map((memory) => memory.createdAt)).toEqual([at(8), at(9)]);

      // 不合法的时间：报错，什么都不改
      const before = {
        memories: await storage.listMemories(c),
        backups: await storage.listMemoryBackups(c),
      };
      await expect(
        storage.addMemory({ conversationId: c, content: 'x', by: 'panel', at: '明天' }),
      ).rejects.toThrow('不是合法的时间');
      await expect(
        storage.updateMemory({
          conversationId: c,
          ref: 'aaaaaa',
          content: 'x',
          by: 'panel',
          backup: true,
          at: 'x',
        }),
      ).rejects.toThrow('不是合法的时间');
      await expect(
        storage.deleteMemories({
          conversationId: c,
          by: 'assistant',
          refs: ['aaaaaa'],
          backup: true,
          at: 'x',
        }),
      ).rejects.toThrow('不是合法的时间');
      await expect(
        storage.putBackMemories(c, [
          { ...added, ref: 'dddddd' },
          { ...added, ref: 'eeeeee', updatedAt: 'x' },
        ]),
      ).rejects.toThrow('不是合法的时间');
      await expect(storage.listMemoryBackups(c, { since: 'x' })).rejects.toThrow('不是合法的时间');
      await expect(storage.pruneMemoryBackups('x')).rejects.toThrow('不是合法的时间');
      expect({
        memories: await storage.listMemories(c),
        backups: await storage.listMemoryBackups(c),
      }).toStrictEqual(before);
    });
  });

  describe('留底', () => {
    it('打开留底时，更新、删除各记一条动之前的样子，时间是动的时间；没打开时不记', async () => {
      const storage = await open({ newRef: refsFrom('aaaaaa', 'bbbbbb', 'cccccc') });
      const c = await storage.createConversation({ platform: 'web' });
      const a = await storage.addMemory({
        conversationId: c,
        content: '小明喜欢猫',
        by: 'panel',
        at: at(9),
      });
      const b = await storage.addMemory({
        conversationId: c,
        content: '周五读书',
        by: 'assistant',
        at: at(9),
      });
      const third = await storage.addMemory({
        conversationId: c,
        content: '第三条',
        by: 'assistant',
        at: at(9),
      });

      await storage.updateMemory({
        conversationId: c,
        ref: 'aaaaaa',
        content: '小明喜欢狗',
        by: 'assistant',
        backup: true,
        at: at(10),
      });
      // 整理（ADR-0026）删的：留底记下是整理动的
      await storage.deleteMemories({
        conversationId: c,
        by: 'curate',
        refs: ['bbbbbb', 'cccccc'],
        backup: true,
        at: at(11),
      });
      // 没打开留底：不记
      await storage.updateMemory({
        conversationId: c,
        ref: 'aaaaaa',
        content: '小明喜欢鸟',
        by: 'panel',
        at: at(12),
      });
      await storage.deleteMemories({
        conversationId: c,
        by: 'assistant',
        refs: ['aaaaaa'],
        at: at(13),
      });

      expect(await storage.listMemoryBackups(c)).toStrictEqual([
        { id: 3, kind: 'delete', changedAt: at(11), changedBy: 'curate', memory: third },
        { id: 2, kind: 'delete', changedAt: at(11), changedBy: 'curate', memory: b },
        { id: 1, kind: 'update', changedAt: at(10), changedBy: 'assistant', memory: a },
      ]);
    });

    it('新增、清空、原样放回都不记留底；清空不动已有的留底', async () => {
      const storage = await open();
      const c = await storage.createConversation({ platform: 'web' });
      const a = await storage.addMemory({
        conversationId: c,
        content: '一',
        by: 'assistant',
        at: at(9),
      });
      await storage.addMemory({ conversationId: c, content: '二', by: 'assistant', at: at(9) });
      await storage.updateMemory({
        conversationId: c,
        ref: a.ref,
        content: '一（改过）',
        by: 'assistant',
        backup: true,
        at: at(10),
      });
      const backups = await storage.listMemoryBackups(c);
      expect(backups).toHaveLength(1);

      const cleared = await storage.clearMemories(c);
      expect(await storage.listMemoryBackups(c)).toStrictEqual(backups);
      await storage.putBackMemories(c, cleared);
      await storage.addMemory({ conversationId: c, content: '三', by: 'assistant', at: at(11) });
      expect(await storage.listMemoryBackups(c)).toStrictEqual(backups);
    });

    it('列出：由新到旧，同一时刻后写的在前；给了时刻只要不早于它的；会话之间互不相通', async () => {
      const storage = await open();
      const c = await storage.createConversation({ platform: 'web' });
      const d = await storage.createConversation({ platform: 'web' });
      const memory = await storage.addMemory({
        conversationId: c,
        content: '0',
        by: 'panel',
        at: at(8),
      });
      const update = (content: string, hour: number) =>
        storage.updateMemory({
          conversationId: c,
          ref: memory.ref,
          content,
          by: 'assistant',
          backup: true,
          at: at(hour),
        });
      await update('1', 9);
      await update('2', 11);
      await update('3', 11);
      await update('4', 10);
      const inD = await storage.addMemory({
        conversationId: d,
        content: 'd',
        by: 'panel',
        at: at(8),
      });
      await storage.deleteMemories({
        conversationId: d,
        by: 'assistant',
        refs: [inD.ref],
        backup: true,
        at: at(12),
      });

      const summary = (backups: Awaited<ReturnType<Storage['listMemoryBackups']>>) =>
        backups.map((backup) => [backup.changedAt, backup.memory.content]);
      // 留底里记的是动之前的内容
      expect(summary(await storage.listMemoryBackups(c))).toEqual([
        [at(11), '2'],
        [at(11), '1'],
        [at(10), '3'],
        [at(9), '0'],
      ]);
      expect(summary(await storage.listMemoryBackups(c, { since: at(10) }))).toEqual([
        [at(11), '2'],
        [at(11), '1'],
        [at(10), '3'],
      ]);
      expect(await storage.listMemoryBackups(c, { since: at(12) })).toEqual([]);
      expect(summary(await storage.listMemoryBackups(d))).toEqual([[at(12), 'd']]);
    });

    it('恢复被删的：原来的编号、内容、时间、是谁写的、谁最后改的都回来，那条留底没有了', async () => {
      const storage = await open({ newRef: refsFrom('aaaaaa', 'bbbbbb') });
      const c = await storage.createConversation({ platform: 'web' });
      await storage.addMemory({ conversationId: c, content: '小明喜欢猫', by: 'panel', at: at(9) });
      const a = (await storage.updateMemory({
        conversationId: c,
        ref: 'aaaaaa',
        content: '小明喜欢狗',
        by: 'assistant',
        at: at(10),
      }))!;
      const b = await storage.addMemory({
        conversationId: c,
        content: '二',
        by: 'assistant',
        at: at(11),
      });
      await storage.deleteMemories({
        conversationId: c,
        by: 'assistant',
        refs: ['aaaaaa'],
        backup: true,
        at: at(12),
      });
      const [backup] = await storage.listMemoryBackups(c);

      expect(await storage.restoreMemoryBackup(c, backup!.id)).toStrictEqual({ restored: a });
      expect(await storage.listMemories(c)).toStrictEqual([a, b]);
      expect(await storage.listMemoryBackups(c)).toEqual([]);
      expect(await storage.restoreMemoryBackup(c, backup!.id)).toStrictEqual({
        failed: 'backup-missing',
      });
    });

    it('恢复被改的：内容、改动的时间、谁最后改的换回更新之前的，那条留底没有了', async () => {
      const storage = await open();
      const c = await storage.createConversation({ platform: 'web' });
      const first = await storage.addMemory({
        conversationId: c,
        content: '回答短一点',
        by: 'panel',
        at: at(9),
      });
      const update = (content: string, hour: number) =>
        storage.updateMemory({
          conversationId: c,
          ref: first.ref,
          content,
          by: 'assistant',
          backup: true,
          at: at(hour),
        });
      const second = (await update('回答长一点', 10))!;
      await update('回答再长一点', 11);
      const [newest, oldest] = await storage.listMemoryBackups(c);

      expect(await storage.restoreMemoryBackup(c, newest!.id)).toStrictEqual({ restored: second });
      expect(await storage.listMemories(c)).toStrictEqual([second]);
      expect(await storage.listMemoryBackups(c)).toStrictEqual([oldest]);

      expect(await storage.restoreMemoryBackup(c, oldest!.id)).toStrictEqual({ restored: first });
      expect(await storage.listMemories(c)).toStrictEqual([first]);
      expect(await storage.listMemoryBackups(c)).toEqual([]);
    });

    it('恢复不成：记忆已经不在、编号被占、没有这条留底（含别的会话的），什么都不动', async () => {
      const storage = await open({ newRef: refsFrom('aaaaaa', 'bbbbbb') });
      const c = await storage.createConversation({ platform: 'web' });
      const other = await storage.createConversation({ platform: 'web' });
      await storage.addMemory({ conversationId: c, content: '一', by: 'panel', at: at(9) });
      const b = await storage.addMemory({
        conversationId: c,
        content: '二',
        by: 'panel',
        at: at(9),
      });
      await storage.updateMemory({
        conversationId: c,
        ref: 'aaaaaa',
        content: '一（改过）',
        by: 'assistant',
        backup: true,
        at: at(10),
      });
      await storage.deleteMemories({
        conversationId: c,
        by: 'assistant',
        refs: ['bbbbbb'],
        backup: true,
        at: at(11),
      });
      const [deletion, update] = await storage.listMemoryBackups(c);
      expect([deletion!.kind, update!.kind]).toEqual(['delete', 'update']);
      // 面板删了被改过的那一条（不留底），又把被删的那一条原样放回
      await storage.deleteMemories({ conversationId: c, by: 'assistant', refs: ['aaaaaa'] });
      await storage.putBackMemories(c, [b]);
      const snapshot = async () => ({
        memories: await storage.listMemories(c),
        backups: await storage.listMemoryBackups(c),
      });
      const before = await snapshot();

      expect(await storage.restoreMemoryBackup(c, update!.id)).toStrictEqual({
        failed: 'memory-missing',
      });
      expect(await storage.restoreMemoryBackup(c, deletion!.id)).toStrictEqual({
        failed: 'ref-taken',
      });
      expect(await storage.restoreMemoryBackup(c, 999)).toStrictEqual({ failed: 'backup-missing' });
      expect(await storage.restoreMemoryBackup(other, deletion!.id)).toStrictEqual({
        failed: 'backup-missing',
      });
      expect(await snapshot()).toStrictEqual(before);
      expect(await storage.listMemories(other)).toEqual([]);
    });

    it('新增时不会生成留底里占着的编号；别的会话的留底不占', async () => {
      const storage = await open({ newRef: refsFrom('aaaaaa', 'aaaaaa', 'bbbbbb', 'aaaaaa') });
      const c = await storage.createConversation({ platform: 'web' });
      const d = await storage.createConversation({ platform: 'web' });
      await storage.addMemory({ conversationId: c, content: '一', by: 'assistant', at: at(9) });
      await storage.deleteMemories({
        conversationId: c,
        by: 'assistant',
        refs: ['aaaaaa'],
        backup: true,
        at: at(10),
      });
      expect(await storage.listMemories(c)).toEqual([]);

      // aaaaaa 在留底里占着，重新生成
      const next = await storage.addMemory({ conversationId: c, content: '二', by: 'assistant' });
      expect(next.ref).toBe('bbbbbb');
      const inD = await storage.addMemory({ conversationId: d, content: '别的会话', by: 'panel' });
      expect(inD.ref).toBe('aaaaaa');
    });

    it('清掉早于某个时刻的留底（所有会话的），返回清了几条；正好在那个时刻的留着', async () => {
      const storage = await open();
      const c = await storage.createConversation({ platform: 'web' });
      const d = await storage.createConversation({ platform: 'web' });
      const touch = async (conversationId: string, hours: number[]) => {
        const memory = await storage.addMemory({
          conversationId,
          content: '0',
          by: 'panel',
          at: at(8),
        });
        for (const hour of hours) {
          await storage.updateMemory({
            conversationId,
            ref: memory.ref,
            content: `${hour}`,
            by: 'assistant',
            backup: true,
            at: at(hour),
          });
        }
      };
      await touch(c, [9, 10]);
      await touch(d, [9, 11]);
      const times = async (conversationId: string) =>
        (await storage.listMemoryBackups(conversationId)).map((backup) => backup.changedAt);

      expect(await storage.pruneMemoryBackups(at(10))).toBe(2);
      expect(await times(c)).toEqual([at(10)]);
      expect(await times(d)).toEqual([at(11)]);
      // 同一时刻的别种写法：正好在那个时刻的留着
      expect(await storage.pruneMemoryBackups('2026-12-01T18:00:00+08:00')).toBe(0);
      expect(await storage.pruneMemoryBackups(at(12))).toBe(2);
      expect(await times(c)).toEqual([]);
      expect(await times(d)).toEqual([]);
      expect(await storage.pruneMemoryBackups(at(12))).toBe(0);
    });
  });

  describe('往事与合并', () => {
    /** 一个会话：三条普通记忆（aaaaaa、bbbbbb、cccccc，9 点新增），编号再要时依次给 dddddd、eeeeee */
    async function seeded() {
      const storage = await open({
        newRef: refsFrom('aaaaaa', 'bbbbbb', 'cccccc', 'dddddd', 'eeeeee'),
      });
      const c = await storage.createConversation({ platform: 'web' });
      for (const content of ['一', '二', '三']) {
        await storage.addMemory({ conversationId: c, content, by: 'assistant', at: at(9) });
      }
      const [a, b, third] = await storage.listMemories(c);
      return { storage, c, a: a!, b: b!, third: third! };
    }

    it('合并新增往事：谁写的是 merge、带 digest、编号同样随机；普通记忆的列出、条数、会话的 memories 都不含它', async () => {
      const { storage, c, a, b, third } = await seeded();
      const result = await storage.mergeMemories({
        conversationId: c,
        digest: '十二月上旬去了上海。',
        updates: [],
        deletes: [],
        expected: { memories: [], digest: undefined },
        by: 'merge',
        at: at(10),
      });
      const digest: Memory = {
        ref: 'dddddd',
        content: '十二月上旬去了上海。',
        createdAt: at(10),
        updatedAt: at(10),
        createdBy: 'merge',
        updatedBy: 'merge',
        digest: true,
      };
      expect(result).toStrictEqual({ merged: { digest, updated: [], deleted: [] } });
      expect(await storage.memoryDigest(c)).toStrictEqual(digest);
      expect(await storage.listMemories(c)).toStrictEqual([a, b, third]);
      expect(await storage.countMemories(c)).toBe(3);
      const store = await storage.openConversation(c);
      expect(await store.memories()).toStrictEqual([a, b, third]);
      expect(await store.memoryDigest()).toStrictEqual(digest);
      // 新增往事不留底
      expect(await storage.listMemoryBackups(c)).toEqual([]);
    });

    it('合并：往事整条替换、更新几条、删除几条，一次写完；被改的、被删的、往事的旧版都进留底（谁动的是 merge）', async () => {
      const { storage, c, a, b, third } = await seeded();
      const first = await storage.mergeMemories({
        conversationId: c,
        digest: '旧的往事',
        updates: [],
        deletes: [],
        expected: { memories: [], digest: undefined },
        by: 'merge',
        at: at(10),
      });
      const oldDigest = 'merged' in first ? first.merged.digest! : undefined;

      const result = await storage.mergeMemories({
        conversationId: c,
        digest: '新的往事',
        updates: [{ ref: a.ref, content: '一（删去了事件）' }],
        deletes: [b.ref],
        expected: { memories: [a, b], digest: oldDigest },
        by: 'merge',
        at: at(11),
      });

      expect(result).toStrictEqual({
        merged: {
          digest: { ...oldDigest!, content: '新的往事', updatedAt: at(11) },
          updated: [{ ...a, content: '一（删去了事件）', updatedAt: at(11), updatedBy: 'merge' }],
          deleted: [b],
        },
      });
      expect(await storage.listMemories(c)).toStrictEqual([
        { ...a, content: '一（删去了事件）', updatedAt: at(11), updatedBy: 'merge' },
        third,
      ]);
      expect((await storage.memoryDigest(c))?.content).toBe('新的往事');
      // 由新到旧，同一时刻后写的在前：往事、更新、删除依次写进留底
      const backups = await storage.listMemoryBackups(c);
      expect(
        backups.map(({ kind, changedAt, changedBy, memory }) => ({
          kind,
          changedAt,
          changedBy,
          memory,
        })),
      ).toStrictEqual([
        { kind: 'delete', changedAt: at(11), changedBy: 'merge', memory: b },
        { kind: 'update', changedAt: at(11), changedBy: 'merge', memory: a },
        { kind: 'update', changedAt: at(11), changedBy: 'merge', memory: oldDigest },
      ]);
      expect(backups.find((backup) => backup.memory.digest)?.memory).toStrictEqual(oldDigest);
    });

    it('合并写之前核对：要动的记忆被改过、删了，往事被改、删了或者有了，都整次不写', async () => {
      const { storage, c, a, b } = await seeded();
      const merge = (expected: { memories: Memory[]; digest: Memory | undefined }) =>
        storage.mergeMemories({
          conversationId: c,
          digest: '往事',
          updates: [{ ref: a.ref, content: '一改' }],
          deletes: [b.ref],
          expected,
          by: 'merge',
          at: at(12),
        });
      const snapshot = { memories: [a, b], digest: undefined };

      // 要更新的那一条被别人改过
      await storage.updateMemory({
        conversationId: c,
        ref: a.ref,
        content: '一（面板改）',
        by: 'panel',
        at: at(10),
      });
      expect(await merge(snapshot)).toEqual({ conflict: true });
      expect((await storage.listMemories(c)).map((m) => m.content)).toEqual([
        '一（面板改）',
        '二',
        '三',
      ]);
      expect(await storage.memoryDigest(c)).toBeUndefined();
      expect(await storage.listMemoryBackups(c)).toEqual([]);

      // 要删的那一条已经被删了
      const fresh = await storage.listMemories(c);
      await storage.deleteMemories({ conversationId: c, refs: [b.ref], by: 'panel' });
      expect(await merge({ memories: [fresh[0]!, b], digest: undefined })).toEqual({
        conflict: true,
      });

      // 快照时没有往事，现在有了（期间合并过）
      const now = await storage.listMemories(c);
      await storage.mergeMemories({
        conversationId: c,
        digest: '别人合并的往事',
        updates: [],
        deletes: [],
        expected: { memories: [], digest: undefined },
        by: 'merge',
        at: at(13),
      });
      const merged = await storage.memoryDigest(c);
      expect(
        await storage.mergeMemories({
          conversationId: c,
          digest: '往事',
          updates: [{ ref: now[0]!.ref, content: '一改' }],
          deletes: [],
          expected: { memories: [now[0]!], digest: undefined },
          by: 'merge',
        }),
      ).toEqual({ conflict: true });

      // 往事被面板改过
      await storage.updateMemory({
        conversationId: c,
        ref: merged!.ref,
        content: '面板改的往事',
        by: 'panel',
        digest: true,
        at: at(14),
      });
      expect(
        await storage.mergeMemories({
          conversationId: c,
          digest: '往事',
          updates: [],
          deletes: [],
          expected: { memories: [], digest: merged },
          by: 'merge',
        }),
      ).toEqual({ conflict: true });
      expect((await storage.memoryDigest(c))?.content).toBe('面板改的往事');
      expect((await storage.listMemories(c)).map((m) => m.content)).toEqual(['一（面板改）', '三']);
    });

    it('按编号更新、删除：不打开 digest 时找不到往事；打开时只动往事', async () => {
      const { storage, c, a } = await seeded();
      await storage.mergeMemories({
        conversationId: c,
        digest: '往事',
        updates: [],
        deletes: [],
        expected: { memories: [], digest: undefined },
        by: 'merge',
        at: at(10),
      });
      const digest = (await storage.memoryDigest(c))!;

      expect(
        await storage.updateMemory({
          conversationId: c,
          ref: digest.ref,
          content: 'x',
          by: 'assistant',
        }),
      ).toBeUndefined();
      expect(
        await storage.deleteMemories({ conversationId: c, refs: [digest.ref], by: 'assistant' }),
      ).toEqual({ missing: [digest.ref] });
      expect(
        await storage.updateMemory({
          conversationId: c,
          ref: a.ref,
          content: 'x',
          by: 'panel',
          digest: true,
        }),
      ).toBeUndefined();
      expect(await storage.memoryDigest(c)).toStrictEqual(digest);

      const updated = await storage.updateMemory({
        conversationId: c,
        ref: digest.ref,
        content: '面板改的往事',
        by: 'panel',
        digest: true,
        at: at(11),
      });
      expect(updated).toStrictEqual({
        ...digest,
        content: '面板改的往事',
        updatedAt: at(11),
        updatedBy: 'panel',
      });
      expect(
        await storage.deleteMemories({
          conversationId: c,
          refs: [digest.ref],
          by: 'panel',
          digest: true,
        }),
      ).toEqual({ deleted: [updated] });
      expect(await storage.memoryDigest(c)).toBeUndefined();
      expect(await storage.countMemories(c)).toBe(3);
    });

    it('清空连往事一起清（往事在最后）；原样放回时往事放回成往事；已经有了往事时那一条不放回', async () => {
      const { storage, c, a, b, third } = await seeded();
      await storage.mergeMemories({
        conversationId: c,
        digest: '往事',
        updates: [],
        deletes: [],
        expected: { memories: [], digest: undefined },
        by: 'merge',
        at: at(10),
      });
      const digest = (await storage.memoryDigest(c))!;

      const cleared = await storage.clearMemories(c);
      expect(cleared).toStrictEqual([a, b, third, digest]);
      expect(await storage.memoryDigest(c)).toBeUndefined();

      expect(await storage.putBackMemories(c, cleared)).toStrictEqual({
        restored: cleared,
        taken: [],
      });
      expect(await storage.memoryDigest(c)).toStrictEqual(digest);
      expect(await storage.listMemories(c)).toStrictEqual([a, b, third]);

      // 已经有了另一条往事：放回的往事不放（算编号已被占用），别的照放
      await storage.clearMemories(c);
      await storage.mergeMemories({
        conversationId: c,
        digest: '另一条往事',
        updates: [],
        deletes: [],
        expected: { memories: [], digest: undefined },
        by: 'merge',
        at: at(11),
      });
      expect(await storage.putBackMemories(c, cleared)).toStrictEqual({
        restored: [a, b, third],
        taken: [digest.ref],
      });
      expect((await storage.memoryDigest(c))?.content).toBe('另一条往事');
    });

    it('恢复往事的「更新」留底：内容放回往事；往事已经不在时 memory-missing', async () => {
      const { storage, c } = await seeded();
      const first = async (digest: string, expected: Memory | undefined, hour: number) =>
        storage.mergeMemories({
          conversationId: c,
          digest,
          updates: [],
          deletes: [],
          expected: { memories: [], digest: expected },
          by: 'merge',
          at: at(hour),
        });
      await first('第一版', undefined, 10);
      const v1 = (await storage.memoryDigest(c))!;
      await first('第二版', v1, 11);
      const [backup] = await storage.listMemoryBackups(c);
      expect(backup).toMatchObject({ kind: 'update', changedBy: 'merge', memory: v1 });

      expect(await storage.restoreMemoryBackup(c, backup!.id)).toStrictEqual({ restored: v1 });
      expect(await storage.memoryDigest(c)).toStrictEqual(v1);
      expect(await storage.countMemories(c)).toBe(3);

      await first('第三版', v1, 12);
      const [again] = await storage.listMemoryBackups(c);
      await storage.deleteMemories({
        conversationId: c,
        refs: [v1.ref],
        by: 'panel',
        digest: true,
      });
      expect(await storage.restoreMemoryBackup(c, again!.id)).toEqual({ failed: 'memory-missing' });
      expect(await storage.memoryDigest(c)).toBeUndefined();
    });

    it('上一次定时合并的时间：从没做过时没有；记下以后读得到（换成 UTC 的写法）；不合法的时间报错', async () => {
      const storage = await open();
      expect(await storage.lastScheduledMerge()).toBeUndefined();
      await storage.setLastScheduledMerge('2026-12-01T12:00:00+08:00');
      expect(await storage.lastScheduledMerge()).toBe(at(4));
      await storage.setLastScheduledMerge(at(20));
      expect(await storage.lastScheduledMerge()).toBe(at(20));
      await expect(storage.setLastScheduledMerge('x')).rejects.toThrow('不是合法的时间');
    });
  });

  describe('图片的描述', () => {
    const hashA = 'a'.repeat(64);
    const hashB = 'b'.repeat(64);

    it('按图的内容哈希存一份、所有会话共用；没写过的不在结果里，重复的哈希算一个', async () => {
      const storage = await open();
      expect(await storage.imageCaptions([hashA])).toEqual([]);
      expect(await storage.imageCaptions([])).toEqual([]);
      const done: ImageCaption = {
        hash: hashA,
        kind: 'image',
        status: 'done',
        text: '一只猫',
        failures: 0,
        model: 'model-a',
        updatedAt: at(10),
      };
      await storage.putImageCaption(done);
      expect(await storage.imageCaptions([hashA, hashB, hashA])).toEqual([done]);
      // 读出的是副本
      (await storage.imageCaptions([hashA]))[0]!.text = '改了';
      expect(await storage.imageCaptions([hashA])).toEqual([done]);
    });

    it('再写时改状态、文字、失败次数、模型、时间，种类以第一次写的为准；没有的项不写；时间换成 UTC 的写法', async () => {
      const storage = await open();
      await storage.putImageCaption({
        hash: hashB,
        kind: 'sticker',
        status: 'pending',
        failures: 1,
        model: 'model-a',
        updatedAt: '2026-12-01T18:00:00+08:00',
      });
      expect(await storage.imageCaptions([hashB])).toEqual([
        {
          hash: hashB,
          kind: 'sticker',
          status: 'pending',
          failures: 1,
          model: 'model-a',
          updatedAt: at(10),
        },
      ]);
      await storage.putImageCaption({
        hash: hashB,
        kind: 'image',
        status: 'done',
        text: '一张笑脸贴纸',
        failures: 0,
        model: 'model-b',
        updatedAt: at(11),
      });
      expect(await storage.imageCaptions([hashB])).toEqual([
        {
          hash: hashB,
          kind: 'sticker',
          status: 'done',
          text: '一张笑脸贴纸',
          failures: 0,
          model: 'model-b',
          updatedAt: at(11),
        },
      ]);
      await storage.putImageCaption({
        hash: hashB,
        kind: 'sticker',
        status: 'unreadable',
        failures: 0,
        updatedAt: at(12),
      });
      expect(await storage.imageCaptions([hashB])).toEqual([
        { hash: hashB, kind: 'sticker', status: 'unreadable', failures: 0, updatedAt: at(12) },
      ]);
      await expect(
        storage.putImageCaption({
          hash: hashB,
          kind: 'image',
          status: 'done',
          failures: 0,
          updatedAt: 'x',
        }),
      ).rejects.toThrow('不是合法的时间');
      expect((await storage.imageCaptions([hashB]))[0]?.status).toBe('unreadable');
    });

    it('消息上记的贴纸（metadata 的 stickers，连同 emoji、原文件的地址）原样往返', async () => {
      const storage = await open();
      const store = await storage.openConversation(
        await storage.createConversation({ platform: 'telegram' }),
      );
      const url = `luoli-file:${hashA}.webp`;
      const sticker: Message = {
        ...message('user', '', {
          author: alice,
          stickers: [
            { url, emoji: '😂', motion: `luoli-file:${hashB}.tgs` },
            { url: `luoli-file:${hashB}.webp` },
          ],
        }),
        parts: [
          { type: 'file', mediaType: 'image/webp', url },
          { type: 'file', mediaType: 'image/webp', url: `luoli-file:${hashB}.webp` },
        ],
      };
      await store.add(sticker);
      expect(await store.list()).toEqual([sticker]);
    });
  });

  describe('上传到 Files API 的图', () => {
    const hashA = 'a'.repeat(64);
    const hashB = 'b'.repeat(64);

    it('按账号和图的内容哈希一行：别的账号读不到；再写时换成新的 id 和过期时间，时间换成 UTC 的写法；读出的是副本', async () => {
      const storage = await open();
      expect(await storage.fileUpload('acct-1', hashA)).toBeUndefined();
      await storage.putFileUpload({
        account: 'acct-1',
        hash: hashA,
        fileId: 'file-1',
        expiresAt: '2026-12-01T18:00:00+08:00',
      });
      expect(await storage.fileUpload('acct-1', hashA)).toEqual({
        account: 'acct-1',
        hash: hashA,
        fileId: 'file-1',
        expiresAt: at(10),
      });
      expect(await storage.fileUpload('acct-2', hashA)).toBeUndefined();
      expect(await storage.fileUpload('acct-1', hashB)).toBeUndefined();
      await storage.putFileUpload({
        account: 'acct-2',
        hash: hashA,
        fileId: 'file-2',
        expiresAt: at(11),
      });
      await storage.putFileUpload({
        account: 'acct-1',
        hash: hashA,
        fileId: 'file-3',
        expiresAt: at(12),
      });
      expect(await storage.fileUpload('acct-1', hashA)).toEqual({
        account: 'acct-1',
        hash: hashA,
        fileId: 'file-3',
        expiresAt: at(12),
      });
      expect((await storage.fileUpload('acct-2', hashA))?.fileId).toBe('file-2');
      (await storage.fileUpload('acct-1', hashA))!.fileId = '改了';
      expect((await storage.fileUpload('acct-1', hashA))?.fileId).toBe('file-3');
      await expect(
        storage.putFileUpload({ account: 'acct-1', hash: hashA, fileId: 'file-4', expiresAt: 'x' }),
      ).rejects.toThrow('不是合法的时间');
      expect((await storage.fileUpload('acct-1', hashA))?.fileId).toBe('file-3');
    });

    it('按文件 id 删：只删这个账号下的那几行，没有的 id 不管，一个 id 都没给时什么都不做', async () => {
      const storage = await open();
      await storage.putFileUpload({
        account: 'acct-1',
        hash: hashA,
        fileId: 'file-a',
        expiresAt: at(10),
      });
      await storage.putFileUpload({
        account: 'acct-1',
        hash: hashB,
        fileId: 'file-b',
        expiresAt: at(10),
      });
      await storage.putFileUpload({
        account: 'acct-2',
        hash: hashA,
        fileId: 'file-a',
        expiresAt: at(10),
      });
      await storage.deleteFileUploads('acct-1', []);
      expect((await storage.fileUpload('acct-1', hashA))?.fileId).toBe('file-a');
      await storage.deleteFileUploads('acct-1', ['file-a', 'file-a', 'file-x']);
      expect(await storage.fileUpload('acct-1', hashA)).toBeUndefined();
      expect((await storage.fileUpload('acct-1', hashB))?.fileId).toBe('file-b');
      expect((await storage.fileUpload('acct-2', hashA))?.fileId).toBe('file-a');
    });
  });

  describe('发言人（资料卡）', () => {
    /** 一条事件（任务到点），照核心的写法：不带发言人 */
    const event = (text: string, metadata: Partial<MessageMetadata> = {}): Message =>
      message('user', text, { event: { type: 'task', taskId: 1 }, ...metadata });

    it('first：序号最小的那条的序号与时间；没有消息时为 undefined', async () => {
      const storage = await open();
      const store = await storage.openConversation(
        await storage.createConversation({ platform: 'telegram', platformConversationId: '-1' }),
      );
      expect(await store.first()).toBeUndefined();
      const seq = await store.reserve();
      await store.add(message('user', '二', { author: alice, createdAt: at(9) }));
      await store.add(message('user', '一', { author: alice, createdAt: at(8) }), seq);
      expect(await store.first()).toEqual({ seq: 1, createdAt: at(8) });
    });

    it('speakerActivity：这个会话里这个人发的条数、最早和最晚的时间；事件、助手的、别人的、别的会话的不算；没说过话时条数为 0、没有时间', async () => {
      const storage = await open();
      const id = await storage.createConversation({
        platform: 'telegram',
        platformConversationId: '-1',
      });
      const store = await storage.openConversation(id);
      const other = await storage.openConversation(
        await storage.createConversation({ platform: 'telegram', platformConversationId: '-2' }),
      );
      await store.add(message('user', '一', { author: alice, createdAt: at(10) }));
      await store.add(message('user', '二', { author: bob, createdAt: at(11) }));
      // 后写的时间更早：最早、最晚按时间算
      await store.add(message('user', '三', { author: alice, createdAt: at(8) }));
      await store.add(message('user', '四', { author: alice, createdAt: at(12) }));
      await store.add(event('到点了', { createdAt: at(13) }));
      await store.add(message('assistant', '好', { author: alice, createdAt: at(14) }));
      await other.add(message('user', '别处', { author: alice, createdAt: at(15) }));

      expect(await store.speakerActivity(alice.id)).toEqual({
        messages: 3,
        firstAt: at(8),
        lastAt: at(12),
      });
      expect(await store.speakerActivity(bob.id)).toEqual({
        messages: 1,
        firstAt: at(11),
        lastAt: at(11),
      });
      expect(await store.speakerActivity('u-nobody')).toEqual({ messages: 0 });
    });

    it('speakerCount：说过话的人数，按发言人的 id 去重；没有 id 的、事件（不带发言人）、助手的不算', async () => {
      const storage = await open();
      const store = await storage.openConversation(
        await storage.createConversation({ platform: 'telegram', platformConversationId: '-1' }),
      );
      expect(await store.speakerCount()).toBe(0);
      await store.add(message('user', '一', { author: alice }));
      await store.add(message('user', '二', { author: alice }));
      await store.add(message('user', '三', { author: { name: '没有 id 的人' } }));
      await store.add(event('到点了'));
      await store.add(message('assistant', '好'));
      expect(await store.speakerCount()).toBe(1);
      await store.add(message('user', '四', { author: bob }));
      expect(await store.speakerCount()).toBe(2);
    });

    it('latestSpeaker 按 id：同一个平台的全部会话里最近写入的那一条上的显示名、用户名；别的平台、事件、助手的不算；找不到时为 undefined；读出的是副本', async () => {
      const storage = await open();
      const group = await storage.openConversation(
        await storage.createConversation({ platform: 'telegram', platformConversationId: '-1' }),
      );
      const dm = await storage.openConversation(
        await storage.createConversation({ platform: 'telegram', platformConversationId: '7' }),
      );
      const web = await storage.openConversation(
        await storage.createConversation({ platform: 'web' }),
      );
      await group.add(
        message('user', '一', { author: { ...alice, name: '旧名字', username: '@old' } }),
      );
      await dm.add(
        message('user', '二', { author: { ...alice, name: 'Alice', username: '@alice' } }),
      );
      // 后写的：没有用户名了
      await group.add(message('user', '三', { author: { ...alice, name: 'Alice L' } }));
      await group.add(event('到点了'));
      await group.add(message('assistant', '好', { author: { ...alice, name: '助手里的名字' } }));
      await web.add(message('user', '四', { author: { ...alice, name: '网页里的名字' } }));

      expect(await storage.latestSpeaker('telegram', { id: alice.id })).toEqual({
        id: alice.id,
        name: 'Alice L',
      });
      expect(await storage.latestSpeaker('web', { id: alice.id })).toEqual({
        id: alice.id,
        name: '网页里的名字',
      });
      expect(await storage.latestSpeaker('telegram', { id: 'u-nobody' })).toBeUndefined();
      expect(await storage.latestSpeaker('cli', { id: alice.id })).toBeUndefined();

      await dm.add(
        message('user', '五', { author: { ...alice, name: 'Alice', username: '@alice' } }),
      );
      const found = await storage.latestSpeaker('telegram', { id: alice.id });
      expect(found).toEqual({ id: alice.id, name: 'Alice', username: '@alice' });
      found!.name = '改了';
      expect((await storage.latestSpeaker('telegram', { id: alice.id }))?.name).toBe('Alice');
    });

    it('latestSpeaker 按用户名：不分大小写、带不带 @ 都认，只认发言人自己的用户名；同一个用户名换了人时取最近写入的那个；下划线不是通配符；没有 id 的、别的平台的不算', async () => {
      const storage = await open();
      const group = await storage.openConversation(
        await storage.createConversation({ platform: 'telegram', platformConversationId: '-1' }),
      );
      const web = await storage.openConversation(
        await storage.createConversation({ platform: 'web' }),
      );
      await group.add(message('user', '一', { author: { ...alice, username: '@Xiao_Ming' } }));
      // 正文、被回复的人里提到这个用户名的不算
      await group.add(
        message('user', '@xiao_ming 你好', {
          author: { id: 'u-carol', name: 'Carol' },
          replyTo: { name: 'Alice', uid: alice.id, username: '@xiao_ming' },
        }),
      );
      await group.add(
        message('user', '二', { author: { name: '没有 id', username: '@nameless' } }),
      );
      await web.add(message('user', '三', { author: { ...bob, username: '@xiao_ming' } }));

      for (const username of ['xiao_ming', '@xiao_ming', 'XIAO_MING', '@Xiao_Ming']) {
        expect(await storage.latestSpeaker('telegram', { username })).toEqual({
          ...alice,
          username: '@Xiao_Ming',
        });
      }
      expect(await storage.latestSpeaker('telegram', { username: 'xiaoXming' })).toBeUndefined();
      expect(await storage.latestSpeaker('telegram', { username: 'xiao' })).toBeUndefined();
      expect(await storage.latestSpeaker('telegram', { username: 'nameless' })).toBeUndefined();
      expect(await storage.latestSpeaker('telegram', { username: '@' })).toBeUndefined();
      expect(await storage.latestSpeaker('web', { username: 'xiao_ming' })).toEqual({
        ...bob,
        username: '@xiao_ming',
      });

      // 用户名给了别人：取最近用它发言的那个
      await group.add(
        message('user', '四', { author: { ...bob, name: 'Bob', username: '@xiao_ming' } }),
      );
      expect(await storage.latestSpeaker('telegram', { username: 'xiao_ming' })).toEqual({
        ...bob,
        username: '@xiao_ming',
      });
    });

    it('speakers：同一个平台的全部会话里每人一条，显示名、用户名取最近写入的那一条，时间取最晚的，会话最近写入的在前；人按时间从新到旧；没有 id 的、别的平台、事件、助手的不算；没有时为空', async () => {
      const storage = await open();
      expect(await storage.speakers('telegram')).toEqual([]);
      const conversation = async (platform: string, platformConversationId?: string) => {
        const id = await storage.createConversation({ platform, platformConversationId });
        return { id, store: await storage.openConversation(id) };
      };
      const group = await conversation('telegram', '-1');
      const other = await conversation('telegram', '-2');
      const dm = await conversation('telegram', '7');
      const web = await conversation('web');
      await dm.store.add(
        message('user', '一', {
          author: { ...alice, name: '旧名字', username: '@old' },
          createdAt: at(8),
        }),
      );
      await group.store.add(
        message('user', '二', { author: { ...alice, username: '@alice' }, createdAt: at(12) }),
      );
      await group.store.add(message('user', '三', { author: bob, createdAt: at(11) }));
      // 后写的时间更早：名字取这一条的，时间仍是最晚的
      await other.store.add(
        message('user', '四', { author: { ...alice, name: 'Alice L' }, createdAt: at(10) }),
      );
      await group.store.add(
        message('user', '五', { author: { name: '没有 id 的人' }, createdAt: at(13) }),
      );
      await other.store.add(event('到点了', { createdAt: at(13) }));
      await other.store.add(message('assistant', '好', { author: bob, createdAt: at(13) }));
      await web.store.add(
        message('user', '六', { author: { ...bob, name: '网页里的名字' }, createdAt: at(13) }),
      );

      expect(await storage.speakers('telegram')).toEqual([
        {
          id: alice.id,
          name: 'Alice L',
          lastAt: at(12),
          conversationIds: [other.id, group.id, dm.id],
        },
        { ...bob, lastAt: at(11), conversationIds: [group.id] },
      ]);
    });
  });
});

describe('SQLite 存储', () => {
  it('版本 11 的库：打开时升到版本 15，原有的记忆、留底都是普通的，别的数据不变；之后能合并出往事，每个会话至多一条往事（库里保证）', async () => {
    const dir = await tempDir();
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, 'luoli.db');
    // 版本 11 的库：记忆、留底没有 digest 列，没有上一次定时合并的表
    const storage = openSqliteStorage(path, { newRef: refsFrom('aaaaaa', 'bbbbbb', 'cccccc') });
    const c = await storage.createConversation({ platform: 'web' });
    await storage.addMemory({ conversationId: c, content: '一', by: 'panel', at: at(9) });
    await storage.addMemory({ conversationId: c, content: '二', by: 'assistant', at: at(9) });
    await storage.updateMemory({
      conversationId: c,
      ref: 'aaaaaa',
      content: '一改',
      by: 'assistant',
      backup: true,
      at: at(10),
    });
    storage.close();
    const old = new DatabaseSync(path);
    downgradeTo(old, 11);
    const dump = (db: DatabaseSync) =>
      ['conversations', 'segments', 'memories', 'memory_backups'].map((table) =>
        db
          .prepare(`SELECT * FROM ${table} ORDER BY rowid`)
          .all()
          .map((row) => ({ ...row })),
      );
    const before = dump(old);
    old.close();

    const migrated = openSqliteStorage(path, { newRef: refsFrom('cccccc') });
    cleanups.push(async () => migrated.close());
    expect((await migrated.listMemories(c)).map((m) => [m.ref, m.content, m.digest])).toEqual([
      ['aaaaaa', '一改', undefined],
      ['bbbbbb', '二', undefined],
    ]);
    expect(await migrated.memoryDigest(c)).toBeUndefined();
    expect((await migrated.listMemoryBackups(c))[0]!.memory.digest).toBeUndefined();
    expect(await migrated.lastScheduledMerge()).toBeUndefined();
    const db = new DatabaseSync(path);
    try {
      expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(15);
      // 原有的记忆、留底多了 digest（都是 0），都是会话自己的；别的照旧
      const [conversations, segments, memories, backups] = withOwnMemory(before);
      expect(dump(db)).toEqual([
        conversations,
        segments,
        memories!.map((row) => ({ ...row, digest: 0, shared: 0, own_version: null })),
        backups!.map((row) => ({ ...row, digest: 0, join_id: null, own_version: null })),
      ]);
    } finally {
      db.close();
    }

    await migrated.mergeMemories({
      conversationId: c,
      digest: '往事',
      updates: [],
      deletes: [],
      expected: { memories: [], digest: undefined },
      by: 'merge',
      at: at(11),
    });
    expect((await migrated.memoryDigest(c))?.ref).toBe('cccccc');
    // 第二条往事写不进去（唯一索引）
    const raw = new DatabaseSync(path);
    try {
      expect(() =>
        raw
          .prepare(
            `INSERT INTO memories
               (conversation_id, ref, content, created_at, updated_at, created_by, updated_by, digest)
             VALUES (?, 'dddddd', '另一条往事', ?, ?, 'merge', 'merge', 1)`,
          )
          .run(c, at(12), at(12)),
      ).toThrow('UNIQUE');
    } finally {
      raw.close();
    }
  });

  it('版本 10 的库：打开时升到版本 15，多了图片的描述、上传到 Files API 的图两张表，别的数据不变；重新打开读得到描述、文件 id 和消息上的贴纸', async () => {
    const dir = await tempDir();
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, 'luoli.db');
    // 版本 10 的库：没有 image_captions、file_uploads。用现在的程序建好会话、写进消息和模型调用，再撤回到版本 10
    const storage = openSqliteStorage(path);
    const id = await storage.createConversation({ platform: 'telegram', title: '群' });
    const store = await storage.openConversation(id);
    const url = `luoli-file:${'c'.repeat(64)}.webp`;
    const sticker: Message = {
      ...message('user', '', { author: alice, stickers: [{ url, emoji: '👍' }] }),
      parts: [{ type: 'file', mediaType: 'image/webp', url }],
    };
    await store.add(sticker);
    await store.recordCall(call());
    storage.close();
    const old = new DatabaseSync(path);
    downgradeTo(old, 10);
    const dump = (db: DatabaseSync) =>
      ['conversations', 'messages', 'segments', 'model_calls'].map((table) =>
        db
          .prepare(`SELECT * FROM ${table} ORDER BY rowid`)
          .all()
          .map((row) => ({ ...row })),
      );
    const before = dump(old);
    old.close();

    const migrated = openSqliteStorage(path);
    expect(await migrated.imageCaptions(['c'.repeat(64)])).toEqual([]);
    const caption: ImageCaption = {
      hash: 'c'.repeat(64),
      kind: 'sticker',
      status: 'done',
      text: '竖大拇指',
      failures: 0,
      model: 'model-a',
      updatedAt: at(9),
    };
    await migrated.putImageCaption(caption);
    expect(await migrated.fileUpload('acct', caption.hash)).toBeUndefined();
    const upload = { account: 'acct', hash: caption.hash, fileId: 'file-1', expiresAt: at(10) };
    await migrated.putFileUpload(upload);
    migrated.close();
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(15);
      expect(dump(db)).toEqual(withOwnMemory(before));
    } finally {
      db.close();
    }

    const reopened = openSqliteStorage(path);
    cleanups.push(async () => reopened.close());
    expect(await reopened.imageCaptions([caption.hash])).toEqual([caption]);
    expect(await reopened.fileUpload('acct', caption.hash)).toEqual(upload);
    expect(await (await reopened.openConversation(id)).list()).toEqual([sticker]);
  });

  it('会话一段都没有（库被手改过）：currentSegment、segments 出错，不往库里补写；概览照旧算一段', async () => {
    const dir = await tempDir();
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, 'luoli.db');
    const storage = openSqliteStorage(path);
    cleanups.push(async () => storage.close());
    const id = await storage.createConversation({ platform: 'cli', title: '旧会话' });
    const raw = new DatabaseSync(path);
    raw.prepare('DELETE FROM segments WHERE conversation_id = ?').run(id);
    raw.close();

    const store = await storage.openConversation(id);
    await expect(store.currentSegment()).rejects.toThrow('没有段');
    await expect(store.segments()).rejects.toThrow('没有段');
    expect((await storage.overview(id))!.segments).toBe(1);
    const after = new DatabaseSync(path, { readOnly: true });
    try {
      expect(after.prepare('SELECT COUNT(*) AS n FROM segments').get()?.n).toBe(0);
    } finally {
      after.close();
    }
  });

  it('关闭后重新打开同一文件，数据还在，序号接着往下', async () => {
    const dir = await tempDir();
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, 'luoli.db');

    const first = openSqliteStorage(path);
    const id = await first.createConversation({ platform: 'cli', title: '测试' });
    const saved = message('user', '你好', { author: alice });
    await (await first.openConversation(id)).add(saved);
    first.close();

    const second = openSqliteStorage(path);
    cleanups.push(async () => second.close());
    const store = await second.openConversation(id);
    expect(await store.list()).toEqual([saved]);
    expect((await second.listConversations('cli')).map((info) => info.id)).toEqual([id]);
    expect(await store.reserve()).toBe(2);
  });

  it('新库：WAL 模式、user_version 为 15、十六张表与索引按 ADR-0005、ADR-0019、图片的描述和上传到 Files API 的图、合并往事、ADR-0042 建好', async () => {
    const dir = await tempDir();
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, 'luoli.db');
    openSqliteStorage(path).close();

    const db = new DatabaseSync(path);
    try {
      expect(db.prepare('PRAGMA journal_mode').get()?.journal_mode).toBe('wal');
      expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(15);
      const objects = db
        .prepare(
          "SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name",
        )
        .all()
        .map((row) => `${row.type}:${row.name}`);
      expect(objects).toEqual([
        'index:conversations_platform',
        'index:memories_digest',
        'index:memories_ref',
        'index:memories_shared_digest',
        'index:memories_shared_ref',
        'index:memory_backups_conversation',
        'index:memory_backups_time',
        'index:memory_join_originals_join',
        'index:memory_join_originals_ref',
        'index:messages_order',
        'index:messages_platform',
        'index:model_calls_conversation',
        'index:model_calls_time',
        'index:segments_order',
        'index:tasks_conversation',
        'index:tasks_due',
        'index:tasks_ref',
        'index:tool_calls_time',
        'index:tool_calls_tool',
        'table:conversations',
        'table:file_uploads',
        'table:image_captions',
        'table:memories',
        'table:memory_backups',
        'table:memory_join_conversations',
        'table:memory_join_originals',
        'table:memory_joins',
        'table:memory_merge_schedule',
        'table:messages',
        'table:model_call_sources',
        'table:model_calls',
        'table:model_sources',
        'table:segments',
        'table:tasks',
        'table:tool_calls',
      ]);
      const columns = (table: string) =>
        db
          .prepare(`PRAGMA table_info(${table})`)
          .all()
          .map((row) => row.name);
      expect(columns('conversations')).toEqual([
        'id',
        'platform',
        'platform_conversation_id',
        'title',
        'next_seq',
        'created_at',
        'shared_memory',
      ]);
      expect(columns('messages')).toEqual([
        'id',
        'conversation_id',
        'seq',
        'role',
        'author_id',
        'platform_message_id',
        'created_at',
        'ui_message',
      ]);
      expect(columns('segments')).toEqual([
        'id',
        'conversation_id',
        'start_seq',
        'start_reason',
        'conversation_title',
        'prior_summary',
        'created_at',
        'started_by',
        'started_by_id',
        'session_id',
      ]);
      expect(columns('model_calls')).toEqual(modelCallColumns);
      expect(columns('tool_calls')).toEqual(toolCallColumns);
      expect(columns('tasks')).toEqual(taskColumns);
      expect(columns('memories')).toEqual(memoryColumns);
      expect(columns('memory_backups')).toEqual(memoryBackupColumns);
      expect(columns('file_uploads')).toEqual(['account', 'hash', 'file_id', 'expires_at']);
      expect(columns('image_captions')).toEqual([
        'hash',
        'kind',
        'status',
        'text',
        'failures',
        'model',
        'updated_at',
      ]);
      const indexed = (index: string) =>
        db
          .prepare(`PRAGMA index_info(${index})`)
          .all()
          .map((row) => row.name);
      expect(indexed('model_calls_time')).toEqual(['started_at']);
      expect(indexed('model_calls_conversation')).toEqual(['conversation_id', 'started_at']);
      expect(indexed('tool_calls_time')).toEqual(['started_at']);
      expect(indexed('tool_calls_tool')).toEqual(['tool', 'started_at']);
      expect(indexed('tasks_due')).toEqual(['status', 'next_due_at']);
      expect(indexed('tasks_conversation')).toEqual(['conversation_id', 'status']);
      expect(indexed('tasks_ref')).toEqual(['ref']);
      expect(indexed('memories_ref')).toEqual(['conversation_id', 'ref']);
      expect(indexed('memories_digest')).toEqual(['conversation_id']);
      expect(columns('memory_merge_schedule')).toEqual(['id', 'last_run_at']);
      expect(indexed('memory_backups_conversation')).toEqual(['conversation_id', 'changed_at']);
      expect(indexed('memory_backups_time')).toEqual(['changed_at']);
      // 编号的两个索引是唯一的；往事每个会话至多一条，也是唯一的
      const unique = (table: string) =>
        db
          .prepare(`PRAGMA index_list(${table})`)
          .all()
          .filter((row) => row.unique === 1)
          .map((row) => row.name);
      expect(unique('tasks')).toEqual(['tasks_ref']);
      expect(unique('memories').sort()).toEqual([
        'memories_digest',
        'memories_ref',
        'memories_shared_digest',
        'memories_shared_ref',
      ]);
    } finally {
      db.close();
    }
  });

  it('版本 9 的库里一段都没有的会话（早期建会话时还不写第一段）：升到版本 10 时写进第一段（从 1 开始、标题取那一刻的会话标题、时间取会话的建立时间、新的 session id）；之后读不写库，改名不影响它，重新打开不变', async () => {
    const dir = await tempDir();
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, 'luoli.db');
    // 用现在的程序建两个会话，一个留着段、一个删光段，再撤回到版本 9
    const storage = openSqliteStorage(path);
    const kept = await storage.createConversation({ platform: 'cli', title: '有段的' });
    const id = await storage.createConversation({ platform: 'cli', title: '旧名' });
    const keptStore = await storage.openConversation(kept);
    await keptStore.add(message('user', '一', { author: alice }));
    await keptStore.addSegment({ startSeq: 2, startReason: 'idle', priorSummary: '摘要' });
    storage.close();
    const old = new DatabaseSync(path);
    old.prepare('DELETE FROM segments WHERE conversation_id = ?').run(id);
    old.prepare('UPDATE conversations SET title = ? WHERE id = ?').run('老群', id);
    downgradeTo(old, 9);
    const createdAt = String(
      old.prepare('SELECT created_at FROM conversations WHERE id = ?').get(id)?.created_at,
    );
    const keptRows = old
      .prepare('SELECT * FROM segments WHERE conversation_id = ? ORDER BY start_seq')
      .all(kept)
      .map((row) => ({ ...row }));
    old.close();

    const migrated = openSqliteStorage(path);
    const rows = () => {
      const raw = new DatabaseSync(path, { readOnly: true });
      try {
        return raw
          .prepare('SELECT * FROM segments ORDER BY rowid')
          .all()
          .map((row) => ({ ...row }));
      } finally {
        raw.close();
      }
    };
    const written = rows();
    // 有段的会话只补了 session id；没有段的那个多了一行第一段
    expect(written.filter((row) => row.conversation_id === kept)).toEqual(
      keptRows.map((row) => ({ ...row, session_id: expect.stringMatching(uuidV4) })),
    );
    expect(written.filter((row) => row.conversation_id === id)).toEqual([
      {
        id: expect.any(String),
        conversation_id: id,
        start_seq: 1,
        start_reason: 'first',
        conversation_title: '老群',
        prior_summary: null,
        created_at: createdAt,
        started_by: null,
        started_by_id: null,
        session_id: expect.stringMatching(uuidV4),
      },
    ]);
    expect(new Set(written.map((row) => row.session_id)).size).toBe(3);

    const store = await migrated.openConversation(id);
    const current = await store.currentSegment();
    expect(current).toEqual({
      startSeq: 1,
      startReason: 'first',
      conversationTitle: '老群',
      createdAt,
      sessionId: written.find((row) => row.conversation_id === id)!.session_id,
    });
    expect(await store.segments()).toEqual([current]);
    // 之后改名：第一段的标题是快照，不跟着变
    await migrated.updateTitle(id, '新群名');
    expect(await store.currentSegment()).toEqual(current);
    // 读不写库
    expect(rows()).toEqual(written);
    migrated.close();

    const reopened = openSqliteStorage(path);
    cleanups.push(async () => reopened.close());
    expect(await (await reopened.openConversation(id)).currentSegment()).toEqual(current);
    expect(rows()).toEqual(written);
  });

  it('session id 存在段上：重新打开以后照旧，清空改写当前段时换新的', async () => {
    const dir = await tempDir();
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, 'luoli.db');
    const storage = openSqliteStorage(path);
    const id = await storage.createConversation({ platform: 'telegram', title: '群' });
    const store = await storage.openConversation(id);
    await store.add(message('user', '一', { author: alice }));
    await store.addSegment({ startSeq: 2, startReason: 'idle', priorSummary: '摘要' });
    const before = await store.segments();
    storage.close();

    const reopened = openSqliteStorage(path);
    cleanups.push(async () => reopened.close());
    const again = await reopened.openConversation(id);
    expect(await again.segments()).toEqual(before);
    expect(await again.clearSegment({ startSeq: 2, startedBy: bob })).toBe(true);
    const after = await again.segments();
    expect(after[0]).toEqual(before[0]);
    expect(after[1]!.sessionId).toMatch(uuidV4);
    expect(after[1]!.sessionId).not.toBe(before[1]!.sessionId);
  });

  it('版本 9 的库：打开时升到版本 15，已有的每一段都有了 session id（UUID v4，互不相同），别的数据不变；重新打开不再变', async () => {
    const dir = await tempDir();
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, 'luoli.db');
    // 版本 9 的库：段没有 session_id。用现在的程序建好两个会话、几段，再撤回到版本 9
    const storage = openSqliteStorage(path);
    const group = await storage.createConversation({ platform: 'telegram', title: '群' });
    const cli = await storage.createConversation({ platform: 'cli' });
    const store = await storage.openConversation(group);
    await store.add(message('user', '一', { author: alice }));
    await store.addSegment({ startSeq: 2, startReason: 'idle', priorSummary: '摘要' });
    await store.addSegment({ startSeq: 3, startReason: 'clear', startedBy: bob });
    storage.close();
    const old = new DatabaseSync(path);
    downgradeTo(old, 9);
    const dump = (db: DatabaseSync) =>
      ['conversations', 'messages', 'segments'].map((table) =>
        db
          .prepare(`SELECT * FROM ${table} ORDER BY rowid`)
          .all()
          .map((row) => ({ ...row })),
      );
    const before = dump(old);
    old.close();

    const migrated = openSqliteStorage(path);
    const segments = [
      ...(await (await migrated.openConversation(group)).segments()),
      ...(await (await migrated.openConversation(cli)).segments()),
    ];
    migrated.close();
    expect(segments).toHaveLength(4);
    for (const segment of segments) expect(segment.sessionId).toMatch(uuidV4);
    expect(new Set(segments.map((segment) => segment.sessionId)).size).toBe(4);
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(15);
      expect(dump(db)).toEqual(withSessionIds(before, 2));
    } finally {
      db.close();
    }

    const reopened = openSqliteStorage(path);
    cleanups.push(async () => reopened.close());
    expect([
      ...(await (await reopened.openConversation(group)).segments()),
      ...(await (await reopened.openConversation(cli)).segments()),
    ]).toEqual(segments);
  });

  it('段的行：标题是插入时会话标题的快照，之后改名不影响已有的段', async () => {
    const dir = await tempDir();
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, 'luoli.db');
    const storage = openSqliteStorage(path);
    cleanups.push(async () => storage.close());
    const id = await storage.createConversation({
      platform: 'telegram',
      platformConversationId: '-1',
      title: '旧名',
    });
    const store = await storage.openConversation(id);
    const db = new DatabaseSync(path);
    try {
      db.prepare('UPDATE conversations SET title = ? WHERE id = ?').run('新名', id);
      await store.addSegment({ startSeq: 3, startReason: 'idle', priorSummary: '摘要' });

      const rows = db
        .prepare(
          `SELECT conversation_id, start_seq, start_reason, conversation_title, prior_summary, created_at
           FROM segments ORDER BY start_seq`,
        )
        .all()
        .map((row) => ({ ...row }));
      expect(rows).toEqual([
        {
          conversation_id: id,
          start_seq: 1,
          start_reason: 'first',
          conversation_title: '旧名',
          prior_summary: null,
          created_at: expect.any(String),
        },
        {
          conversation_id: id,
          start_seq: 3,
          start_reason: 'idle',
          conversation_title: '新名',
          prior_summary: '摘要',
          created_at: expect.any(String),
        },
      ]);
      expect(new Date(String(rows[1]?.created_at)).toISOString()).toBe(rows[1]?.created_at);
    } finally {
      db.close();
    }
  });

  it('段的行：执行人记在 started_by、started_by_id 两列，没有 id 时为 NULL；另一个连接往当前段写了消息之后，改写不成', async () => {
    const dir = await tempDir();
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, 'luoli.db');
    const storage = openSqliteStorage(path);
    const other = openSqliteStorage(path);
    cleanups.push(async () => {
      storage.close();
      other.close();
    });
    const id = await storage.createConversation({ platform: 'cli' });
    const store = await storage.openConversation(id);
    await store.add(message('user', '一'));
    await store.addSegment({
      startSeq: 2,
      startReason: 'manual',
      priorSummary: '摘要',
      startedBy: bob,
    });

    await (await other.openConversation(id)).add(message('user', '另一个连接写的'));
    expect(await store.clearSegment({ startSeq: 2, startedBy: { name: 'cli-user' } })).toBe(false);
    await store.addSegment({ startSeq: 3, startReason: 'clear', startedBy: { name: 'cli-user' } });

    const db = new DatabaseSync(path, { readOnly: true });
    try {
      expect(
        db
          .prepare(
            `SELECT start_seq, start_reason, prior_summary, started_by, started_by_id
             FROM segments ORDER BY start_seq`,
          )
          .all()
          .map((row) => ({ ...row })),
      ).toEqual([
        {
          start_seq: 1,
          start_reason: 'first',
          prior_summary: null,
          started_by: null,
          started_by_id: null,
        },
        {
          start_seq: 2,
          start_reason: 'manual',
          prior_summary: '摘要',
          started_by: 'Bob',
          started_by_id: 'u-bob',
        },
        {
          start_seq: 3,
          start_reason: 'clear',
          prior_summary: null,
          started_by: 'cli-user',
          started_by_id: null,
        },
      ]);
    } finally {
      db.close();
    }
  });

  it('模型调用的摘要原因 manual 照写照读', async () => {
    const dir = await tempDir();
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const storage = openSqliteStorage(join(dir, 'luoli.db'));
    cleanups.push(async () => storage.close());
    const store = await storage.openConversation(
      await storage.createConversation({ platform: 'cli' }),
    );
    const summary = call({ purpose: 'summary', summaryReason: 'manual', replyId: undefined });

    await store.recordCall(summary);

    expect(await store.calls()).toEqual([summary]);
  });

  it('user_version 大于 15 时打开报错', async () => {
    const dir = await tempDir();
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, 'luoli.db');
    const db = new DatabaseSync(path);
    db.exec('PRAGMA user_version = 16');
    db.close();

    expect(() => openSqliteStorage(path)).toThrow('数据库版本比程序新');
  });

  it('消息行的 role、author_id、platform_message_id、created_at 与消息本身一致，没有的为空', async () => {
    const dir = await tempDir();
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, 'luoli.db');
    const storage = openSqliteStorage(path);
    cleanups.push(async () => storage.close());
    const id = await storage.createConversation({ platform: 'cli' });
    const store = await storage.openConversation(id);
    const user = message('user', '你好', {
      author: alice,
      createdAt: '2026-10-30T08:00:00.000Z',
      platformMessageId: '42',
    });
    const anonymous = message('user', '我没有 id', {
      author: { name: '无名' },
      createdAt: '2026-10-30T08:00:02.000Z',
    });
    const reply = message('assistant', '你好呀', { createdAt: '2026-10-30T08:00:01.000Z' });
    await store.add(user);
    await store.add(reply);
    await store.add(anonymous);

    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const rows = db
        .prepare(
          'SELECT id, seq, role, author_id, platform_message_id, created_at FROM messages ORDER BY seq',
        )
        .all();
      expect(rows.map((row) => ({ ...row }))).toEqual([
        {
          id: user.id,
          seq: 1,
          role: 'user',
          author_id: 'u-alice',
          platform_message_id: '42',
          created_at: '2026-10-30T08:00:00.000Z',
        },
        {
          id: reply.id,
          seq: 2,
          role: 'assistant',
          author_id: null,
          platform_message_id: null,
          created_at: '2026-10-30T08:00:01.000Z',
        },
        {
          id: anonymous.id,
          seq: 3,
          role: 'user',
          author_id: null,
          platform_message_id: null,
          created_at: '2026-10-30T08:00:02.000Z',
        },
      ]);
    } finally {
      db.close();
    }
  });

  it('两个连接（相当于两个进程）交替预留与写入同一会话，序号不重复', async () => {
    const dir = await tempDir();
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, 'luoli.db');
    const a = openSqliteStorage(path);
    const b = openSqliteStorage(path);
    cleanups.push(async () => {
      a.close();
      b.close();
    });
    const id = await a.createConversation({ platform: 'cli' });
    const [storeA, storeB] = [await a.openConversation(id), await b.openConversation(id)];

    const seqs: number[] = [];
    for (let i = 0; i < 20; i++) {
      seqs.push(await storeA.reserve(), await storeB.reserve());
      await storeA.add(message('user', `a${i}`));
      await storeB.add(message('user', `b${i}`));
    }

    expect(new Set(seqs).size).toBe(seqs.length);
    expect(await storeA.list()).toHaveLength(40);
  });

  it('模型调用的行：会话 id 是所在的会话，各列照写入的值；没报的为 NULL，报了 0 的为 0', async () => {
    const dir = await tempDir();
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, 'luoli.db');
    const storage = openSqliteStorage(path);
    cleanups.push(async () => storage.close());
    const id = await storage.createConversation({ platform: 'cli' });
    const store = await storage.openConversation(id);
    await store.recordCall(call({ cacheReadTokens: undefined, reasoningTokens: undefined }));
    await store.recordCall(
      call({
        purpose: 'summary',
        summaryReason: 'compress',
        replyId: undefined,
        cacheReadTokens: 0,
        reasoningTokens: 0,
      }),
    );

    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const rows = db
        .prepare('SELECT * FROM model_calls ORDER BY id')
        .all()
        .map((row) => ({ ...row }));
      const common = {
        conversation_id: id,
        model: 'test-model',
        started_at: '2026-10-30T06:02:00.000Z',
        duration_ms: 1500,
        first_output_ms: 400,
        attempts: 1,
        outcome: 'completed',
        finish_reason: 'stop',
        input_tokens: 120,
        output_tokens: 30,
        error: null,
        steps: 1,
        tool_calls: 0,
      };
      expect(rows).toEqual([
        {
          id: 1,
          purpose: 'reply',
          summary_reason: null,
          reply_id: 'r1',
          ...common,
          cache_read_tokens: null,
          reasoning_tokens: null,
        },
        {
          id: 2,
          purpose: 'summary',
          summary_reason: 'compress',
          reply_id: null,
          ...common,
          cache_read_tokens: 0,
          reasoning_tokens: 0,
        },
      ]);
    } finally {
      db.close();
    }
  });

  it('工具调用的行：会话 id 是所在的会话，各列照写入的值；没有的为 NULL', async () => {
    const dir = await tempDir();
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, 'luoli.db');
    const storage = openSqliteStorage(path);
    cleanups.push(async () => storage.close());
    const id = await storage.createConversation({ platform: 'cli' });
    const store = await storage.openConversation(id);
    await store.recordToolCall(toolCallRow({ toolCallId: 'call_1' }));
    await store.recordToolCall(
      toolCallRow({
        tool: 'nope',
        step: 2,
        durationMs: 0,
        outcome: 'failed',
        error: 'NoSuchToolError',
        outputChars: undefined,
      }),
    );

    const db = new DatabaseSync(path, { readOnly: true });
    try {
      expect(
        db
          .prepare('SELECT * FROM tool_calls ORDER BY id')
          .all()
          .map((row) => ({ ...row })),
      ).toEqual([
        {
          id: 1,
          conversation_id: id,
          reply_id: 'r1',
          tool: 'dice',
          step: 1,
          started_at: '2026-10-30T06:02:01.000Z',
          duration_ms: 120,
          outcome: 'completed',
          error: null,
          output_chars: 11,
          tool_call_id: 'call_1',
        },
        {
          id: 2,
          conversation_id: id,
          reply_id: 'r1',
          tool: 'nope',
          step: 2,
          started_at: '2026-10-30T06:02:01.000Z',
          duration_ms: 0,
          outcome: 'failed',
          error: 'NoSuchToolError',
          output_chars: null,
          tool_call_id: null,
        },
      ]);
    } finally {
      db.close();
    }
  });

  it('任务的行：时间是一段 JSON，来源拆成四列，各列照写入的值；没有的为 NULL', async () => {
    const dir = await tempDir();
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, 'luoli.db');
    const storage = openSqliteStorage(path);
    cleanups.push(async () => storage.close());
    const id = await storage.createConversation({
      platform: 'telegram',
      platformConversationId: '-1',
    });
    await storage.createTask(
      newTask(id, {
        schedule: { kind: 'weekly', weekday: 1, time: '09:00', until: '2026-12-31T15:59:59.999Z' },
      }),
    );
    const web = await storage.createTask(
      newTask(id, {
        source: { author: { name: '网页用户' }, messageId: 'm-web' },
        nextDueAt: undefined,
      }),
    );
    await storage.updateTask(web.id, {
      status: 'cancelled',
      lastDueAt: '2026-11-10T01:00:00.000Z',
      dueCount: 3,
      endedAt: '2026-11-10T02:00:00.000Z',
    });

    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const rows = db
        .prepare('SELECT * FROM tasks ORDER BY id')
        .all()
        .map((row) => ({ ...row }));
      expect(rows).toEqual([
        {
          id: 1,
          conversation_id: id,
          action: '提醒 Alice 交周报',
          schedule: expect.any(String),
          source_author_id: 'u-alice',
          source_author_name: 'Alice',
          source_message_id: 'm-src',
          source_platform_message_id: '42',
          status: 'active',
          next_due_at: '2026-11-10T01:00:00.000Z',
          last_due_at: null,
          due_count: 0,
          created_at: '2026-11-09T13:30:00.000Z',
          ended_at: null,
          ref: expect.stringMatching(/^[0-9a-f]{6}$/),
          old_ref: null,
          source_plugin: null,
        },
        {
          id: 2,
          conversation_id: id,
          action: '提醒 Alice 交周报',
          schedule: expect.any(String),
          source_author_id: null,
          source_author_name: '网页用户',
          source_message_id: 'm-web',
          source_platform_message_id: null,
          status: 'cancelled',
          next_due_at: null,
          last_due_at: '2026-11-10T01:00:00.000Z',
          due_count: 3,
          created_at: '2026-11-09T13:30:00.000Z',
          ended_at: '2026-11-10T02:00:00.000Z',
          ref: expect.stringMatching(/^[0-9a-f]{6}$/),
          old_ref: null,
          source_plugin: null,
        },
      ]);
      expect(JSON.parse(String(rows[0]!.schedule))).toEqual({
        kind: 'weekly',
        weekday: 1,
        time: '09:00',
        until: '2026-12-31T15:59:59.999Z',
      });
      // 按 JSON 里的种类也能直接查
      expect(db.prepare("SELECT id FROM tasks WHERE schedule ->> '$.kind' = 'once'").all()).toEqual(
        [{ id: 2 }],
      );
    } finally {
      db.close();
    }
  });

  it('任务的 id 不重用：最大的那行被删掉后，新建的任务也不会拿到它的 id', async () => {
    const dir = await tempDir();
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, 'luoli.db');
    const storage = openSqliteStorage(path);
    cleanups.push(async () => storage.close());
    const id = await storage.createConversation({ platform: 'web' });
    await storage.createTask(newTask(id));
    await storage.createTask(newTask(id));
    const raw = new DatabaseSync(path);
    raw.prepare('DELETE FROM tasks WHERE id = 2').run();
    raw.close();

    expect((await storage.createTask(newTask(id))).id).toBe(3);
  });

  it('版本 5 的库：打开时升到版本 15，段多了执行人两列和 session id，原有的段不变、执行人为空，任务多了编号两列，其余数据不变；之后能写手动压缩、清空的段', async () => {
    const dir = await tempDir();
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, 'luoli.db');
    // 版本 5 的库：六张表
    const old = new DatabaseSync(path);
    old.exec('PRAGMA journal_mode = WAL');
    old.exec(version1Schema);
    old.exec(version2Schema);
    old.exec(version3Schema);
    old.exec(version4Schema);
    old.exec(version5Schema);
    old.exec('PRAGMA user_version = 5');
    old.exec(`
      INSERT INTO conversations (id, platform, platform_conversation_id, title, next_seq, created_at)
        VALUES ('c1', 'telegram', '-100', '读书会', 3, '2026-10-29T00:00:00.000Z');
      INSERT INTO segments
          (id, conversation_id, start_seq, start_reason, conversation_title, prior_summary, created_at)
        VALUES ('s1', 'c1', 1, 'first', '读书会', NULL, '2026-10-29T00:00:00.000Z'),
               ('s2', 'c1', 2, 'idle', '读书会', '昨天的摘要', '2026-10-30T00:00:00.000Z');
      INSERT INTO model_calls
          (conversation_id, purpose, summary_reason, model, started_at, duration_ms, attempts,
           outcome, steps, tool_calls)
        VALUES ('c1', 'summary', 'idle', 'test-model', '2026-10-30T00:00:00.000Z', 900, 1,
                'completed', 1, 0);
      INSERT INTO tasks
          (conversation_id, action, schedule, source_author_name, source_message_id, status,
           next_due_at, created_at)
        VALUES ('c1', '提醒交周报', '{"kind":"once","at":"2026-11-10T01:00:00.000Z"}', 'Alice',
                'm-src', 'active', '2026-11-10T01:00:00.000Z', '2026-10-29T00:00:00.000Z');
    `);
    const saved = message('user', '早', { author: alice, platformMessageId: '7' });
    old
      .prepare(
        `INSERT INTO messages
           (id, conversation_id, seq, role, author_id, platform_message_id, created_at, ui_message)
         VALUES (?, 'c1', 1, 'user', 'u-alice', '7', ?, ?)`,
      )
      .run(saved.id, saved.metadata!.createdAt, JSON.stringify(saved));
    const tables = ['conversations', 'messages', 'segments', 'model_calls', 'tool_calls', 'tasks'];
    const dump = (db: DatabaseSync) =>
      tables.map((table) =>
        db
          .prepare(`SELECT * FROM ${table} ORDER BY rowid`)
          .all()
          .map((row) => ({ ...row })),
      );
    const before = dump(old);
    old.close();

    const storage = openSqliteStorage(path);
    const store = await storage.openConversation('c1');
    expect(await store.segments()).toEqual([
      {
        startSeq: 1,
        startReason: 'first',
        conversationTitle: '读书会',
        createdAt: '2026-10-29T00:00:00.000Z',
        sessionId: expect.stringMatching(uuidV4),
      },
      {
        startSeq: 2,
        startReason: 'idle',
        conversationTitle: '读书会',
        priorSummary: '昨天的摘要',
        createdAt: '2026-10-30T00:00:00.000Z',
        sessionId: expect.stringMatching(uuidV4),
      },
    ]);
    expect((await store.segments()).some((segment) => 'startedBy' in segment)).toBe(false);
    expect(await store.list()).toEqual([saved]);
    storage.close();

    const db = new DatabaseSync(path, { readOnly: true });
    try {
      expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(15);
      expect(dump(db)).toEqual(
        withTaskRefs(
          withSegmentAuthors(before, tables.indexOf('segments')),
          tables.indexOf('tasks'),
        ),
      );
    } finally {
      db.close();
    }
    // 只读打开（导出脚本用）认得版本 15 的库
    expect(readConversations(path)).toEqual([
      { id: 'c1', platform: 'telegram', platformConversationId: '-100', title: '读书会' },
    ]);

    const reopened = openSqliteStorage(path);
    cleanups.push(async () => reopened.close());
    const again = await reopened.openConversation('c1');
    await again.addSegment({
      startSeq: 3,
      startReason: 'manual',
      priorSummary: '手动',
      startedBy: bob,
    });
    expect(await again.clearSegment({ startSeq: 3, startedBy: { name: 'cli-user' } })).toBe(true);
    expect(await again.currentSegment()).toMatchObject({
      startSeq: 3,
      startReason: 'clear',
      startedBy: { name: 'cli-user' },
    });
  });

  it('版本 4 的库：打开时升到版本 15，加任务表与段的执行人两列，已有的数据不变；任务表能用，重新打开后能读回', async () => {
    const dir = await tempDir();
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, 'luoli.db');
    // 版本 4 的库：五张表，各表都有数据
    const old = new DatabaseSync(path);
    old.exec('PRAGMA journal_mode = WAL');
    old.exec(version1Schema);
    old.exec(version2Schema);
    old.exec(version3Schema);
    old.exec(version4Schema);
    old.exec('PRAGMA user_version = 4');
    const saved = message('user', '明早九点提醒我交周报', {
      author: alice,
      platformMessageId: '42',
    });
    old.exec(`
      INSERT INTO conversations (id, platform, platform_conversation_id, title, next_seq, created_at)
        VALUES ('c1', 'telegram', '-100', '读书会', 2, '2026-10-29T00:00:00.000Z');
      INSERT INTO segments
          (id, conversation_id, start_seq, start_reason, conversation_title, prior_summary, created_at)
        VALUES ('s1', 'c1', 1, 'first', '读书会', NULL, '2026-10-29T00:00:00.000Z');
      INSERT INTO model_calls
          (conversation_id, purpose, reply_id, model, started_at, duration_ms, attempts, outcome,
           steps, tool_calls)
        VALUES ('c1', 'reply', 'r0', 'test-model', '2026-10-29T06:00:00.000Z', 900, 1, 'completed',
                1, 0);
      INSERT INTO tool_calls
          (conversation_id, reply_id, tool, step, started_at, duration_ms, outcome, tool_call_id)
        VALUES ('c1', 'r0', 'fetch', 1, '2026-10-29T06:00:00.100Z', 300, 'completed', 'call_1');
    `);
    old
      .prepare(
        `INSERT INTO messages
           (id, conversation_id, seq, role, author_id, platform_message_id, created_at, ui_message)
         VALUES (?, 'c1', 1, 'user', 'u-alice', '42', ?, ?)`,
      )
      .run(saved.id, saved.metadata!.createdAt, JSON.stringify(saved));
    const tables = ['conversations', 'messages', 'segments', 'model_calls', 'tool_calls'];
    const dump = (db: DatabaseSync) =>
      tables.map((table) =>
        db
          .prepare(`SELECT * FROM ${table} ORDER BY rowid`)
          .all()
          .map((row) => ({ ...row })),
      );
    const before = dump(old);
    old.close();

    const storage = openSqliteStorage(path);
    expect(await (await storage.openConversation('c1')).list()).toEqual([saved]);
    const created = await storage.createTask(
      newTask('c1', { source: { author: alice, messageId: saved.id, platformMessageId: '42' } }),
    );
    expect(created.id).toBe(1);
    storage.close();

    const db = new DatabaseSync(path, { readOnly: true });
    try {
      expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(15);
      expect(dump(db)).toEqual(withSegmentAuthors(before, tables.indexOf('segments')));
      expect(
        db
          .prepare("SELECT name FROM sqlite_master WHERE tbl_name = 'tasks' ORDER BY name")
          .all()
          .map((row) => row.name),
      ).toEqual(['tasks', 'tasks_conversation', 'tasks_due', 'tasks_ref']);
    } finally {
      db.close();
    }
    // 只读打开（导出脚本用）认得版本 15 的库
    expect(readConversations(path)).toEqual([
      { id: 'c1', platform: 'telegram', platformConversationId: '-100', title: '读书会' },
    ]);

    const reopened = openSqliteStorage(path);
    cleanups.push(async () => reopened.close());
    expect(await reopened.getTask(1)).toStrictEqual(created);
    expect(await reopened.dueTasks('2026-11-10T01:00:00.000Z')).toStrictEqual([created]);
  });

  it('改过「做什么」和时间的任务：关掉再打开，读出来一样', async () => {
    const dir = await tempDir();
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, 'luoli.db');
    const storage = openSqliteStorage(path);
    const c = await storage.createConversation({ platform: 'web' });
    const created = await storage.createTask(newTask(c));
    const updated = await storage.updateTask(created.id, {
      action: '提醒 Bob 交周报',
      schedule: { kind: 'weekly', weekday: 3, time: '20:00', until: '2027-01-31T15:59:59.999Z' },
      nextDueAt: '2026-11-11T12:00:00.000Z',
    });
    storage.close();

    const reopened = openSqliteStorage(path);
    cleanups.push(async () => reopened.close());
    expect(await reopened.getTask(created.id)).toStrictEqual(updated);
    expect(updated).toMatchObject({
      action: '提醒 Bob 交周报',
      schedule: { kind: 'weekly', weekday: 3, time: '20:00', until: '2027-01-31T15:59:59.999Z' },
    });
  });

  it('版本 3 的库：打开时升到版本 15，旧的工具调用行没有调用 id，新写入的有；都能读回', async () => {
    const dir = await tempDir();
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, 'luoli.db');
    // 版本 3 的库：五张表，已有一行工具调用
    const old = new DatabaseSync(path);
    old.exec('PRAGMA journal_mode = WAL');
    old.exec(version1Schema);
    old.exec(version2Schema);
    old.exec(version3Schema);
    old.exec('PRAGMA user_version = 3');
    old.exec(`
      INSERT INTO conversations (id, platform, next_seq, created_at)
        VALUES ('c1', 'web', 1, '2026-10-29T00:00:00.000Z');
      INSERT INTO tool_calls
          (conversation_id, reply_id, tool, step, started_at, duration_ms, outcome, error,
           output_chars)
        VALUES ('c1', 'r1', 'dice', 1, '2026-10-30T06:02:01.000Z', 120, 'completed', NULL, 11);
    `);
    old.close();

    const storage = openSqliteStorage(path);
    const store = await storage.openConversation('c1');
    await store.recordToolCall(toolCallRow({ toolCallId: 'call_2', durationMs: 40 }));
    storage.close();

    const db = new DatabaseSync(path, { readOnly: true });
    try {
      expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(15);
      expect(
        db
          .prepare('SELECT tool_call_id FROM tool_calls ORDER BY id')
          .all()
          .map((row) => row.tool_call_id),
      ).toEqual([null, 'call_2']);
    } finally {
      db.close();
    }

    const reopened = openSqliteStorage(path);
    cleanups.push(async () => reopened.close());
    const rows = await (await reopened.openConversation('c1')).toolCalls();
    expect(rows).toEqual([toolCallRow(), toolCallRow({ toolCallId: 'call_2', durationMs: 40 })]);
    expect(rows[0]!.toolCallId).toBeUndefined();
  });

  it('版本 2 的库：打开时升到版本 15，旧的模型调用行两列为空，新写入的有值；能写工具调用', async () => {
    const dir = await tempDir();
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, 'luoli.db');
    // 版本 2 的库：四张表，已有一行模型调用
    const old = new DatabaseSync(path);
    old.exec('PRAGMA journal_mode = WAL');
    old.exec(version1Schema);
    old.exec(version2Schema);
    old.exec('PRAGMA user_version = 2');
    old.exec(`
      INSERT INTO conversations (id, platform, next_seq, created_at)
        VALUES ('c1', 'cli', 1, '2026-10-29T00:00:00.000Z');
      INSERT INTO model_calls
          (conversation_id, purpose, reply_id, model, started_at, duration_ms, first_output_ms,
           attempts, outcome, finish_reason, input_tokens, cache_read_tokens, output_tokens,
           reasoning_tokens)
        VALUES ('c1', 'reply', 'r0', 'test-model', '2026-10-29T06:00:00.000Z', 900, 300,
                1, 'completed', 'stop', 50, NULL, 5, NULL);
    `);
    const before = old
      .prepare('SELECT * FROM model_calls')
      .all()
      .map((row) => ({ ...row }));
    old.close();

    const storage = openSqliteStorage(path);
    const store = await storage.openConversation('c1');
    await store.recordCall(call({ steps: 2, toolCalls: 3 }));
    await store.recordToolCall(toolCallRow());
    storage.close();

    const db = new DatabaseSync(path, { readOnly: true });
    try {
      expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(15);
      const rows = db
        .prepare('SELECT * FROM model_calls ORDER BY id')
        .all()
        .map((row) => ({ ...row }));
      expect(rows[0]).toEqual({ ...before[0], steps: null, tool_calls: null });
      expect(rows[1]).toMatchObject({ steps: 2, tool_calls: 3 });
    } finally {
      db.close();
    }

    const reopened = openSqliteStorage(path);
    cleanups.push(async () => reopened.close());
    const calls = await (await reopened.openConversation('c1')).calls();
    expect(calls[0]).toMatchObject({ replyId: 'r0', steps: undefined, toolCalls: undefined });
    expect(calls[1]).toEqual(call({ steps: 2, toolCalls: 3 }));
    expect(await (await reopened.openConversation('c1')).toolCalls()).toEqual([toolCallRow()]);
  });

  it('版本 1 的库：打开时升到版本 15，原有的表与数据不变（段多了执行人两列，都为空），能写模型调用；重新打开后能读回', async () => {
    const dir = await tempDir();
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, 'luoli.db');
    // 版本 1 的库：三张表
    const old = new DatabaseSync(path);
    old.exec('PRAGMA journal_mode = WAL');
    old.exec(version1Schema);
    old.exec('PRAGMA user_version = 1');
    old.exec(`
      INSERT INTO conversations (id, platform, platform_conversation_id, title, next_seq, created_at)
        VALUES ('c1', 'telegram', '-100', '读书会', 3, '2026-10-29T00:00:00.000Z');
      INSERT INTO segments
          (id, conversation_id, start_seq, start_reason, conversation_title, prior_summary, created_at)
        VALUES ('s1', 'c1', 1, 'first', '读书会', NULL, '2026-10-29T00:00:00.000Z'),
               ('s2', 'c1', 2, 'idle', '读书会', '昨天的摘要', '2026-10-30T00:00:00.000Z');
    `);
    const saved = [
      message('user', '早', { author: alice, platformMessageId: '7' }),
      message('assistant', '早上好'),
    ];
    for (const [index, item] of saved.entries()) {
      old
        .prepare(
          `INSERT INTO messages
             (id, conversation_id, seq, role, author_id, platform_message_id, created_at, ui_message)
           VALUES (?, 'c1', ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          item.id,
          index + 1,
          item.role,
          item.metadata?.author?.id ?? null,
          item.metadata?.platformMessageId ?? null,
          item.metadata!.createdAt,
          JSON.stringify(item),
        );
    }
    const dump = (db: DatabaseSync) =>
      ['conversations', 'messages', 'segments'].map((table) =>
        db
          .prepare(`SELECT * FROM ${table} ORDER BY rowid`)
          .all()
          .map((row) => ({ ...row })),
      );
    const before = dump(old);
    old.close();

    const storage = openSqliteStorage(path);
    const store = await storage.openConversation('c1');
    expect(await store.list()).toEqual(saved);
    expect(await store.currentSegment()).toMatchObject({ startSeq: 2, priorSummary: '昨天的摘要' });
    await store.recordCall(call());
    storage.close();

    const db = new DatabaseSync(path, { readOnly: true });
    try {
      expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(15);
      expect(dump(db)).toEqual(withSegmentAuthors(before, 2));
      expect(
        db
          .prepare("SELECT name FROM sqlite_master WHERE tbl_name = 'model_calls' ORDER BY name")
          .all()
          .map((row) => row.name),
      ).toEqual(['model_calls', 'model_calls_conversation', 'model_calls_time']);
    } finally {
      db.close();
    }

    const reopened = openSqliteStorage(path);
    cleanups.push(async () => reopened.close());
    expect(await (await reopened.openConversation('c1')).calls()).toEqual([call()]);
  });

  it('版本 6 的库：打开时升到版本 15，已有的每个任务（进行中、已完成、已取消）都有了互不相同的编号，旧编号是 t 加 id；库里别的数据不变；之后新建的任务没有旧编号；重新打开不再变', async () => {
    const dir = await tempDir();
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, 'luoli.db');
    const before = createVersion6Library(path);

    const storage = openSqliteStorage(path);
    const migrated = await storage.listTasks();
    storage.close();

    expect(migrated.map((task) => [task.id, task.status, task.oldRef])).toEqual([
      [3, 'active', 't3'],
      [7, 'done', 't7'],
      [12, 'cancelled', 't12'],
    ]);
    for (const task of migrated) expect(task.ref).toMatch(refPattern);
    expect(new Set(migrated.map((task) => task.ref)).size).toBe(3);

    const db = new DatabaseSync(path, { readOnly: true });
    try {
      expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(15);
      expect(dumpVersion6Tables(db)).toEqual(
        withSessionIds(
          withTaskRefs(before, version6Tables.indexOf('tasks')),
          version6Tables.indexOf('segments'),
        ),
      );
      expect(db.prepare('SELECT COUNT(*) AS n FROM memories').get()?.n).toBe(0);
      expect(db.prepare('SELECT COUNT(*) AS n FROM memory_backups').get()?.n).toBe(0);
    } finally {
      db.close();
    }

    const reopened = openSqliteStorage(path);
    cleanups.push(async () => reopened.close());
    expect(await reopened.listTasks()).toStrictEqual(migrated);
    for (const task of migrated) {
      expect(await reopened.getTaskByRef(task.ref)).toStrictEqual(task);
    }
    const created = await reopened.createTask(newTask('c1'));
    expect(created.id).toBe(13);
    expect(created).not.toHaveProperty('oldRef');
    expect(migrated.map((task) => task.ref)).not.toContain(created.ref);
    // 只读打开（导出脚本用）认得版本 15 的库
    expect(readConversations(path)).toEqual([
      { id: 'c1', platform: 'telegram', platformConversationId: '-100', title: '读书会' },
    ]);
  });

  it('版本 7 的库：打开时升到版本 15，留底多了「谁动的」一列，以前的留底都是 assistant；记忆和别的数据不变；之后新记的留底照写', async () => {
    const dir = await tempDir();
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, 'luoli.db');
    // 版本 7 的库：留底没有 changed_by 这一列，任务没有 source_plugin，段没有 session_id。
    // 用现在的程序建好、写进数据，再撤回到版本 7
    const storage = openSqliteStorage(path, { newRef: refsFrom('aaaaaa', 'bbbbbb', 'cccccc') });
    const c = await storage.createConversation({ platform: 'web' });
    await storage.addMemory({ conversationId: c, content: '一', by: 'assistant', at: at(9) });
    await storage.addMemory({ conversationId: c, content: '二', by: 'panel', at: at(9) });
    await storage.updateMemory({
      conversationId: c,
      ref: 'aaaaaa',
      content: '一（改过）',
      by: 'assistant',
      backup: true,
      at: at(10),
    });
    await storage.deleteMemories({
      conversationId: c,
      refs: ['bbbbbb'],
      by: 'assistant',
      backup: true,
      at: at(11),
    });
    const memories = await storage.listMemories(c);
    storage.close();
    const old = new DatabaseSync(path);
    downgradeTo(old, 7);
    old.close();

    const migrated = openSqliteStorage(path, { newRef: refsFrom('cccccc') });
    cleanups.push(async () => migrated.close());

    expect(await migrated.listMemories(c)).toStrictEqual(memories);
    expect(
      (await migrated.listMemoryBackups(c)).map((backup) => [
        backup.kind,
        backup.memory.ref,
        backup.changedBy,
      ]),
    ).toEqual([
      ['delete', 'bbbbbb', 'assistant'],
      ['update', 'aaaaaa', 'assistant'],
    ]);
    await migrated.updateMemory({
      conversationId: c,
      ref: 'aaaaaa',
      content: '一（整理改过）',
      by: 'curate',
      backup: true,
      at: at(12),
    });
    expect((await migrated.listMemoryBackups(c))[0]).toMatchObject({
      kind: 'update',
      changedBy: 'curate',
      memory: { ref: 'aaaaaa', content: '一（改过）' },
    });
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(15);
      expect(
        db
          .prepare('PRAGMA table_info(memory_backups)')
          .all()
          .map((row) => row.name),
      ).toEqual(memoryBackupColumns);
    } finally {
      db.close();
    }
  });

  it('版本 8 的库：打开时升到版本 15，任务多了插件名一列，已有的任务没有；之后插件建的任务照写', async () => {
    const dir = await tempDir();
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, 'luoli.db');
    // 版本 8 的库：任务没有 source_plugin，段没有 session_id。用现在的程序建好、写进任务，再撤回到版本 8
    const storage = openSqliteStorage(path);
    const c = await storage.createConversation({ platform: 'web' });
    const before = await storage.createTask(newTask(c));
    storage.close();
    const old = new DatabaseSync(path);
    downgradeTo(old, 8);
    old.close();

    const migrated = openSqliteStorage(path);
    cleanups.push(async () => migrated.close());
    expect(await migrated.getTask(before.id)).toStrictEqual(before);
    const created = await migrated.createTask({
      ...newTask(c),
      source: { author: { name: 'helper' }, messageId: '' },
      plugin: 'helper',
    });
    expect((await migrated.getTask(created.id))?.plugin).toBe('helper');
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(15);
      expect(
        db
          .prepare('PRAGMA table_info(tasks)')
          .all()
          .map((row) => row.name),
      ).toEqual(taskColumns);
    } finally {
      db.close();
    }
  });

  it('版本 6 的库：迁移时生成的编号撞上了就重新生成；一直撞上时迁移整个不生效，库还是版本 6、数据不变', async () => {
    const dir = await tempDir();
    cleanups.push(() => rm(dir, { recursive: true, force: true }));

    const retried = join(dir, 'retried.db');
    createVersion6Library(retried);
    const storage = openSqliteStorage(retried, {
      newRef: refsFrom('aaaaaa', 'aaaaaa', 'bbbbbb', 'aaaaaa', 'bbbbbb', 'cccccc'),
    });
    cleanups.push(async () => storage.close());
    expect((await storage.listTasks()).map((task) => task.ref)).toEqual([
      'aaaaaa',
      'bbbbbb',
      'cccccc',
    ]);

    const failed = join(dir, 'failed.db');
    const before = createVersion6Library(failed);
    expect(() => openSqliteStorage(failed, { newRef: () => 'aaaaaa' })).toThrow('生成编号失败');
    const db = new DatabaseSync(failed, { readOnly: true });
    try {
      expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(6);
      expect(dumpVersion6Tables(db)).toEqual(before);
      expect(
        db
          .prepare("SELECT name FROM sqlite_master WHERE name LIKE 'memor%' OR name = 'tasks_ref'")
          .all(),
      ).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('记忆和留底关掉再打开都还在；记忆、留底的行各列照写入的值', async () => {
    const dir = await tempDir();
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, 'luoli.db');
    const storage = openSqliteStorage(path, { newRef: refsFrom('aaaaaa', 'bbbbbb') });
    const c = await storage.createConversation({ platform: 'web' });
    await storage.addMemory({ conversationId: c, content: '一', by: 'panel', at: at(9) });
    await storage.addMemory({ conversationId: c, content: '二', by: 'assistant', at: at(9) });
    await storage.updateMemory({
      conversationId: c,
      ref: 'aaaaaa',
      content: '一（改过）',
      by: 'assistant',
      backup: true,
      at: at(10),
    });
    const memories = await storage.listMemories(c);
    const backups = await storage.listMemoryBackups(c);
    storage.close();

    const reopened = openSqliteStorage(path);
    cleanups.push(async () => reopened.close());
    expect(await reopened.listMemories(c)).toStrictEqual(memories);
    expect(await reopened.listMemoryBackups(c)).toStrictEqual(backups);

    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const rows = (table: string) =>
        db
          .prepare(`SELECT * FROM ${table} ORDER BY id`)
          .all()
          .map((row) => ({ ...row }));
      expect(rows('memories')).toEqual([
        {
          id: 1,
          conversation_id: c,
          ref: 'aaaaaa',
          content: '一（改过）',
          created_at: at(9),
          updated_at: at(10),
          created_by: 'panel',
          updated_by: 'assistant',
          digest: 0,
          shared: 0,
          own_version: null,
        },
        {
          id: 2,
          conversation_id: c,
          ref: 'bbbbbb',
          content: '二',
          created_at: at(9),
          updated_at: at(9),
          created_by: 'assistant',
          updated_by: 'assistant',
          digest: 0,
          shared: 0,
          own_version: null,
        },
      ]);
      expect(rows('memory_backups')).toEqual([
        {
          id: 1,
          conversation_id: c,
          kind: 'update',
          ref: 'aaaaaa',
          content: '一',
          created_at: at(9),
          updated_at: at(9),
          created_by: 'panel',
          updated_by: 'panel',
          changed_at: at(10),
          changed_by: 'assistant',
          digest: 0,
          join_id: null,
          own_version: null,
        },
      ]);
    } finally {
      db.close();
    }
  });

  it('留底的 id 不重用：最大的那条恢复（删掉）以后，新记的留底也不会拿到它的 id', async () => {
    const dir = await tempDir();
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const storage = openSqliteStorage(join(dir, 'luoli.db'));
    cleanups.push(async () => storage.close());
    const c = await storage.createConversation({ platform: 'web' });
    const memory = await storage.addMemory({ conversationId: c, content: '一', by: 'panel' });
    const update = (content: string) =>
      storage.updateMemory({
        conversationId: c,
        ref: memory.ref,
        content,
        by: 'assistant',
        backup: true,
      });
    await update('二');
    await update('三');
    const [latest] = await storage.listMemoryBackups(c);
    expect(latest!.id).toBe(2);
    await storage.restoreMemoryBackup(c, latest!.id);
    await update('四');

    expect((await storage.listMemoryBackups(c)).map((backup) => backup.id)).toEqual([3, 1]);
  });

  it('docs/queries/usage.sql 的查询在库上能跑通：按本地时区分天，缓存命中率只算报了缓存数的调用', async () => {
    const dir = await tempDir();
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, 'luoli.db');
    const storage = openSqliteStorage(path);
    const group = await storage.openConversation(
      await storage.createConversation({
        platform: 'telegram',
        platformConversationId: '-100',
        title: '读书会',
      }),
    );
    const cli = await storage.openConversation(
      await storage.createConversation({ platform: 'cli' }),
    );
    const noTokens = {
      inputTokens: undefined,
      cacheReadTokens: undefined,
      outputTokens: undefined,
      reasoningTokens: undefined,
    };
    // 上海时间：10-30 10:00、10-31 04:00、10-31 05:00、10-31 09:00
    await group.recordCall(
      call({
        model: 'm1',
        startedAt: '2026-10-30T02:00:00.000Z',
        inputTokens: 100,
        cacheReadTokens: 80,
        outputTokens: 10,
        reasoningTokens: undefined,
      }),
    );
    await group.recordCall(
      call({
        model: 'm1',
        startedAt: '2026-10-30T20:00:00.000Z',
        inputTokens: 200,
        cacheReadTokens: undefined,
        outputTokens: 20,
        reasoningTokens: 5,
      }),
    );
    await group.recordCall(
      call({
        model: 'm1',
        startedAt: '2026-10-30T21:00:00.000Z',
        attempts: 3,
        outcome: 'failed',
        finishReason: undefined,
        ...noTokens,
        error: 'APICallError 429',
      }),
    );
    await cli.recordCall(
      call({
        purpose: 'summary',
        summaryReason: 'idle',
        replyId: undefined,
        model: 'm2',
        startedAt: '2026-10-31T01:00:00.000Z',
        inputTokens: 400,
        cacheReadTokens: 100,
        outputTokens: 30,
        reasoningTokens: 0,
      }),
    );
    // 工具调用：dice 三次（一次超时），search 一次失败
    await group.recordToolCall(toolCallRow({ durationMs: 100, outputChars: 10 }));
    await group.recordToolCall(toolCallRow({ durationMs: 300, outputChars: 30 }));
    await group.recordToolCall(
      toolCallRow({
        startedAt: '2026-10-31T02:00:00.000Z',
        step: 2,
        durationMs: 60_000,
        outcome: 'timeout',
        outputChars: undefined,
      }),
    );
    await cli.recordToolCall(
      toolCallRow({
        tool: 'search',
        startedAt: '2026-10-31T03:00:00.000Z',
        durationMs: 0,
        outcome: 'failed',
        error: 'InvalidToolInputError',
        outputChars: undefined,
      }),
    );
    storage.close();

    // sqlite3 的点命令（表头、对齐）不是 SQL，去掉后按分号分成各条查询
    const source = await readFile(
      new URL('../../../docs/queries/usage.sql', import.meta.url),
      'utf8',
    );
    const queries = source
      .split('\n')
      .filter((line) => !line.startsWith('.'))
      .join('\n')
      .split(';')
      .filter((query) =>
        query.split('\n').some((line) => line.trim() !== '' && !line.trim().startsWith('--')),
      );
    const originalTz = process.env.TZ;
    process.env.TZ = 'Asia/Shanghai';
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const [byDay, byConversation, byModel, failures, byTool, toolFailures] = queries.map(
        (query) =>
          db
            .prepare(query)
            .all()
            .map((row) => ({ ...row })),
      );
      expect(queries).toHaveLength(6);
      expect(byDay).toEqual([
        {
          日期: '2026-10-30',
          调用: 1,
          失败: 0,
          输入: 100,
          缓存命中: 80,
          命中率: 80,
          输出: 10,
          推理: null,
        },
        {
          日期: '2026-10-31',
          调用: 3,
          失败: 1,
          输入: 600,
          缓存命中: 100,
          命中率: 25,
          输出: 50,
          推理: 5,
        },
      ]);
      expect(byConversation).toEqual([
        { 平台: 'cli', 标题: null, 调用: 1, 输入: 400, 命中率: 25, 输出: 30 },
        { 平台: 'telegram', 标题: '读书会', 调用: 3, 输入: 300, 命中率: 80, 输出: 30 },
      ]);
      expect(byModel).toEqual([
        { 模型: 'm2', 调用: 1, 输入: 400, 命中率: 25, 输出: 30 },
        { 模型: 'm1', 调用: 3, 输入: 300, 命中率: 80, 输出: 30 },
      ]);
      expect(failures).toEqual([
        {
          时间: '2026-10-31 05:00:00',
          标题: '读书会',
          用途: 'reply',
          错误: 'APICallError 429',
          请求: 3,
        },
      ]);
      expect(byTool).toEqual([
        { 工具: 'dice', 调用: 3, 失败: 0, 超时: 1, 平均耗时: 20133, 平均长度: 20, 最大长度: 30 },
        {
          工具: 'search',
          调用: 1,
          失败: 1,
          超时: 0,
          平均耗时: 0,
          平均长度: null,
          最大长度: null,
        },
      ]);
      expect(toolFailures).toEqual([
        {
          时间: '2026-10-31 11:00:00',
          标题: null,
          工具: 'search',
          步: 1,
          结果: 'failed',
          错误: 'InvalidToolInputError',
          耗时: 0,
        },
        {
          时间: '2026-10-31 10:00:00',
          标题: '读书会',
          工具: 'dice',
          步: 2,
          结果: 'timeout',
          错误: null,
          耗时: 60_000,
        },
      ]);
    } finally {
      db.close();
      if (originalTz === undefined) delete process.env.TZ;
      else process.env.TZ = originalTz;
    }
  });
});

/** 升到版本 13 之后，dump 出来的各表里，会话那张表的每一行多了一列，都没有用合并后的那份记忆；其余照旧 */
function withOwnMemory(
  tables: Array<Array<Record<string, unknown>>>,
): Array<Array<Record<string, unknown>>> {
  return tables.map((rows) =>
    rows.map((row) => ('next_seq' in row ? { ...row, shared_memory: 0 } : row)),
  );
}

/**
 * 从版本 10 之前升到现在的版本之后，dump 出来的各表里，段那张表（第 index 张）的每一行多了 session id 一列（UUID v4），
 * 会话的见 withOwnMemory；其余照旧
 */
function withSessionIds(
  tables: Array<Array<Record<string, unknown>>>,
  index: number,
): Array<Array<Record<string, unknown>>> {
  return withOwnMemory(tables).map((rows, i) =>
    i === index ? rows.map((row) => ({ ...row, session_id: expect.stringMatching(uuidV4) })) : rows,
  );
}

/**
 * 从版本 6 之前升到现在的版本之后，dump 出来的各表里，段那张表（第 index 张）的每一行多了执行人两列（版本 6），
 * 都为空；还多了 session id（版本 10，见 withSessionIds）；其余照旧
 */
function withSegmentAuthors(
  tables: Array<Array<Record<string, unknown>>>,
  index: number,
): Array<Array<Record<string, unknown>>> {
  return withSessionIds(
    tables.map((rows, i) =>
      i === index ? rows.map((row) => ({ ...row, started_by: null, started_by_id: null })) : rows,
    ),
    index,
  );
}

/**
 * 升到现在的版本之后，dump 出来的各表里，任务那张表（第 index 张）的每一行多了编号两列（版本 7）：编号是
 * 6 位小写十六进制，旧编号是 t 加 id；还多了插件名一列（版本 9），以前的任务都是空的；其余照旧
 */
function withTaskRefs(
  tables: Array<Array<Record<string, unknown>>>,
  index: number,
): Array<Array<Record<string, unknown>>> {
  return tables.map((rows, i) =>
    i === index
      ? rows.map((row) => ({
          ...row,
          ref: expect.stringMatching(/^[0-9a-f]{6}$/),
          old_ref: `t${String(row.id)}`,
          source_plugin: null,
        }))
      : rows,
  );
}

// 版本 6 的库里的表（迁移到版本 7 时只给任务表加列，另建两张新表）
const version6Tables = [
  'conversations',
  'messages',
  'segments',
  'model_calls',
  'tool_calls',
  'tasks',
] as const;

/** 各表的全部行，按 version6Tables 的次序 */
function dumpVersion6Tables(db: DatabaseSync): Array<Array<Record<string, unknown>>> {
  return version6Tables.map((table) =>
    db
      .prepare(`SELECT * FROM ${table} ORDER BY rowid`)
      .all()
      .map((row) => ({ ...row })),
  );
}

/**
 * 造一个版本 6 的库：一个群，一条消息、两段、一次模型调用、
 * 一次工具调用，三个任务（id 3 进行中、7 已完成、12 已取消，中间的 id 删掉过）。返回各表的行
 */
function createVersion6Library(path: string): Array<Array<Record<string, unknown>>> {
  const old = new DatabaseSync(path);
  try {
    old.exec('PRAGMA journal_mode = WAL');
    old.exec(version1Schema);
    old.exec(version2Schema);
    old.exec(version3Schema);
    old.exec(version4Schema);
    old.exec(version5Schema);
    old.exec(version6Schema);
    old.exec('PRAGMA user_version = 6');
    old.exec(`
      INSERT INTO conversations (id, platform, platform_conversation_id, title, next_seq, created_at)
        VALUES ('c1', 'telegram', '-100', '读书会', 2, '2026-10-29T00:00:00.000Z');
      INSERT INTO segments
          (id, conversation_id, start_seq, start_reason, conversation_title, prior_summary,
           created_at, started_by, started_by_id)
        VALUES ('s1', 'c1', 1, 'first', '读书会', NULL, '2026-10-29T00:00:00.000Z', NULL, NULL),
               ('s2', 'c1', 2, 'clear', '读书会', NULL, '2026-11-14T07:02:00.000Z', 'Bob', 'u-bob');
      INSERT INTO model_calls
          (conversation_id, purpose, reply_id, model, started_at, duration_ms, attempts, outcome,
           steps, tool_calls)
        VALUES ('c1', 'reply', 'r0', 'test-model', '2026-10-29T06:00:00.000Z', 900, 1, 'completed',
                1, 1);
      INSERT INTO tool_calls
          (conversation_id, reply_id, tool, step, started_at, duration_ms, outcome, tool_call_id)
        VALUES ('c1', 'r0', 'create_task', 1, '2026-10-29T06:00:00.100Z', 30, 'completed', 'call_1');
      INSERT INTO tasks
          (id, conversation_id, action, schedule, source_author_id, source_author_name,
           source_message_id, source_platform_message_id, status, next_due_at, last_due_at,
           due_count, created_at, ended_at)
        VALUES
          (3, 'c1', '每天说说天气', '{"kind":"daily","time":"08:00"}', 'u-alice', 'Alice', 'm-1',
           '7', 'active', '2026-12-05T00:00:00.000Z', '2026-12-04T00:00:00.000Z', 30,
           '2026-11-01T00:00:00.000Z', NULL),
          (7, 'c1', '提醒交周报', '{"kind":"once","at":"2026-11-10T01:00:00.000Z"}', NULL, '网页用户',
           'm-2', NULL, 'done', NULL, '2026-11-10T01:00:00.000Z', 1, '2026-11-09T00:00:00.000Z',
           '2026-11-10T01:00:00.000Z'),
          (12, 'c1', '盯着天气预警', '{"kind":"monitor","monitor":{"service":"qweather"}}', 'u-bob',
           'Bob', 'm-3', '9', 'cancelled', NULL, NULL, 0, '2026-11-20T00:00:00.000Z',
           '2026-11-21T00:00:00.000Z');
    `);
    const saved = message('user', '早', { author: alice, platformMessageId: '7' });
    old
      .prepare(
        `INSERT INTO messages
           (id, conversation_id, seq, role, author_id, platform_message_id, created_at, ui_message)
         VALUES (?, 'c1', 1, 'user', 'u-alice', '7', ?, ?)`,
      )
      .run(saved.id, saved.metadata!.createdAt, JSON.stringify(saved));
    return dumpVersion6Tables(old);
  } finally {
    old.close();
  }
}

// 表结构版本 6 加的段的执行人两列，接在 version5Schema 之后
const version6Schema = `
ALTER TABLE segments ADD COLUMN started_by    TEXT;
ALTER TABLE segments ADD COLUMN started_by_id TEXT;
`;

// 表结构版本 5 加的任务表，接在 version4Schema 之后
const version5Schema = `
CREATE TABLE tasks (
  id                         INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id            TEXT NOT NULL REFERENCES conversations(id),
  action                     TEXT NOT NULL,
  schedule                   TEXT NOT NULL,
  source_author_id           TEXT,
  source_author_name         TEXT NOT NULL,
  source_message_id          TEXT NOT NULL,
  source_platform_message_id TEXT,
  status                     TEXT NOT NULL,
  next_due_at                TEXT,
  last_due_at                TEXT,
  due_count                  INTEGER NOT NULL DEFAULT 0,
  created_at                 TEXT NOT NULL,
  ended_at                   TEXT
);
CREATE INDEX tasks_due          ON tasks(status, next_due_at);
CREATE INDEX tasks_conversation ON tasks(conversation_id, status);
`;

// 表结构版本 4 加的工具调用 id，接在 version3Schema 之后
const version4Schema = `
ALTER TABLE tool_calls ADD COLUMN tool_call_id TEXT;
`;

// 表结构版本 3 加的工具调用表与模型调用表的两列，接在 version2Schema 之后
const version3Schema = `
ALTER TABLE model_calls ADD COLUMN steps      INTEGER;
ALTER TABLE model_calls ADD COLUMN tool_calls INTEGER;

CREATE TABLE tool_calls (
  id              INTEGER PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id),
  reply_id        TEXT NOT NULL,
  tool            TEXT NOT NULL,
  step            INTEGER NOT NULL,
  started_at      TEXT NOT NULL,
  duration_ms     INTEGER NOT NULL,
  outcome         TEXT NOT NULL,
  error           TEXT,
  output_chars    INTEGER
);
CREATE INDEX tool_calls_time ON tool_calls(started_at);
CREATE INDEX tool_calls_tool ON tool_calls(tool, started_at);
`;

// 表结构版本 1 的建表语句，用来造一个旧库
// 表结构版本 2 加的模型调用表，接在 version1Schema 之后，用来造一个版本 2 的库
const version2Schema = `
CREATE TABLE model_calls (
  id                INTEGER PRIMARY KEY,
  conversation_id   TEXT NOT NULL REFERENCES conversations(id),
  purpose           TEXT NOT NULL,
  summary_reason    TEXT,
  reply_id          TEXT,
  model             TEXT NOT NULL,
  started_at        TEXT NOT NULL,
  duration_ms       INTEGER NOT NULL,
  first_output_ms   INTEGER,
  attempts          INTEGER NOT NULL,
  outcome           TEXT NOT NULL,
  finish_reason     TEXT,
  input_tokens      INTEGER,
  cache_read_tokens INTEGER,
  output_tokens     INTEGER,
  reasoning_tokens  INTEGER,
  error             TEXT
);
CREATE INDEX model_calls_time         ON model_calls(started_at);
CREATE INDEX model_calls_conversation ON model_calls(conversation_id, started_at);
`;

const version1Schema = `
CREATE TABLE conversations (
  id                       TEXT PRIMARY KEY,
  platform                 TEXT NOT NULL,
  platform_conversation_id TEXT,
  title                    TEXT,
  next_seq                 INTEGER NOT NULL DEFAULT 1,
  created_at               TEXT NOT NULL
);
CREATE UNIQUE INDEX conversations_platform
  ON conversations(platform, platform_conversation_id) WHERE platform_conversation_id IS NOT NULL;

CREATE TABLE messages (
  id                  TEXT PRIMARY KEY,
  conversation_id     TEXT NOT NULL REFERENCES conversations(id),
  seq                 INTEGER NOT NULL,
  role                TEXT NOT NULL,
  author_id           TEXT,
  platform_message_id TEXT,
  created_at          TEXT NOT NULL,
  ui_message          TEXT NOT NULL
);
CREATE UNIQUE INDEX messages_order    ON messages(conversation_id, seq);
CREATE UNIQUE INDEX messages_platform ON messages(conversation_id, platform_message_id)
  WHERE platform_message_id IS NOT NULL;

CREATE TABLE segments (
  id                 TEXT PRIMARY KEY,
  conversation_id    TEXT NOT NULL REFERENCES conversations(id),
  start_seq          INTEGER NOT NULL,
  start_reason       TEXT NOT NULL,
  conversation_title TEXT,
  prior_summary      TEXT,
  created_at         TEXT NOT NULL
);
CREATE UNIQUE INDEX segments_order ON segments(conversation_id, start_seq);
`;

describe('只读读出会话（readConversations）', () => {
  it('按建立先后读出全部会话与平台；库文件的内容与修改时间不变', async () => {
    const dir = await tempDir();
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, 'luoli.db');
    const storage = openSqliteStorage(path);
    const group = await storage.createConversation({
      platform: 'telegram',
      platformConversationId: '-1001',
      title: '读书会',
    });
    const cli = await storage.createConversation({ platform: 'cli' });
    storage.close();
    const before = { bytes: await readFile(path), mtime: (await stat(path)).mtimeMs };

    const conversations = readConversations(path);

    expect(conversations).toEqual([
      { id: group, platform: 'telegram', platformConversationId: '-1001', title: '读书会' },
      { id: cli, platform: 'cli', platformConversationId: undefined, title: undefined },
    ]);
    expect({ bytes: await readFile(path), mtime: (await stat(path)).mtimeMs }).toEqual(before);
  });

  it('文件不存在时报错，不建文件；版本不一致时报错', async () => {
    const dir = await tempDir();
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const missing = join(dir, 'missing.db');

    expect(() => readConversations(missing)).toThrow();
    expect(await readdir(dir)).toEqual([]);

    const old = join(dir, 'old.db');
    const db = new DatabaseSync(old);
    db.exec(version1Schema);
    db.exec('PRAGMA user_version = 1');
    db.close();
    expect(() => readConversations(old)).toThrow('请先启动一次核心服务');
  });
});
