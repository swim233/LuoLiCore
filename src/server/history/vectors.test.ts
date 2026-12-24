import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import {
  openSqliteStorage,
  type Logger,
  type Message,
  type MessageMetadata,
  type Storage,
} from '../../core/index.js';
import { closeAll, serve } from '../../net/test-server.js';
import { observeStorage } from '../observed-storage.js';
import type { SettingValues } from '../settings/definitions.js';
import { embeddingConfigOf, type EmbeddingConfig } from './embedding.js';
import { createHistoryIndex, type HistoryIndex } from './indexer.js';
import { openSearchDb, type SearchDb } from './search-db.js';
import type { VectorTiming } from './vectors.js';

// 语义检索的向量在后台怎么算（vectors.ts）：真核心存储（SQLite）、真 search.db、本地的假向量服务（按文字算出确定的
// 向量，能让它出错、挂着、回不是向量的东西）。请求经装着的 SDK 发出，和服务里一样

afterEach(closeAll);
const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

// ─── 假的向量服务 ───────────────────────────────────────────────────────

type Mode =
  | { kind: 'ok' }
  | { kind: 'status'; code: number; body?: string }
  | { kind: 'hang' }
  | { kind: 'drop' }
  | { kind: 'garbage' };

/** 一段文字的向量：sha256 的前 6 个字节（再加一，不会全是 0），没归一化 */
const vectorOf = (text: string) =>
  [...createHash('sha256').update(text).digest().subarray(0, 6)].map((b) => b + 1);

async function embeddingServer() {
  const calls: Array<{ model: string; input: string[]; at: number; auth?: string }> = [];
  /**
   * hangAfter：回了这么多次以后的请求都挂着；reject：一批里有文字含着它的就整批回 400（像 LiteRT-LM 对超长的输入）
   */
  const state: {
    mode: Mode;
    closedEarly: number;
    hangAfter?: number;
    reject?: string;
    /** 一批比这么多块多时挂着（慢的服务：一批做不完） */
    hangAbove?: number;
    /** 每收到一个请求时叫一次 */
    onRequest?: () => void;
  } = {
    mode: { kind: 'ok' },
    closedEarly: 0,
  };
  const server = await serve((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString()));
    request.on('end', () => {
      const parsed = JSON.parse(body) as { model: string; input: string[] };
      calls.push({
        model: parsed.model,
        input: parsed.input,
        at: Date.now(),
        ...(request.headers.authorization ? { auth: request.headers.authorization } : {}),
      });
      state.onRequest?.();
      const mode: Mode =
        (state.hangAfter !== undefined && calls.length > state.hangAfter) ||
        (state.hangAbove !== undefined && parsed.input.length > state.hangAbove)
          ? { kind: 'hang' }
          : state.mode;
      if (mode.kind === 'drop') {
        request.socket.destroy();
        return;
      }
      if (mode.kind === 'hang') {
        response.on('close', () => {
          if (!response.writableEnded) state.closedEarly++;
        });
        return;
      }
      const reject = state.reject;
      if (reject !== undefined && parsed.input.some((text) => text.includes(reject))) {
        response.writeHead(400, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: { message: 'input exceeds maximum length' } }));
        return;
      }
      if (mode.kind === 'status') {
        response.writeHead(mode.code, { 'content-type': 'application/json' });
        response.end(mode.body ?? JSON.stringify({ error: { message: '服务出错了' } }));
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify(
          mode.kind === 'garbage'
            ? { data: [{ embedding: 'not a vector' }] }
            : {
                object: 'list',
                model: parsed.model,
                data: parsed.input.map((text, index) => ({
                  object: 'embedding',
                  index,
                  embedding: vectorOf(text),
                })),
                usage: { prompt_tokens: 1, total_tokens: 1 },
              },
        ),
      );
    });
  });
  const inputs = () => calls.flatMap((call) => call.input);
  return { baseURL: `${server.origin}/v1`, calls, inputs, state };
}

/** 照设置的写法建配置（文档前缀不给时用默认的） */
function configOf(
  baseURL: string,
  model: string,
  { documentPrefix = 'title: none | text:', queryPrefix = 'task: search result | query:' } = {},
): EmbeddingConfig {
  return embeddingConfigOf({
    LUOLI_EMBEDDING_BASE_URL: baseURL,
    LUOLI_EMBEDDING_MODEL: model,
    LUOLI_EMBEDDING_QUERY_PREFIX: queryPrefix,
    LUOLI_EMBEDDING_DOCUMENT_PREFIX: documentPrefix,
  } as SettingValues)!;
}

// ─── 合成的会话 ─────────────────────────────────────────────────────────

type LogEntry = { level: string; msg: string; fields: Record<string, unknown> };
/** loggedAt：某一种日志各是什么时候写的（毫秒） */
function recordingLogger(): {
  logger: Logger;
  entries: LogEntry[];
  loggedAt: (msg: string) => number[];
} {
  const entries: LogEntry[] = [];
  const times: number[] = [];
  const record = (level: string) => (fields: object, msg: string) => {
    entries.push({ level, msg, fields: fields as Record<string, unknown> });
    times.push(Date.now());
  };
  return {
    logger: { info: record('info'), warn: record('warn'), error: record('error') },
    entries,
    loggedAt: (msg) => times.filter((_, index) => entries[index]!.msg === msg),
  };
}

let clock = Date.parse('2026-12-01T02:00:00.000Z');
const tick = () => new Date((clock += 60_000)).toISOString();
let ids = 0;
const message = (
  role: Message['role'],
  text: string,
  metadata: Partial<MessageMetadata> = {},
): Message => ({
  id: `m${++ids}`,
  role,
  parts: text === '' ? [] : [{ type: 'text', text }],
  metadata: { createdAt: tick(), ...metadata },
});
const said = (text: string, name = '小明') => message('user', text, { author: { id: name, name } });
const you = (text: string) => message('assistant', text);
const many = (n: number, prefix = '闲聊') =>
  Array.from({ length: n }, (_, i) => said(`${prefix}${i}`, i % 2 ? '小红' : '小明'));

type Entry = Message | 'segment';

/** 一个会话照 entries 写进存储（'segment' 在这里开新的一段）；observed 时经包过的存储写（索引收得到通知） */
async function conversation(storage: Storage, entries: Entry[]) {
  const id = await storage.createConversation({
    platform: 'telegram',
    platformConversationId: `-${++ids}`,
  });
  const store = await storage.openConversation(id);
  for (const entry of entries) {
    if (entry === 'segment') {
      const startSeq = ((await store.last())?.seq ?? 0) + 1;
      expect(await store.addSegment({ startSeq, startReason: 'idle', priorSummary: '摘要' })).toBe(
        true,
      );
    } else {
      await store.add(entry);
    }
  }
  return { id, store };
}

const fast: VectorTiming = {
  batchSize: 4,
  batchTimeoutMs: 300,
  retryFirstMs: 60,
  retryMaxMs: 240,
  rowsPerRead: 3,
};

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'luoli-vectors-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * 临时目录里的真核心存储和 search.db；索引的向量服务配置是 state.config（setConfig 改它并叫索引重来）。
 * open() 在同一个目录里再开一份（模拟重启）。wrap 包一层索引读的核心存储，wrapDb 包一层索引用的 search.db
 */
function setup({
  config,
  timing = fast,
  dir = tempDir(),
  wrap = (inner) => inner,
  wrapDb = (inner) => inner,
  redact,
}: {
  config?: EmbeddingConfig;
  timing?: VectorTiming;
  dir?: string;
  wrap?: (storage: Storage) => Storage;
  wrapDb?: (db: SearchDb) => SearchDb;
  redact?: (text: string) => string;
} = {}) {
  const storage = openSqliteStorage(join(dir, 'luoli.db'));
  cleanups.push(() => storage.close());
  const state: { config: EmbeddingConfig | undefined } = { config };
  const { logger, entries, loggedAt } = recordingLogger();
  const open = () => {
    const db = openSearchDb(join(dir, 'search.db'));
    const index = createHistoryIndex({
      db: wrapDb(db),
      storage: wrap(storage),
      logger,
      embedding: { config: () => state.config, timing, ...(redact ? { redact } : {}) },
    });
    cleanups.push(() => index.close());
    return { db, index };
  };
  const { db, index } = open();
  const observed = observeStorage(storage, (change) => index.onChange(change));
  const setConfig = (next: EmbeddingConfig | undefined, target: HistoryIndex = index) => {
    state.config = next;
    target.vectors.configChanged();
  };
  /** 对账、算完 */
  const ready = async (target: HistoryIndex = index) => {
    await target.reconcile();
    await target.vectors.idle();
  };
  /** 通知都同步完、算完 */
  const settle = async () => {
    await index.settled();
    await index.vectors.idle();
  };
  return {
    dir,
    storage,
    observed,
    db,
    index,
    state,
    entries,
    loggedAt,
    setConfig,
    ready,
    settle,
    open,
  };
}

/** 一个会话里存着的块：序号区间、是不是她的回复块，照第一条排 */
const chunkRanges = (db: SearchDb, conversationId: string) =>
  db.vectors
    .chunks(conversationId)
    .map(({ first, last, assistant }) => [first, last, assistant] as const)
    .sort((a, b) => a[0] - b[0] || Number(a[2]) - Number(b[2]));

/**
 * 让真的 search.db 写新的片段时出错（另一个连接装一个触发器）：when 是对着新的一行（NEW）的条件，不给时都出错。返回
 * 修好它的办法
 */
function breakChunks(dir: string, when = 'TRUE', error = 'disk I/O error'): () => void {
  const run = (sql: string) => {
    const raw = new DatabaseSync(join(dir, 'search.db'));
    raw.exec(sql);
    raw.close();
  };
  run(`CREATE TRIGGER broken BEFORE INSERT ON chunks WHEN ${when}
       BEGIN SELECT RAISE(ABORT, '${error}'); END`);
  return () => run('DROP TRIGGER broken');
}
/** 触发器的条件：这个会话的片段 */
const chunkOfConversation = (id: string) =>
  `NEW.conversation = (SELECT key FROM conversations WHERE id = '${id}')`;

const waitFor = async (check: () => boolean, ms = 3000) => {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('等待超时');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

// ─── 设置 ───────────────────────────────────────────────────────────────

describe('配置', () => {
  it('启动对账做完、后台开始切之前：状态是正在算（不是可用、0 个片段）', async () => {
    const server = await embeddingServer();
    const kit = setup({ config: configOf(server.baseURL, 'eg2') });
    await conversation(kit.storage, [...many(3), 'segment', said('现在')]);
    expect(kit.index.vectors.status()?.vectors).toEqual({ state: 'computing', done: 0, total: 0 });
    await kit.ready();
    expect(kit.index.vectors.status()?.vectors).toEqual({ state: 'ready', total: 1 });
  });

  it('未启用（地址、模型没填全）时不切、不请求，状态是未启用；填全以后开始算', async () => {
    const server = await embeddingServer();
    const kit = setup();
    const { id } = await conversation(kit.storage, [...many(3), 'segment', said('现在')]);
    await kit.ready();

    expect(server.calls).toHaveLength(0);
    expect(kit.db.vectors.chunks(id)).toEqual([]);
    expect(kit.index.vectors.status()).toEqual({ messages: 4, vectors: { state: 'disabled' } });

    kit.setConfig(configOf(server.baseURL, 'eg2'));
    await kit.settle();
    expect(server.calls).toHaveLength(1);
    expect(server.calls[0]!.model).toBe('eg2');
    expect(kit.index.vectors.status()).toEqual({
      messages: 4,
      vectors: { state: 'ready', total: 1 },
    });
  });

  it('文档前缀和块的文字之间隔一个空格；前缀是空的时只有文字；key 带在请求头里', async () => {
    const server = await embeddingServer();
    const prefixed = setup({ config: configOf(server.baseURL, 'eg2') });
    await conversation(prefixed.storage, [said('周六去爬山吗'), said('去', '小红'), 'segment']);
    await prefixed.ready();
    expect(server.inputs()).toEqual(['title: none | text: 小明：周六去爬山吗\n小红：去']);

    server.calls.length = 0;
    const bare = setup({
      config: { ...configOf(server.baseURL, 'eg2', { documentPrefix: '' }), apiKey: 'sk-embed-1' },
    });
    await conversation(bare.storage, [said('周六去爬山吗'), 'segment']);
    await bare.ready();
    expect(server.inputs()).toEqual(['小明：周六去爬山吗']);
    expect(server.calls[0]!.auth).toBe('Bearer sk-embed-1');
  });
});

// ─── 切小段 ─────────────────────────────────────────────────────────────

describe('切小段', () => {
  it('每一段单独切，块不跨段；当前段不切；她的回复单独成块；空的回复不算', async () => {
    const server = await embeddingServer();
    const kit = setup({ config: configOf(server.baseURL, 'eg2') });
    const { id } = await conversation(kit.storage, [
      ...many(5), // 1–5
      you('好的'), // 6
      you(''), // 7：不进表
      'segment',
      ...many(10, '第二段'), // 8–17
      'segment',
      ...many(3, '当前'), // 18–20
    ]);
    await kit.ready();

    expect(chunkRanges(kit.db, id)).toEqual([
      [1, 5, false],
      [6, 6, true],
      [8, 15, false],
      [12, 17, false],
    ]);
    expect(server.inputs().some((text) => text.includes('当前'))).toBe(false);
    expect(server.inputs()).toContain('title: none | text: 你：好的');
  });
});

// ─── 什么时候算 ─────────────────────────────────────────────────────────

describe('什么时候算', () => {
  it('切了新段以后算刚结束的那一段；当前段里的消息不算，也不开一轮', async () => {
    const server = await embeddingServer();
    const kit = setup({ config: configOf(server.baseURL, 'eg2') });
    const { id } = await conversation(kit.observed, [said('一'), said('二')]);
    await kit.ready();
    await kit.settle();
    const store = await kit.observed.openConversation(id);
    await store.add(said('还在当前段'));
    await kit.settle();
    expect(server.calls).toHaveLength(0);
    expect(kit.entries.filter((entry) => entry.msg === 'search.vectors_started')).toEqual([]);

    await store.addSegment({ startSeq: 4, startReason: 'idle', priorSummary: '摘要' });
    await store.add(said('三'));
    await store.add(said('四'));
    await kit.settle();

    expect(chunkRanges(kit.db, id)).toEqual([[1, 3, false]]);
    expect(server.inputs()).toEqual(['title: none | text: 小明：一\n小明：二\n小明：还在当前段']);
    expect(kit.entries.filter((entry) => entry.msg === 'search.vectors_started')).toHaveLength(1);
  });

  it('启动时补缺的：重启以后已经算过的不再算，停机期间多出来的段补上；不是已经结束的段的块删掉', async () => {
    const server = await embeddingServer();
    const config = configOf(server.baseURL, 'eg2');
    const kit = setup({ config });
    const { id, store } = await conversation(kit.storage, [...many(6), 'segment', said('现在')]);
    await kit.ready();
    expect(server.calls).toHaveLength(1);
    // 库里多一块落在以后的当前段里的（如换过主库）
    kit.db.vectors.replace(id, 9, [], [{ first: 9, last: 9, assistant: false, hash: 'stray' }]);
    kit.index.close();

    // 停机期间：又切了一段（直接写存储，没有通知）
    await store.add(said('又一条'));
    await store.addSegment({ startSeq: 9, startReason: 'idle', priorSummary: '摘要' });
    const again = kit.open();
    await kit.ready(again.index);

    expect(server.calls).toHaveLength(2);
    expect(server.calls[1]!.input).toEqual(['title: none | text: 小明：现在\n小明：又一条']);
    expect(chunkRanges(again.db, id)).toEqual([
      [1, 6, false],
      [7, 8, false],
    ]);
    expect(again.index.vectors.status()?.vectors).toEqual({ state: 'ready', total: 2 });
  });

  it('编辑已经结束的段里的消息：它所在的块重算，别的块不动；编辑当前段里的不算', async () => {
    const server = await embeddingServer();
    const kit = setup({ config: configOf(server.baseURL, 'eg2') });
    const messages = many(12);
    const current = said('现在');
    const { id } = await conversation(kit.observed, [...messages, 'segment', current]);
    await kit.ready();
    expect(chunkRanges(kit.db, id)).toEqual([
      [1, 8, false],
      [5, 12, false],
    ]);
    const before = server.calls.length;

    const store = await kit.observed.openConversation(id);
    const edited = messages[1]!; // 第 2 条，只在第一块里
    await store.update(edited.id, (stored) => ({
      ...stored,
      parts: [{ type: 'text', text: '改过的话' }],
    }));
    await kit.settle();

    const after = server.calls.slice(before).flatMap((call) => call.input);
    expect(after).toHaveLength(1);
    expect(after[0]).toContain('改过的话');
    expect(chunkRanges(kit.db, id)).toEqual([
      [1, 8, false],
      [5, 12, false],
    ]);
    expect(kit.index.vectors.status()?.vectors).toEqual({ state: 'ready', total: 2 });

    await store.update(current.id, (stored) => ({
      ...stored,
      parts: [{ type: 'text', text: '改过的现在' }],
    }));
    await kit.settle();
    expect(server.calls.slice(before).flatMap((call) => call.input)).toHaveLength(1);
  });

  it('编辑写进了检索表、接着合并全文索引出错：它所在的段照样重新切', async () => {
    const server = await embeddingServer();
    let broken = false;
    const kit = setup({
      config: configOf(server.baseURL, 'eg2'),
      wrapDb: (inner) => ({
        ...inner,
        merge(pages) {
          if (broken) throw new Error('database or disk is full');
          inner.merge(pages);
        },
      }),
    });
    const messages = many(3);
    const { id } = await conversation(kit.observed, [...messages, 'segment', said('现在')]);
    await kit.ready();

    broken = true;
    const store = await kit.observed.openConversation(id);
    await store.update(messages[0]!.id, (stored) => ({
      ...stored,
      parts: [{ type: 'text', text: '改过的话' }],
    }));
    await kit.settle();
    expect(kit.loggedAt('search.sync_failed')).toHaveLength(1);
    expect(server.inputs().at(-1)).toContain('改过的话');
    expect(kit.index.vectors.status()?.vectors).toEqual({ state: 'ready', total: 1 });
  });

  it('编辑让块的划分变了：照新的划分，旧的块连同向量删掉', async () => {
    const server = await embeddingServer();
    const kit = setup({ config: configOf(server.baseURL, 'eg2') });
    const messages = many(3);
    const { id } = await conversation(kit.observed, [...messages, 'segment', said('现在')]);
    await kit.ready();
    expect(chunkRanges(kit.db, id)).toEqual([[1, 3, false]]);

    // 第一条改成空的：不进表，块变成第 2、3 两条
    const store = await kit.observed.openConversation(id);
    await store.update(messages[0]!.id, (stored) => ({ ...stored, parts: [] }));
    await kit.settle();
    expect(chunkRanges(kit.db, id)).toEqual([[2, 3, false]]);
    expect(kit.db.vectors.counts(configOf(server.baseURL, 'eg2').fingerprint)).toEqual({
      total: 1,
      done: 1,
      skipped: 0,
    });
  });
});

// ─── 配置改了 ───────────────────────────────────────────────────────────

describe('配置改了', () => {
  it('地址、模型、文档前缀一改：照新的重算；改回原来的直接用；最近两份以外的向量删掉；只改查询前缀不算', async () => {
    const server = await embeddingServer();
    const a = configOf(server.baseURL, 'model-a');
    const kit = setup({ config: a });
    await conversation(kit.storage, [...many(12), you('好'), 'segment', said('现在')]);
    await kit.ready();
    const per = server.inputs().length;
    expect(per).toBe(3);

    const b = configOf(server.baseURL, 'model-b');
    kit.setConfig(b);
    await kit.settle();
    expect(server.calls.at(-1)!.model).toBe('model-b');
    expect(server.inputs()).toHaveLength(per * 2);
    expect(kit.db.vectors.counts(b.fingerprint)).toEqual({ total: 3, done: 3, skipped: 0 });

    // 改回 a：没删掉的直接用
    kit.setConfig(a);
    await kit.settle();
    expect(server.inputs()).toHaveLength(per * 2);
    expect(kit.index.vectors.status()?.vectors).toEqual({ state: 'ready', total: 3 });

    // 只改查询前缀：不影响已存的向量
    kit.setConfig(configOf(server.baseURL, 'model-a', { queryPrefix: 'query:' }));
    await kit.settle();
    expect(server.inputs()).toHaveLength(per * 2);

    // 文档前缀改了算新的配置；这时 a、c 是最近的两份，b 的向量删掉
    const c = configOf(server.baseURL, 'model-a', { documentPrefix: 'doc:' });
    kit.setConfig(c);
    await kit.settle();
    expect(server.inputs()).toHaveLength(per * 3);
    expect(server.inputs().at(-1)!.startsWith('doc: ')).toBe(true);
    expect(kit.db.vectors.counts(b.fingerprint).done).toBe(0);
    expect(kit.db.vectors.counts(a.fingerprint).done).toBe(3);
  });
});

// ─── 失败、退避、退出 ───────────────────────────────────────────────────

describe('失败与退避', () => {
  it('请求失败：这一轮停下，状态写原因；隔 1 倍、2 倍的时间再试；好了以后接着算完', async () => {
    const server = await embeddingServer();
    server.state.mode = { kind: 'status', code: 500 };
    const kit = setup({ config: configOf(server.baseURL, 'eg2') });
    await conversation(kit.storage, [...many(3), 'segment', said('现在')]);
    await kit.ready();

    expect(server.calls).toHaveLength(1);
    const failed = kit.index.vectors.status()?.vectors;
    expect(failed).toMatchObject({ state: 'failed', done: 0, total: 1 });
    expect(failed?.state === 'failed' && failed.error).toContain('500');

    await waitFor(() => server.calls.length >= 3, 2000);
    const [first, second, third] = server.calls.map((call) => call.at);
    expect(second! - first!).toBeGreaterThanOrEqual(fast.retryFirstMs - 5);
    expect(third! - second!).toBeGreaterThanOrEqual(fast.retryFirstMs * 2 - 5);

    server.state.mode = { kind: 'ok' };
    await waitFor(() => kit.index.vectors.status()?.vectors.state === 'ready', 2000);
    const finished = kit.entries.filter((entry) => entry.msg === 'search.vectors_finished');
    expect(finished[0]!.fields).toMatchObject({ computed: 0, pending: 1 });
    expect(finished.at(-1)!.fields).toMatchObject({ computed: 1, pending: 0 });
    // 日志里没有块的文字
    expect(JSON.stringify(kit.entries)).not.toContain('闲聊');
  });

  it('等着再试时配置一改、测试连接成功：立刻重来', async () => {
    const server = await embeddingServer();
    server.state.mode = { kind: 'status', code: 503 };
    const kit = setup({
      config: configOf(server.baseURL, 'eg2'),
      timing: { ...fast, retryFirstMs: 60_000 },
    });
    await conversation(kit.storage, [...many(3), 'segment', said('现在')]);
    await kit.ready();
    expect(server.calls).toHaveLength(1);

    kit.setConfig(configOf(server.baseURL, 'eg2-other'));
    await kit.settle();
    expect(server.calls).toHaveLength(2);

    server.state.mode = { kind: 'ok' };
    kit.index.vectors.retryNow();
    await kit.settle();
    expect(server.calls).toHaveLength(3);
    expect(kit.index.vectors.status()?.vectors).toEqual({ state: 'ready', total: 1 });
  });

  it('一批超过时限：按失败处理，原因写明多少秒内未完成；返回的不是向量、连接断开也按失败处理', async () => {
    const server = await embeddingServer();
    server.state.mode = { kind: 'hang' };
    const kit = setup({ config: configOf(server.baseURL, 'eg2') });
    await conversation(kit.storage, [...many(3), 'segment', said('现在')]);
    await kit.ready();
    expect(kit.index.vectors.status()?.vectors).toEqual({
      state: 'failed',
      error: '0.3 秒内未完成',
      done: 0,
      total: 1,
    });

    server.state.mode = { kind: 'garbage' };
    kit.index.vectors.retryNow();
    await kit.settle();
    expect(kit.index.vectors.status()?.vectors).toEqual({
      state: 'failed',
      error: '返回的不是向量',
      done: 0,
      total: 1,
    });

    server.state.mode = { kind: 'drop' };
    kit.index.vectors.retryNow();
    await kit.settle();
    expect(kit.index.vectors.status()?.vectors).toMatchObject({
      state: 'failed',
      error: '无法连接到接口地址',
      done: 0,
    });
    // 日志里另记原始的原因
    expect(
      kit.entries.filter((entry) => entry.msg === 'search.vectors_finished').at(-1)!.fields,
    ).toMatchObject({
      error: '无法连接到接口地址',
      errorType: 'CannotConnect',
      cause: expect.stringMatching(/UND_ERR_SOCKET|ECONNRESET|other side closed/),
    });
    expect(kit.db.vectors.counts(configOf(server.baseURL, 'eg2').fingerprint).done).toBe(0);
    expect(server.calls).toHaveLength(3);
  });

  it('正在算时的状态：已算、共多少块；退出时中止在路上的请求，不等它', async () => {
    const server = await embeddingServer();
    const kit = setup({
      config: configOf(server.baseURL, 'eg2'),
      timing: { ...fast, batchTimeoutMs: 60_000 },
    });
    await conversation(kit.storage, [...many(40), 'segment', said('现在')]);
    // 第一批（4 块）算好，第二批挂着
    server.state.hangAfter = 1;
    void kit.index.reconcile();
    await waitFor(() => server.calls.length === 2);
    expect(kit.index.vectors.status()?.vectors).toEqual({ state: 'computing', done: 4, total: 9 });

    const started = Date.now();
    kit.index.close();
    expect(Date.now() - started).toBeLessThan(100);
    await waitFor(() => server.state.closedEarly === 1, 2000);
    expect(kit.index.vectors.status()).toBeUndefined();
  });
});

// ─── 读写库出错 ─────────────────────────────────────────────────────────

describe('算的时候读写库出错', () => {
  const messages = (kit: ReturnType<typeof setup>, msg: string) =>
    kit.entries.filter((entry) => entry.msg === msg).map(({ fields }) => fields);

  /** 让真的 search.db 记不下「这份配置在用」（开始一轮的第一步）。返回修好它的办法 */
  function breakConfigs(dir: string): () => void {
    const raw = new DatabaseSync(join(dir, 'search.db'));
    raw.exec(`CREATE TRIGGER broken_configs BEFORE INSERT ON vector_configs
              BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END`);
    return () => {
      raw.exec('DROP TRIGGER broken_configs');
      raw.close();
    };
  }

  it('开始一轮时写不进去：状态是不可用、带原因，隔 1 倍、2 倍的时间再来，每次一行日志；好了以后自己算完', async () => {
    const server = await embeddingServer();
    const kit = setup({ config: configOf(server.baseURL, 'eg2') });
    await conversation(kit.storage, [...many(3), 'segment', said('现在')]);
    const repair = breakConfigs(kit.dir);
    await kit.ready();
    expect(kit.index.vectors.status()?.vectors).toEqual({
      state: 'failed',
      error: 'database or disk is full',
      done: 0,
      total: 1,
    });
    expect(server.calls).toHaveLength(0);

    await waitFor(() => kit.loggedAt('search.vectors_failed').length >= 3);
    const [first, second, third] = kit.loggedAt('search.vectors_failed');
    expect(second! - first!).toBeGreaterThanOrEqual(fast.retryFirstMs - 5);
    expect(third! - second!).toBeGreaterThanOrEqual(fast.retryFirstMs * 2 - 5);
    expect(messages(kit, 'search.vectors_failed')[0]).toEqual({
      error: 'database or disk is full',
    });
    expect(messages(kit, 'search.vectors_finished')).toEqual([]);

    repair();
    await waitFor(() => kit.index.vectors.status()?.vectors.state === 'ready');
    expect(kit.index.vectors.status()?.vectors).toEqual({ state: 'ready', total: 1 });
    expect(server.calls).toHaveLength(1);
  });

  it('好了以后什么都不缺：再失败时间隔从头算', async () => {
    const server = await embeddingServer();
    const kit = setup({
      config: configOf(server.baseURL, 'eg2'),
      timing: { ...fast, retryFirstMs: 30, retryMaxMs: 60_000 },
    });
    const { id } = await conversation(kit.observed, many(3));
    let repair = breakConfigs(kit.dir);
    await kit.ready();
    await waitFor(() => kit.loggedAt('search.vectors_failed').length >= 5);
    repair();
    await waitFor(() => kit.index.vectors.status()?.vectors.state === 'ready');
    expect(server.calls).toHaveLength(0);

    repair = breakConfigs(kit.dir);
    const store = await kit.observed.openConversation(id);
    await store.addSegment({ startSeq: 4, startReason: 'idle', priorSummary: '摘要' });
    await waitFor(() => kit.loggedAt('search.vectors_failed').length >= 7);
    const [sixth, seventh] = kit.loggedAt('search.vectors_failed').slice(5);
    // 不从头算时要等 960 毫秒
    expect(seventh! - sixth!).toBeLessThan(600);
    repair();
  });

  it('等着再来时测试连接成功、改了配置：立刻重来', async () => {
    const server = await embeddingServer();
    const kit = setup({
      config: configOf(server.baseURL, 'eg2'),
      timing: { ...fast, retryFirstMs: 60_000 },
    });
    await conversation(kit.storage, [...many(3), 'segment', said('现在')]);
    let repair = breakConfigs(kit.dir);
    await kit.ready();
    expect(kit.index.vectors.status()?.vectors).toMatchObject({ state: 'failed' });
    repair();
    kit.index.vectors.retryNow();
    await kit.settle();
    expect(kit.index.vectors.status()?.vectors).toEqual({ state: 'ready', total: 1 });

    repair = breakConfigs(kit.dir);
    kit.setConfig(configOf(server.baseURL, 'eg2-b'));
    await kit.settle();
    expect(kit.index.vectors.status()?.vectors).toMatchObject({ state: 'failed' });
    repair();
    kit.setConfig(configOf(server.baseURL, 'eg2-c'));
    await kit.settle();
    expect(kit.index.vectors.status()?.vectors).toEqual({ state: 'ready', total: 1 });
    expect(server.calls.map(({ model }) => model)).toEqual(['eg2', 'eg2-c']);
  });

  it('算到一半库读不出来，连还剩几块也数不出：照样停下、排好再来；算好的留着，好了以后接着算完', async () => {
    const server = await embeddingServer();
    let broken = false;
    let pages = 0;
    const read = <T>(run: () => T): T => {
      if (broken) throw new Error('database disk image is malformed');
      return run();
    };
    const kit = setup({
      config: configOf(server.baseURL, 'eg2'),
      timing: { ...fast, retryFirstMs: 300 },
      wrapDb: (inner) => ({
        ...inner,
        vectors: {
          ...inner.vectors,
          // 第一批照常，找第二批时坏掉
          pending(...args) {
            if (++pages === 2) broken = true;
            return read(() => inner.vectors.pending(...args));
          },
          counts: (...args) => read(() => inner.vectors.counts(...args)),
        },
      }),
    });
    await conversation(kit.storage, [...many(40), 'segment', said('现在')]);
    await kit.ready();
    broken = false;
    const error = 'database disk image is malformed';
    expect(kit.index.vectors.status()?.vectors).toEqual({
      state: 'failed',
      error,
      done: 4,
      total: 9,
    });
    expect(messages(kit, 'search.vectors_failed')).toEqual([{ error }]);
    expect(messages(kit, 'search.vectors_finished')).toEqual([
      { computed: 4, ms: expect.any(Number), error, errorType: 'Error' },
    ]);

    await waitFor(() => kit.index.vectors.status()?.vectors.state === 'ready');
    expect(kit.index.vectors.status()?.vectors).toEqual({ state: 'ready', total: 9 });
    expect(server.inputs()).toHaveLength(9);
  });

  it('有几块的原文一直读不出来：别的都算上，状态是不可用、带原因，日志只有一行；好了以后到时间补上', async () => {
    const server = await embeddingServer();
    const error = 'database disk image is malformed';
    let bad: string | undefined;
    const kit = setup({
      config: configOf(server.baseURL, 'eg2'),
      timing: { ...fast, retryFirstMs: 300 },
      wrapDb: (inner) => ({
        ...inner,
        rows(conversationId, ...rest) {
          if (conversationId === bad) throw new Error(error);
          return inner.rows(conversationId, ...rest);
        },
      }),
    });
    // 坏的两块排在最前面，和别的在同一批里
    const { id } = await conversation(kit.storage, [...many(12, '坏的'), 'segment', said('现在')]);
    await conversation(kit.storage, [...many(40), 'segment', said('现在')]);
    await kit.ready();
    expect(kit.index.vectors.status()?.vectors).toEqual({ state: 'ready', total: 11 });

    // 切好以后才读不出来，又换了配置：每一块都要重算
    bad = id;
    const before = { calls: server.inputs().length, logs: kit.entries.length };
    kit.setConfig(configOf(server.baseURL, 'eg2-other'));
    await kit.settle();
    expect(kit.index.vectors.status()?.vectors).toEqual({
      state: 'failed',
      error,
      done: 9,
      total: 11,
    });
    expect(server.inputs().slice(before.calls)).toHaveLength(9);
    expect(kit.entries.slice(before.logs).map(({ msg, fields }) => [msg, fields])).toEqual([
      ['search.vectors_started', { pending: 11, chunks: 11 }],
      ['search.vectors_failed', { error }],
      [
        'search.vectors_finished',
        { computed: 9, pending: 2, ms: expect.any(Number), error, errorType: 'Error' },
      ],
    ]);

    // 只剩读不出来的几块时也一样，不当作算完了
    await waitFor(() => kit.loggedAt('search.vectors_failed').length >= 2);
    expect(kit.index.vectors.status()?.vectors).toMatchObject({ state: 'failed', done: 9 });

    bad = undefined;
    await waitFor(() => kit.index.vectors.status()?.vectors.state === 'ready');
    expect(kit.index.vectors.status()?.vectors).toEqual({ state: 'ready', total: 11 });
    const computed = server.inputs().slice(before.calls);
    expect(computed).toHaveLength(11);
    expect(computed.slice(9).every((text) => text.includes('坏的'))).toBe(true);
  });

  it('有一块的原文读不出来只是一时的：这一轮里再找到它时算上，不算失败', async () => {
    const server = await embeddingServer();
    let failures = 0;
    const kit = setup({
      config: configOf(server.baseURL, 'eg2'),
      wrapDb: (inner) => ({
        ...inner,
        rows(...args) {
          if (failures > 0) {
            failures--;
            throw new Error('disk I/O error');
          }
          return inner.rows(...args);
        },
      }),
    });
    await conversation(kit.storage, [...many(12), 'segment', said('现在')]);
    await kit.ready();
    failures = 1;
    kit.setConfig(configOf(server.baseURL, 'eg2-other'));
    await kit.settle();
    expect(failures).toBe(0);
    expect(kit.index.vectors.status()?.vectors).toEqual({ state: 'ready', total: 2 });
    expect(messages(kit, 'search.vectors_failed')).toEqual([]);
  });
});

// ─── 切失败 ─────────────────────────────────────────────────────────────

describe('切失败', () => {
  const planFailed = 'search.vectors_plan_failed';
  const ioError = 'disk I/O error';
  /** 等着再切时不会到时间：只看别的事叫不叫得动它 */
  const patient: VectorTiming = { ...fast, retryFirstMs: 60_000, retryMaxMs: 60_000 };
  const isReady = (kit: ReturnType<typeof setup>) =>
    kit.index.vectors.status()?.vectors.state === 'ready';
  const edit = async (
    kit: ReturnType<typeof setup>,
    conversationId: string,
    target: Message,
    text: string,
  ) => {
    const store = await kit.observed.openConversation(conversationId);
    await store.update(target.id, (stored) => ({
      ...stored,
      parts: text === '' ? [] : [{ type: 'text', text }],
    }));
  };

  it('编辑以后重新切时出错：旧的片段和向量还在，照样搜得到；状态是不可用、带抹了密钥的原因；到时间自己补上', async () => {
    const server = await embeddingServer();
    const config = configOf(server.baseURL, 'eg2');
    const kit = setup({
      config,
      timing: { ...fast, retryFirstMs: 500 },
      redact: (text) => text.replaceAll('sk-embed-1', '***'),
    });
    const messages = many(3);
    const { id } = await conversation(kit.observed, [...messages, 'segment', said('现在')]);
    await kit.ready();
    const search = () =>
      kit.index.semantic.query(id, '闲聊', { before: 4 }, 5, new AbortController().signal);
    expect(await search()).toMatchObject({ ok: true, ranked: [{ first: 1, last: 3 }] });

    // 第一条改成空的：片段该变成第 2、3 两条
    const repair = breakChunks(kit.dir, 'TRUE', 'disk I/O error sk-embed-1');
    await edit(kit, id, messages[0]!, '');
    await kit.settle();
    expect(kit.index.vectors.status()?.vectors).toEqual({
      state: 'failed',
      error: 'disk I/O error ***',
      done: 1,
      total: 1,
    });
    expect(kit.entries.filter((entry) => entry.msg === planFailed)).toEqual([
      {
        level: 'warn',
        msg: planFailed,
        fields: { conversationId: id, error: 'disk I/O error sk-embed-1' },
      },
    ]);
    expect(chunkRanges(kit.db, id)).toEqual([[1, 3, false]]);
    expect(await search()).toMatchObject({ ok: true, ranked: [{ first: 1, last: 3 }] });

    repair();
    await waitFor(() => isReady(kit));
    expect(kit.index.vectors.status()?.vectors).toEqual({ state: 'ready', total: 1 });
    expect(chunkRanges(kit.db, id)).toEqual([[2, 3, false]]);
    expect(await search()).toMatchObject({ ok: true, ranked: [{ first: 2, last: 3 }] });
  });

  it('新结束的段第一次就切失败：状态不是可用，到时间补上', async () => {
    const server = await embeddingServer();
    const kit = setup({ config: configOf(server.baseURL, 'eg2') });
    const { id, store } = await conversation(kit.observed, many(3));
    await kit.ready();
    expect(isReady(kit)).toBe(true);

    const repair = breakChunks(kit.dir);
    const observed = await kit.observed.openConversation(id);
    await observed.addSegment({ startSeq: 4, startReason: 'idle', priorSummary: '摘要' });
    await store.add(said('现在'));
    await kit.settle();
    expect(kit.index.vectors.status()?.vectors).toEqual({
      state: 'failed',
      error: ioError,
      done: 0,
      total: 0,
    });

    repair();
    await waitFor(() => isReady(kit));
    expect(kit.index.vectors.status()?.vectors).toEqual({ state: 'ready', total: 1 });
    expect(chunkRanges(kit.db, id)).toEqual([[1, 3, false]]);
  });

  it('停机期间结束了两段，启动时第一段切失败：第二段照常切，状态不是可用；到时间补上第一段', async () => {
    const server = await embeddingServer();
    const kit = setup({ config: configOf(server.baseURL, 'eg2') });
    // 直接写存储，没有通知
    const { id } = await conversation(kit.storage, [
      ...many(3, '一段'),
      'segment',
      ...many(2, '二段'),
      'segment',
      said('现在'),
    ]);
    const repair = breakChunks(kit.dir, 'NEW.segment = 1');
    await kit.ready();
    expect(kit.index.vectors.status()?.vectors).toEqual({
      state: 'failed',
      error: ioError,
      done: 1,
      total: 1,
    });
    expect(chunkRanges(kit.db, id)).toEqual([[4, 5, false]]);

    repair();
    await waitFor(() => isReady(kit));
    expect(kit.index.vectors.status()?.vectors).toEqual({ state: 'ready', total: 2 });
    expect(chunkRanges(kit.db, id)).toEqual([
      [1, 3, false],
      [4, 5, false],
    ]);
  });

  it('一个会话一直切不好：不马上重来，别的会话照常切、照常算', async () => {
    const server = await embeddingServer();
    const kit = setup({ config: configOf(server.baseURL, 'eg2'), timing: patient });
    const bad = await conversation(kit.observed, [...many(3, '坏的'), 'segment', said('现在')]);
    const messages = many(3, '好的');
    const good = await conversation(kit.observed, [...messages, 'segment', said('现在')]);
    await kit.index.settled();
    const repair = breakChunks(kit.dir, chunkOfConversation(bad.id));
    await kit.ready();
    expect(chunkRanges(kit.db, bad.id)).toEqual([]);
    expect(chunkRanges(kit.db, good.id)).toEqual([[1, 3, false]]);
    expect(kit.index.vectors.status()?.vectors).toEqual({
      state: 'failed',
      error: ioError,
      done: 1,
      total: 1,
    });

    let during: unknown;
    server.state.onRequest = () => (during = kit.index.vectors.status()?.vectors);
    await edit(kit, good.id, messages[0]!, '改过的话');
    await kit.settle();
    expect(server.inputs().at(-1)).toContain('改过的话');
    // 别的还在算时照旧是正在算
    expect(during).toEqual({ state: 'computing', done: 0, total: 1 });
    expect(kit.loggedAt(planFailed)).toHaveLength(1);

    // 两个会话都切不好：给最近一次的原因
    repair();
    breakChunks(kit.dir, 'TRUE', 'database or disk is full');
    await edit(kit, good.id, messages[0]!, '又改过的话');
    await kit.settle();
    expect(kit.index.vectors.status()?.vectors).toMatchObject({
      state: 'failed',
      error: 'database or disk is full',
    });
  });

  it('隔 1 倍、2 倍的时间再切，每次失败记一行；间隔有上限；切好以后再失败，间隔从头算', async () => {
    const server = await embeddingServer();
    const config = configOf(server.baseURL, 'eg2');
    const start = async (timing: VectorTiming) => {
      const kit = setup({ config, timing });
      const messages = many(3);
      const { id } = await conversation(kit.observed, [...messages, 'segment', said('现在')]);
      await kit.ready();
      const fail = async (text: string) => {
        const repair = breakChunks(kit.dir);
        await edit(kit, id, messages[0]!, text);
        return repair;
      };
      return { kit, id, fail };
    };

    const { kit, id, fail } = await start({ ...fast, retryFirstMs: 30, retryMaxMs: 60_000 });
    const repair = await fail('第一次改');
    await waitFor(() => kit.loggedAt(planFailed).length >= 5);
    const [first, second, third] = kit.loggedAt(planFailed);
    expect(second! - first!).toBeGreaterThanOrEqual(30 - 5);
    expect(third! - second!).toBeGreaterThanOrEqual(60 - 5);
    for (const { msg, fields } of kit.entries) {
      if (msg === planFailed) expect(fields).toEqual({ conversationId: id, error: ioError });
    }
    repair();
    await waitFor(() => isReady(kit));
    await fail('第二次改');
    await waitFor(() => kit.loggedAt(planFailed).length >= 7);
    const [sixth, seventh] = kit.loggedAt(planFailed).slice(5);
    // 不从头算时要等 960 毫秒
    expect(seventh! - sixth!).toBeLessThan(600);

    // 没有上限时第 9 次要等 5 秒多
    const capped = await start({ ...fast, retryFirstMs: 20, retryMaxMs: 40 });
    await capped.fail('第一次改');
    await waitFor(() => capped.kit.loggedAt(planFailed).length >= 9);
  });

  it('等着再切时又来了新的编辑：不提前重来，补上时两处都是新的', async () => {
    const server = await embeddingServer();
    const kit = setup({ config: configOf(server.baseURL, 'eg2'), timing: patient });
    const [one, two] = [many(3, '一段'), many(3, '二段')];
    const { id } = await conversation(kit.observed, [
      ...one,
      'segment',
      ...two,
      'segment',
      said('现在'),
    ]);
    await kit.ready();
    const before = server.inputs().length;

    const repair = breakChunks(kit.dir);
    await edit(kit, id, one[0]!, '改过的一段');
    await kit.settle();
    await edit(kit, id, two[0]!, '改过的二段');
    await kit.settle();
    expect(kit.loggedAt(planFailed)).toHaveLength(1);
    expect(kit.index.vectors.status()?.vectors).toMatchObject({ state: 'failed' });

    repair();
    kit.index.vectors.retryNow();
    await kit.settle();
    expect(kit.index.vectors.status()?.vectors).toEqual({ state: 'ready', total: 2 });
    const computed = server.inputs().slice(before);
    expect(computed).toHaveLength(2);
    expect(computed.some((text) => text.includes('改过的一段'))).toBe(true);
    expect(computed.some((text) => text.includes('改过的二段'))).toBe(true);
  });

  it('正在切的时候来了新的编辑，这一次切失败了：两处并在一起等，补上时都是新的', async () => {
    const server = await embeddingServer();
    let gate = Promise.resolve();
    let reached = false;
    const kit = setup({
      config: configOf(server.baseURL, 'eg2'),
      timing: patient,
      // 切的时候先读各段：在这里停住
      wrap: (inner) => ({
        ...inner,
        async openConversation(conversationId) {
          const store = await inner.openConversation(conversationId);
          return {
            ...store,
            async segments() {
              reached = true;
              await gate;
              return store.segments();
            },
          };
        },
      }),
    });
    const [one, two] = [many(3, '一段'), many(3, '二段')];
    const { id } = await conversation(kit.observed, [
      ...one,
      'segment',
      ...two,
      'segment',
      said('现在'),
    ]);
    await kit.ready();
    const before = server.inputs().length;

    const repair = breakChunks(kit.dir);
    let open = () => {};
    gate = new Promise((resolve) => (open = resolve));
    reached = false;
    await edit(kit, id, one[0]!, '改过的一段');
    await waitFor(() => reached);
    await edit(kit, id, two[0]!, '改过的二段');
    await kit.index.settled();
    open();
    await kit.index.vectors.idle();
    expect(kit.loggedAt(planFailed)).toHaveLength(1);

    repair();
    kit.index.vectors.retryNow();
    await kit.settle();
    expect(kit.index.vectors.status()?.vectors).toEqual({ state: 'ready', total: 2 });
    const computed = server.inputs().slice(before);
    expect(computed.some((text) => text.includes('改过的一段'))).toBe(true);
    expect(computed.some((text) => text.includes('改过的二段'))).toBe(true);
  });

  it('一个会话里有一段一直切不好：后面新结束的段照样切上', async () => {
    const server = await embeddingServer();
    const kit = setup({ config: configOf(server.baseURL, 'eg2') });
    const messages = many(3);
    const { id } = await conversation(kit.observed, [...messages, 'segment', ...many(2, '后来')]);
    await kit.ready();

    breakChunks(kit.dir, 'NEW.segment = 1');
    await edit(kit, id, messages[0]!, '改过的话');
    await kit.settle();
    const store = await kit.observed.openConversation(id);
    await store.addSegment({ startSeq: 6, startReason: 'idle', priorSummary: '摘要' });
    await waitFor(() => chunkRanges(kit.db, id).length === 2);
    expect(chunkRanges(kit.db, id)).toEqual([
      [1, 3, false],
      [4, 5, false],
    ]);
  });

  it('等着再切时测试连接成功、改了配置：立刻重来；改成未启用再启用：从头切一遍', async () => {
    const server = await embeddingServer();
    const a = configOf(server.baseURL, 'eg2');
    const b = configOf(server.baseURL, 'eg2-other');
    const kit = setup({ config: a, timing: patient });
    const messages = many(3);
    const { id } = await conversation(kit.observed, [...messages, 'segment', said('现在')]);
    await kit.ready();
    const again: Array<[string, () => void]> = [
      ['测试连接成功', () => kit.index.vectors.retryNow()],
      ['改了配置', () => kit.setConfig(b)],
      [
        '未启用再启用',
        () => {
          kit.setConfig(undefined);
          expect(kit.index.vectors.status()?.vectors).toEqual({ state: 'disabled' });
          kit.setConfig(a);
        },
      ],
    ];
    for (const [what, act] of again) {
      const repair = breakChunks(kit.dir);
      await edit(kit, id, messages[0]!, what);
      await kit.settle();
      expect(kit.index.vectors.status()?.vectors, what).toMatchObject({ state: 'failed' });
      repair();
      act();
      await kit.settle();
      expect(kit.index.vectors.status()?.vectors, what).toEqual({ state: 'ready', total: 1 });
      expect(server.inputs().at(-1), what).toContain(what);
    }
  });

  /** 对账读过会话列表以后，读它都出错，直到 broken 改成 false */
  function brokenOverviews() {
    const state = { broken: true };
    let read = false;
    const wrap = (inner: Storage): Storage => ({
      ...inner,
      async overviews(options) {
        if (read && state.broken) throw new Error('database is locked');
        read = true;
        return inner.overviews(options);
      },
    });
    return { state, wrap };
  }

  it('启动时读不出会话列表：状态是不可用、带原因，不是一直正在算；到时间自己补上停机期间结束的段', async () => {
    const server = await embeddingServer();
    const { state, wrap } = brokenOverviews();
    const kit = setup({ config: configOf(server.baseURL, 'eg2'), wrap });
    // 直接写存储，没有通知
    const { id } = await conversation(kit.storage, [...many(3), 'segment', said('现在')]);
    await kit.ready();
    expect(kit.index.vectors.status()?.vectors).toEqual({
      state: 'failed',
      error: 'database is locked',
      done: 0,
      total: 0,
    });
    expect(kit.db.vectors.chunks(id)).toEqual([]);

    await waitFor(() => kit.loggedAt('search.vectors_failed').length >= 3);
    const [first, second, third] = kit.loggedAt('search.vectors_failed');
    expect(second! - first!).toBeGreaterThanOrEqual(fast.retryFirstMs - 5);
    expect(third! - second!).toBeGreaterThanOrEqual(fast.retryFirstMs * 2 - 5);
    expect(kit.entries.filter((entry) => entry.msg === 'search.vectors_failed')[0]).toEqual({
      level: 'warn',
      msg: 'search.vectors_failed',
      fields: { error: 'database is locked' },
    });

    state.broken = false;
    await waitFor(() => isReady(kit));
    expect(kit.index.vectors.status()?.vectors).toEqual({ state: 'ready', total: 1 });
    expect(chunkRanges(kit.db, id)).toEqual([[1, 3, false]]);
  });

  it('读不出会话列表、等着再来时：新结束的段照常切、照常算；测试连接成功、改了配置立刻重来', async () => {
    const server = await embeddingServer();
    const { state, wrap } = brokenOverviews();
    const a = configOf(server.baseURL, 'eg2');
    const kit = setup({ config: a, timing: patient, wrap });
    const old = await conversation(kit.storage, [...many(3), 'segment', said('现在')]);
    await kit.ready();
    const fresh = await conversation(kit.observed, [...many(2), 'segment', said('现在')]);
    await kit.settle();
    expect(chunkRanges(kit.db, fresh.id)).toEqual([[1, 2, false]]);
    const failed = { state: 'failed', error: 'database is locked', done: 1, total: 1 };
    expect(kit.index.vectors.status()?.vectors).toEqual(failed);
    expect(kit.loggedAt('search.vectors_failed')).toHaveLength(1);

    state.broken = false;
    kit.index.vectors.retryNow();
    await kit.settle();
    expect(kit.index.vectors.status()?.vectors).toEqual({ state: 'ready', total: 2 });
    expect(chunkRanges(kit.db, old.id)).toEqual([[1, 3, false]]);

    // 重新启用时也要全部切一遍
    state.broken = true;
    kit.setConfig(undefined);
    await old.store.addSegment({ startSeq: 5, startReason: 'idle', priorSummary: '摘要' });
    kit.setConfig(a);
    await kit.settle();
    expect(kit.index.vectors.status()?.vectors).toEqual({ ...failed, done: 2, total: 2 });
    state.broken = false;
    kit.setConfig(configOf(server.baseURL, 'eg2-other'));
    await kit.settle();
    expect(kit.index.vectors.status()?.vectors).toEqual({ state: 'ready', total: 3 });
    expect(chunkRanges(kit.db, old.id)).toEqual([
      [1, 3, false],
      [4, 4, false],
    ]);
  });

  it('向量服务也失败了：状态给向量服务的原因；它好了以后给切失败的', async () => {
    const server = await embeddingServer();
    server.state.mode = { kind: 'status', code: 500 };
    const kit = setup({ config: configOf(server.baseURL, 'eg2'), timing: patient });
    const bad = await conversation(kit.observed, [...many(3), 'segment', said('现在')]);
    await conversation(kit.observed, [...many(3), 'segment', said('现在')]);
    await kit.index.settled();
    breakChunks(kit.dir, chunkOfConversation(bad.id));
    await kit.ready();
    const status = kit.index.vectors.status()?.vectors;
    expect(status).toMatchObject({ state: 'failed', done: 0, total: 1 });
    expect(status?.state === 'failed' && status.error).toContain('500');

    server.state.mode = { kind: 'ok' };
    kit.index.vectors.retryNow();
    await kit.settle();
    expect(kit.index.vectors.status()?.vectors).toEqual({
      state: 'failed',
      error: ioError,
      done: 1,
      total: 1,
    });
  });

  it('切失败的会话的旧片段在新的配置下还没有向量：不拿旧片段算，停下以后状态是不可用，不是一直正在算', async () => {
    const server = await embeddingServer();
    const kit = setup({ config: configOf(server.baseURL, 'eg2'), timing: patient });
    const messages = many(3);
    const { id } = await conversation(kit.observed, [...messages, 'segment', said('现在')]);
    await kit.ready();
    const before = server.calls.length;

    const repair = breakChunks(kit.dir);
    await edit(kit, id, messages[0]!, '改过的话');
    await kit.settle();
    kit.setConfig(configOf(server.baseURL, 'eg2-other'));
    await kit.settle();
    expect(kit.index.vectors.status()?.vectors).toEqual({
      state: 'failed',
      error: ioError,
      done: 0,
      total: 1,
    });
    expect(server.calls).toHaveLength(before);

    repair();
    kit.index.vectors.retryNow();
    await kit.settle();
    expect(kit.index.vectors.status()?.vectors).toEqual({ state: 'ready', total: 1 });
    expect(server.inputs().slice(before)).toEqual([expect.stringContaining('改过的话')]);
  });
});

// ─── 服务拒了内容 ───────────────────────────────────────────────────────

describe('服务拒了内容', () => {
  it('一批被 400 拒了：拆开逐条重发，单独还被拒的那一块跳过、记一行日志，别的照常算；这份配置不再试，换了配置再试', async () => {
    const server = await embeddingServer();
    server.state.reject = '超长';
    const a = configOf(server.baseURL, 'eg2');
    const kit = setup({ config: a });
    // 片段：[1–9] 一串（隔着她的回复仍算挨着）、[6] 她的回复（被拒的那一块）
    const { id } = await conversation(kit.storage, [
      ...many(5),
      you('超长的一段回复'),
      ...many(3, '后来'),
      'segment',
      said('现在'),
    ]);
    await kit.ready();

    // 整批一次，拆开两次
    expect(server.calls.map((call) => call.input.length)).toEqual([2, 1, 1]);
    expect(chunkRanges(kit.db, id)).toEqual([
      [1, 9, false],
      [6, 6, true],
    ]);
    expect(kit.db.vectors.counts(a.fingerprint)).toEqual({ total: 1, done: 1, skipped: 1 });
    expect(kit.index.vectors.status()?.vectors).toEqual({ state: 'ready', total: 1, skipped: 1 });
    const skipped = kit.entries.filter((entry) => entry.msg === 'search.vectors_skipped');
    expect(skipped).toEqual([
      {
        level: 'warn',
        msg: 'search.vectors_skipped',
        fields: { conversationId: id, segment: 1, first: 6, last: 6, statusCode: 400 },
      },
    ]);
    expect(
      kit.entries.find((entry) => entry.msg === 'search.vectors_finished')?.fields,
    ).toMatchObject({ computed: 1, skipped: 1, pending: 0 });
    expect(JSON.stringify(kit.entries)).not.toContain('超长');

    // 同一份配置：重启以后也不再试
    kit.index.close();
    const again = kit.open();
    await kit.ready(again.index);
    expect(server.calls).toHaveLength(3);
    expect(again.index.vectors.status()?.vectors).toEqual({
      state: 'ready',
      total: 1,
      skipped: 1,
    });

    // 换了配置：照新的再试一遍，还被拒就照样跳过
    const b = configOf(server.baseURL, 'eg2-b');
    kit.setConfig(b, again.index);
    await again.index.vectors.idle();
    expect(server.calls.slice(3).map((call) => call.input.length)).toEqual([2, 1, 1]);
    expect(again.db.vectors.counts(b.fingerprint)).toEqual({ total: 1, done: 1, skipped: 1 });
  });

  it('被跳过的那一块的消息被编辑了：照新的文字再算', async () => {
    const server = await embeddingServer();
    server.state.reject = '超长';
    const kit = setup({ config: configOf(server.baseURL, 'eg2') });
    const long = you('超长的一段回复');
    const { id } = await conversation(kit.observed, [...many(3), long, 'segment', said('现在')]);
    await kit.ready();
    expect(kit.index.vectors.status()?.vectors).toEqual({ state: 'ready', total: 1, skipped: 1 });

    const store = await kit.observed.openConversation(id);
    await store.update(long.id, (stored) => ({
      ...stored,
      parts: [{ type: 'text', text: '短的回复' }],
    }));
    await kit.settle();
    expect(kit.index.vectors.status()?.vectors).toEqual({ state: 'ready', total: 2 });
    expect(server.inputs().at(-1)).toBe('title: none | text: 你：短的回复');
  });

  it('逐条都被拒（服务对什么都回 400）：不跳过，照失败退避', async () => {
    const server = await embeddingServer();
    server.state.reject = '';
    const a = configOf(server.baseURL, 'eg2');
    const kit = setup({ config: a });
    await conversation(kit.storage, [...many(5), you('好'), 'segment', said('现在')]);
    await kit.ready();

    expect(server.calls.map((call) => call.input.length)).toEqual([2, 1, 1]);
    expect(kit.db.vectors.counts(a.fingerprint)).toEqual({ total: 2, done: 0, skipped: 0 });
    const status = kit.index.vectors.status()?.vectors;
    expect(status).toMatchObject({ state: 'failed', done: 0, total: 2 });
    expect(status?.state === 'failed' && status.error).toContain('400');
    expect(kit.entries.some((entry) => entry.msg === 'search.vectors_skipped')).toBe(false);
  });

  it('只剩一块、被拒：这份配置以前算成过就跳过，从没成过就照失败退避', async () => {
    const server = await embeddingServer();
    server.state.reject = '超长';
    const a = configOf(server.baseURL, 'eg2');
    const fresh = setup({ config: a });
    await conversation(fresh.storage, [you('超长的一段回复'), 'segment', said('现在')]);
    await fresh.ready();
    expect(fresh.index.vectors.status()?.vectors).toMatchObject({ state: 'failed', total: 1 });

    // 停下它：它过一会儿再试的请求会打到同一个假服务上，算进下面数的次数
    fresh.index.close();

    // 这份配置算成过一块以后，新结束的一段里只有被拒的那一块
    const kit = setup({ config: a });
    const { id } = await conversation(kit.observed, [...many(3), 'segment', you('超长的一段回复')]);
    await kit.ready();
    const before = server.calls.length;
    const store = await kit.observed.openConversation(id);
    await store.addSegment({ startSeq: 5, startReason: 'idle', priorSummary: '摘要' });
    await kit.settle();
    expect(server.calls.slice(before).map((call) => call.input.length)).toEqual([1]);
    expect(kit.index.vectors.status()?.vectors).toEqual({ state: 'ready', total: 1, skipped: 1 });
  });

  it('key、地址、模型、限流这类 4xx（401、404、429）不拆开，照失败退避', async () => {
    for (const code of [401, 404, 429]) {
      const server = await embeddingServer();
      server.state.mode = { kind: 'status', code };
      const kit = setup({ config: configOf(server.baseURL, 'eg2') });
      await conversation(kit.storage, [...many(5), you('好'), 'segment', said('现在')]);
      await kit.ready();
      expect(server.calls, String(code)).toHaveLength(1);
      expect(kit.index.vectors.status()?.vectors, String(code)).toMatchObject({ state: 'failed' });
    }
  });
});

// ─── 慢的服务 ───────────────────────────────────────────────────────────

describe('慢的服务', () => {
  it('一批超时：下一批减半（同一批马上重来，不算失败），连着成功 4 批多一块；一块也超时才算失败', async () => {
    const server = await embeddingServer();
    server.state.hangAbove = 4;
    const kit = setup({
      config: configOf(server.baseURL, 'eg2'),
      timing: { ...fast, batchSize: 8, batchTimeoutMs: 150, retryFirstMs: 60_000 },
    });
    // 她的回复各成一块：40 块
    await conversation(kit.storage, [
      ...Array.from({ length: 40 }, (_, i) => you(`回复${i}`)),
      'segment',
      said('现在'),
    ]);
    await kit.ready();

    expect(server.calls.slice(0, 7).map((call) => call.input.length)).toEqual([
      8, 4, 4, 4, 4, 5, 2,
    ]);
    expect(kit.index.vectors.status()?.vectors).toEqual({ state: 'ready', total: 40 });
    expect(
      kit.entries
        .filter((entry) => entry.msg === 'search.vectors_batch_smaller')
        .map((entry) => entry.fields),
    ).toEqual(
      expect.arrayContaining([
        { from: 8, to: 4 },
        { from: 5, to: 2 },
      ]),
    );
    expect(
      kit.entries.some(
        (entry) => entry.msg === 'search.vectors_finished' && 'error' in entry.fields,
      ),
    ).toBe(false);

    // 一块也做不完：照失败退避
    server.state.hangAbove = 0;
    kit.setConfig(configOf(server.baseURL, 'eg2-other'));
    await kit.settle();
    expect(kit.index.vectors.status()?.vectors).toMatchObject({
      state: 'failed',
      error: '0.15 秒内未完成',
    });
    // 换了配置从 8 块起：8、4、2、1
    const sizes = server.calls.slice(-4).map((call) => call.input.length);
    expect(sizes).toEqual([8, 4, 2, 1]);

    // 失败、等着再试以后服务好了：重来时一批回到 8 块，不从 1 块爬
    delete server.state.hangAbove;
    const before = server.calls.length;
    kit.index.vectors.retryNow();
    await kit.settle();
    expect(server.calls[before]!.input).toHaveLength(8);
    expect(kit.index.vectors.status()?.vectors).toEqual({ state: 'ready', total: 40 });
  });
});
