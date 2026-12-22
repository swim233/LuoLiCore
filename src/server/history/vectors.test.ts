import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
function recordingLogger(): { logger: Logger; entries: LogEntry[] } {
  const entries: LogEntry[] = [];
  const record = (level: string) => (fields: object, msg: string) =>
    void entries.push({ level, msg, fields: fields as Record<string, unknown> });
  return {
    logger: { info: record('info'), warn: record('warn'), error: record('error') },
    entries,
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
 * open() 在同一个目录里再开一份（模拟重启）
 */
function setup({
  config,
  timing = fast,
  dir = tempDir(),
}: { config?: EmbeddingConfig; timing?: VectorTiming; dir?: string } = {}) {
  const storage = openSqliteStorage(join(dir, 'luoli.db'));
  cleanups.push(() => storage.close());
  const state: { config: EmbeddingConfig | undefined } = { config };
  const { logger, entries } = recordingLogger();
  const open = () => {
    const db = openSearchDb(join(dir, 'search.db'));
    const index = createHistoryIndex({
      db,
      storage,
      logger,
      embedding: { config: () => state.config, timing },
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
  return { dir, storage, observed, db, index, state, entries, setConfig, ready, settle, open };
}

/** 一个会话里存着的块：序号区间、是不是她的回复块，照第一条排 */
const chunkRanges = (db: SearchDb, conversationId: string) =>
  db.vectors
    .chunks(conversationId)
    .map(({ first, last, assistant }) => [first, last, assistant] as const)
    .sort((a, b) => a[0] - b[0] || Number(a[2]) - Number(b[2]));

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
    kit.db.vectors.add(id, 9, [{ first: 9, last: 9, assistant: false, hash: 'stray' }]);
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
    await store.update({ ...edited, parts: [{ type: 'text', text: '改过的话' }] });
    await kit.settle();

    const after = server.calls.slice(before).flatMap((call) => call.input);
    expect(after).toHaveLength(1);
    expect(after[0]).toContain('改过的话');
    expect(chunkRanges(kit.db, id)).toEqual([
      [1, 8, false],
      [5, 12, false],
    ]);
    expect(kit.index.vectors.status()?.vectors).toEqual({ state: 'ready', total: 2 });

    await store.update({ ...current, parts: [{ type: 'text', text: '改过的现在' }] });
    await kit.settle();
    expect(server.calls.slice(before).flatMap((call) => call.input)).toHaveLength(1);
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
    await store.update({ ...messages[0]!, parts: [] });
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
    await store.update({ ...long, parts: [{ type: 'text', text: '短的回复' }] });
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
